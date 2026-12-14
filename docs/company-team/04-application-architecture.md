# Company Campaign Sending: Application Architecture

- **Revision 2.**
- **Tags:** [EXISTS] · [MODIFY] · [NEW].

## 1. Backend module structure
| Component | Responsibility | Tag |
|---|---|---|
| `company/company.controller.ts` (`/api/company/...`) | All module endpoints; the module never exposes the legacy workspace routes to Employees | [NEW] |
| `company/company-access.service.ts` | **Single authorization point:** `requireCompanyAdmin`, `requireEmployeeFlag`, `campaignVisibilityWhere(actor)`, `listVisibilityWhere(actor)`, `identityAssignedWhere(actor)` | [NEW] |
| `company/entitlement.service.ts` | `resolve()`, `require(feature)`, `limits()`; sources INTERNAL_PREVIEW (now) and PLAN (Phase D) | [NEW] |
| `company/domain-connection.service.ts` | Thin orchestration over the domain engine; maps codes to plain language; computes the simplified status | [NEW] over [EXISTS] |
| `company/identity-catalogue.service.ts` | Creates identities on verified domains through existing services; assignment through grants | [NEW] over [EXISTS] |
| `company/admin-reporting.service.ts` | Company and employee aggregates; activity feed from `AuditEvent` | [NEW] over [EXISTS] analytics |
| `company/legacy-route.guard.ts` | Blocks company Employees from legacy workspace routes (05 §3) | [NEW] guard, [MODIFY] controllers |
| Existing engines (domains, identities, campaigns, contacts, sending, analytics, members) | Reused; extended where noted | [EXISTS] / [MODIFY] |

**Rule:** company endpoints first resolve membership in a `kind=COMPANY` workspace, then the entitlement, then the role or flag. All of this happens on the server.

## 2. Domain Connection and DNS verification architecture

### 2.1 Flow
```
Admin UI ──POST /api/company/:c/domains {domain}──▶ DomainConnectionService.add
   requireCompanyAdmin · entitlement 'company.domains' · maxDomains
   → existing onboarding create (domain-onboarding.service): reservation check (domain-reservation.ts),
     ownership token, managed-provider domain + records (ManagedSendingDomain)
◀── { status:'WAITING_FOR_DNS', records:[{purpose, plain, type, name, value}], provider:{name,url} }

Background: existing pending-domain re-check (Phase 7D, ~10 min) + POST …/domains/:id/check (rate-limited)
   → existing DNS evaluation (domain-dns.ts, spf-evaluator.ts, domain-authentication.ts)
   → dnsEvidence + codes → DomainConnectionService.explain(codes) → plain-language status
```

### 2.2 Simplified status mapping [NEW] (over existing domain and provider states)
| Shown to admin | Underlying condition |
|---|---|
| **Not started** | No domain |
| **Waiting for DNS** | Domain PENDING; ownership TXT not yet found |
| **Partly connected** | Ownership verified; some provider or authentication records missing |
| **Connected** | Domain VERIFIED, provider verified, SPF/DKIM pass (DMARC present) |
| **Connected – recommendation** | Connected, with advisories (e.g. `DMARC_MONITORING_ONLY`) |
| **Needs attention** | Previously connected; a re-check fails, or the provider reports failure |
| **Suspended** | Domain or workspace suspended (platform or policy) |

### 2.3 Plain-language error catalogue [NEW] (example rows; the catalogue covers every existing code)
| Code (existing) | What the admin sees | What to do |
|---|---|---|
| ownership TXT missing | "We can't see the ownership record yet." | "Add the record exactly as shown. Changes can take up to 48 hours; we keep checking." |
| `SPF_MULTIPLE` | "Your domain has two 'who may send' (SPF) records. Inboxes ignore both." | "Combine them into one record. Show the merged value." |
| `SPF_MERGE_REQUIRED` | "You already have an SPF record. Add our part to it instead of creating a new one." | Show the exact merged record |
| `DKIM_NOT_FOUND` | "The signature record (DKIM) isn't visible yet." | "Check the name: some providers add your domain automatically, so enter only the part before it." |
| `DMARC_MISSING` | "There's no policy (DMARC) telling inboxes how to treat failed emails." | "Add the recommended record. It's safe and only monitors at first." |
| `DMARC_MONITORING_ONLY` | "Your policy only monitors. That's fine to start." | "Later you can strengthen it (optional)." |
| DNS lookup failure | "We couldn't reach your domain's DNS right now." | "Nothing to fix yet; we'll retry automatically." |

- **Details panel:** each row offers "Details for your IT person", with the raw record and code.
- **Provider guidance:** the existing provider detection (`domain-onboarding-guidance.ts`) supplies the provider name and console link.

### 2.4 Safety properties [EXISTS]
- **Idempotent:** checks are idempotent and safe to retry.
- **No DNS writes:** EmailGenZ never writes DNS.
- **No double claims:** a domain cannot be claimed by two companies (reservation, with expiry for unverified claims).
- **Secrets stay server-side:** managed-provider setup secrets are encrypted (`encryptedSetup`) and never returned.
- **Gated sending:** company sending from a domain requires VERIFIED status and the existing dispatch readiness checks.

## 3. Centralized sender identity architecture
| Step | Mechanism | Tag |
|---|---|---|
| Create identity on a **Connected** domain | Existing identity creation (`saveIdentity`) with `sendingDomainId` | [EXISTS] |
| Type: SHARED (`sales@`) or PERSONAL (assigned employee) | Existing mailbox classification (Phase 3A) | [EXISTS] |
| Mailbox confirmation (proves a real mailbox receives replies) | Existing confirmation email and token; personal confirmation bound to the assigned employee | [EXISTS] |
| Assign to employees or groups | Existing `SenderGrant` (per employee); group grants if OD-3 | [EXISTS] / [MODIFY] |
| Employee sees "My Identities" | `identityAssignedWhere(actor)`: only granted and confirmed identities | [NEW] |
| Send authorization | Existing actor-bound `senderAuthorizationIssues()`, always enforced in production | [EXISTS] |
| Personal Gmail | Never part of the catalogue; connector-only; allowed only if `employeeGmailAllowed` and after Phase 8 readiness | [EXISTS] / policy |

**Domain ≠ mailbox.** Connecting a domain creates **no** identities or mailboxes. Every identity is created explicitly, and must be confirmed.

## 4. API specification (`/api/company`)
**Common requirements for every endpoint:**
- same-origin check on writes [EXISTS];
- session authentication [EXISTS];
- company membership resolution;
- an entitlement check where marked **E**;
- rate limits [EXISTS limiter];
- an `AuditEvent` on writes;
- `version` on updates.

**Response rules:**
- A resource that is not visible returns 404.
- A missing entitlement returns 403 `{code:'COMPANY_PLAN_REQUIRED'}`.

| Method and path | Who | E | Purpose | Tag |
|---|---|---|---|---|
| `GET /company/context` | any user | none | Companies I belong to, my role, entitlement summary, module enabled | [NEW] |
| `POST /company` | any user | none | Create a company draft (profile) | [NEW] |
| `GET/PATCH /company/:c/profile` | Admin (write) | none | Profile | [NEW] |
| `GET /company/:c/entitlement` | Admin | none | Current entitlement (read) | [NEW] |
| `GET /company/:c/domains` | Admin (Employees see only connected domain names) | none | Domain list with simplified status | [NEW] wrapper |
| `POST /company/:c/domains` | Admin | **E** `company.domains`, `maxDomains` | Add domain | [NEW] wrapper over [EXISTS] |
| `GET /company/:c/domains/:id` | Admin | none | Records, explanations, provider guidance | [NEW] wrapper |
| `POST /company/:c/domains/:id/check` | Admin | **E** | Re-verify now | [NEW] wrapper |
| `DELETE /company/:c/domains/:id` | Admin | none | Disconnect: blocked while identities are in use; confirmation required | [NEW] wrapper |
| `GET/POST /company/:c/identities`, `PATCH …/:id` | Admin | **E** `company.identities` | Catalogue; create; enable or disable | [NEW] over [EXISTS] |
| `POST /company/:c/identities/:id/confirm` | Admin | **E** | Send mailbox confirmation | [EXISTS] reuse |
| `PUT /company/:c/identities/:id/assignments` | Admin | **E** | Set assigned employees or groups | [NEW] over grants |
| `GET /company/:c/employees` | Admin | none | Employees, flags, activity summary | [NEW] |
| `POST /company/:c/employees/invitations` | Admin | **E** `company.employees`, `maxEmployees` | Invite with flags, quotas and identities | [MODIFY] invitations |
| `PATCH /company/:c/employees/:userId` | Admin | none | Flags, quotas (≤ policy and entitlement) | [NEW] |
| `POST /company/:c/employees/:userId/{suspend,reactivate,remove}` | Admin | none | Lifecycle; removal reassigns campaigns and lists | [EXISTS] engine + [NEW] reassignment |
| `GET /company/:c/employees/:userId/activity` | Admin | none | Activity feed | [NEW] |
| `GET/PUT /company/:c/policy` | Admin | none | Company sending policy and limits | [NEW] |
| `GET /company/:c/campaigns?owner&state&scope` | Admin (all) / Employee (visible) | none | Campaign list with progress | [NEW] over [EXISTS] |
| `POST /company/:c/campaigns`; `GET/PATCH/DELETE …/:id` | Employee (own, assigned) / Admin | none | Campaign CRUD; sender must be an assigned identity | [NEW] wrapper over [EXISTS] |
| `POST …/campaigns/:id/{request-approval,approve,reject}` | Employee / Admin | none | Approval workflow | [EXISTS] reuse |
| `POST …/campaigns/:id/{send,schedule,pause,resume,cancel}` | per flags / Admin | **E** `company.sending` | Delivery control | [EXISTS] reuse + checks |
| `PUT …/campaigns/:id/assignment` | Admin | none | Owner, collaborators, visibility | [NEW] |
| `GET …/campaigns/:id/report` | visible | none | Progress; delivery, bounce and failure report | [MODIFY] analytics |
| `GET/POST /company/:c/lists`, `…/lists/:id/contacts`, `/company/:c/contacts…`, `/company/:c/do-not-email…` | Member (own) / Admin | none | Private contacts, file import, owner-limited lists, do-not-email list (see [07-company-contacts.md](07-company-contacts.md)) | [NEW] |
| `GET /company/:c/reports?groupBy=employee\|identity\|domain` | Admin | none | Company analytics | [NEW] |
| `GET /company/:c/me/dashboard` | Employee | none | My campaigns, quota meter, next steps | [NEW] |
| `GET /company/:c/audit-events` | Admin | none | Audit log (paged, filterable) | [NEW] |
| `POST /platform/company-grants`, `POST /platform/company-grants/:id/revoke` | Platform administrator | none | Internal preview grants (reason and expiry required; platform audit) | [NEW] on [EXISTS] platform-admin |

## 5. Sending-engine integration
| Stage | Existing | Addition |
|---|---|---|
| Readiness `SendingService.problems()` ([sending.service.ts:99](../../backend/src/sending/sending.service.ts#L99)) | Holds, platform approval, domain, consent, sender authorization | Adds `COMPANY_PLAN_REQUIRED` (entitlement inactive), `EMPLOYEE_SEND_NOT_PERMITTED` (`canSend=false`), `QUOTA_EXHAUSTED`, and `DOMAIN_NEEDS_ATTENTION` (plain message) |
| Start | Audience checks | Audience at most the remaining quota (employee, company, entitlement) |
| Reserve `reserve()` ([:193-199](../../backend/src/sending/sending.service.ts#L193-L199)) | Global, workspace, relay and destination buckets | Adds `member-day`, `member-month`, `company-day` and `company-month` buckets (`SendRateBucket` keys) in the same transaction; exhaustion pauses the job with a plain reason |
| Authorization | Actor-bound identity checks | Unchanged |
| Holds and platform approval | `sending.service.ts:62,111` | Unchanged. Entitlements never override them. |

**Individual workspaces:** no change. They have no company rows, no new checks and no new buckets.

## 6. Future subscription integration architecture (Phase D)
- **One gate:** every gated action calls `EntitlementService.require(feature)` or `limits()`. In Phase D only the resolver gains the `PLAN` source:
  - `Subscription` / `Plan`, or new `PlanFeature` tables;
  - payment-provider webhooks into existing `BillingWebhookEvent`-style idempotency.
- **Callers, UI and tests are unchanged.**
- **Feature keys reserved now:**
  - `company.access`, `company.domains`, `company.identities`, `company.employees`, `company.sending`, `company.reports.advanced`;
  - numeric `maxEmployees`, `maxDomains`, `dailySendLimit`, `monthlySendLimit`.
- **Downgrade behaviour (designed now, enforced in Phase D):**
  - over-limit employees and domains are kept, but read-only;
  - new invitations and domains are blocked;
  - sending is limited to the new caps;
  - nothing is deleted.
- **Internal preview grants** remain for staff and pilots after Phase D, as a distinct audited source.

## 7. Frontend architecture
| Area | Components | Tag |
|---|---|---|
| Navigation | New tab in the dashboard shell ([campaign-dashboard.tsx](../../frontend/components/campaign-dashboard.tsx)) | [MODIFY] |
| Module shell | `components/company/company-module.tsx`: loads `/company/context`; routes to Landing, Admin or Employee; company switcher; locked states | [NEW] |
| Landing and locked states | `company-landing.tsx`, `company-locked.tsx` | [NEW] |
| Create company | `company-create-wizard.tsx` | [NEW] |
| Admin | `admin-overview.tsx`, `domain-connection.tsx` (stepper, record cards with copy, provider guidance, status timeline, plain errors with details), `identity-catalogue.tsx`, `employees.tsx` (invite, flags, activity), `admin-campaigns.tsx`, `admin-recipients.tsx`, `admin-reports.tsx`, `policies.tsx`, `audit-log.tsx` | [NEW] |
| Employee | `my-dashboard.tsx`, `my-campaigns.tsx`, `my-recipients.tsx`, `my-identities.tsx`, `my-reports.tsx` | [NEW] |
| Reused building blocks | Campaign editor and email document editor, delivery view (`campaign-delivery.tsx`), contact import UI, badges, dialogs | [EXISTS], embedded with company props |

**UI conventions:**
- The server enforces everything; the UI only hides controls.
- All copy comes from a module copy file, so the plain-language text is reviewable in one place.
