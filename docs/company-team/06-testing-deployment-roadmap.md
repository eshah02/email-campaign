# Company Campaign Sending: Testing, Deployment, Roadmap, Scope, Risks and Decisions

- **Revision 3 (final for Phase A planning).**
- **Execution strategy (owner, 2026-12-07):**
  - **Phase A:** complete development of A1–A7, sequentially and without owner approval between parts. Each part closes with a developer checkpoint.
  - Stop after A7 and deliver a Phase A development report.
  - **Phase B:** comprehensive testing, only after all of Phase A is done.
  - **Phase C:** production readiness, only after Phase B is approved.
  - **Phase D:** subscriptions, separately.
- **Standing rules:**
  - No production deployment, change to production sending holds, real or customer sending, or destructive database operation without explicit approval.
  - Phase A completion is **not** a production-readiness claim.

## 1. Testing strategy
**Phase A** runs the developer checks in §3.2 at every checkpoint. **Phase B** runs the full programme below.

| Layer | Scope | Runs in |
|---|---|---|
| **Unit** | `CompanyAccessService` (every matrix row); `EntitlementService` (none, preview, expired, revoked; `min()` limit rules); the plain-language catalogue covers **every** existing DNS code (a test fails if a new code lacks text); simplified status mapping; quota resolution | `npm test` (CI) |
| **PostgreSQL integration** (`company-module-postgres.cjs`, added to the isolated runner) | Composite foreign keys reject cross-company rows; backfill idempotency; quotas under concurrent reserves (no over-sending); domain reservation between two companies; removal with reassignment; grant expiry | CI postgres job (disposable cluster, port 55432) |
| **Authorization matrix** | Every `/api/company` endpoint × {admin, employee with each flag, employee without, other employee, other company, no entitlement}. Expected 200, 403 or 404, plus ID-swapping probes. | CI postgres job |
| **Legacy-route guard** | Every legacy workspace route called by a company Employee is denied; individual workspaces are unaffected | CI postgres job |
| **Domain Connection** | Fake DNS resolver and fake provider: each state transition, every error code shown as plain text, safe retry, re-check sweep, Needs attention blocks sends | CI (no real DNS or provider) |
| **Send path** | Capture mode and fake providers: entitlement lapse pauses; `canSend=false` blocks; quotas pause; employee A cannot use B's identity; holds stop everything; individual workspaces unchanged | CI postgres job |
| **Regression** | All existing suites (currently 403 unit tests; 15 isolated suites; Playwright UI and dispatch) stay green | CI |
| **E2E** (Playwright, in a CI configuration) | Landing and locked states; create company; Domain Connection wizard (mocked); identities; invite → employee dashboard with no setup; employee campaign → approval → scheduled; admin monitoring; responsive layouts; accessibility (labels, contrast, non-colour status) | CI |
| **Usability** | Moderated walkthrough with non-technical testers of Domain Connection and employee onboarding; copy revisions | Staging (Phase B) |
| **Live staging verification** | Real domain on a test subdomain, real DNS, real provider in staging, a limited real email budget. **Needs owner approval; production holds untouched.** | Staging (Phase B) |

## 2. Deployment strategy
1. **During Phase A, nothing is merged to `main`.** Merging deploys Railway and Vercel production. Work stays on feature branches; see U-1 for pushing.
2. **Migrations:** additive. In Phase A they are written as migration files and applied only to disposable local test databases (isolated runner, port 55432). They are never applied to staging or production without approval. Backfills are separate idempotent scripts, owner-approved, with read-only checks before and after.
3. **`COMPANY_MODULE_ENABLED`** defaults to `false`. While false, the tab shows "coming soon" and every `/api/company` write returns 503.
4. **Rollout (after Phase C approval):** staging (preview grants) → production with preview grants for named pilot companies (owner approval) → plan holders after Phase D.
5. **Staging prerequisite:** staging must be deployed with its own database (Phase 7D A1) before Phase B's staging work.
6. **Rollback:** turn off the switch. Additive schema stays harmless.
7. **Production sending holds** are never changed by this module.

## 3. Finalized Phase A scope

### 3.1 Parts
Each part lists **in scope** items and its **done when** criteria (functional; verified at the checkpoint).

**A1 Foundation**
- **In scope:**
  - Migration A: `Workspace.kind`, `CompanyProfile`, `CompanyEntitlementGrant`, `CompanySendingPolicy`, `CompanyMemberSettings`, plus `Campaign` and `Segment` ownership and visibility columns, all in one additive migration to avoid migration churn.
  - Backfill script (not run outside test databases).
  - `COMPANY_MODULE_ENABLED` switch.
  - `EntitlementService` (preview source; feature keys; limits).
  - Platform endpoints to issue and revoke preview grants.
  - `CompanyAccessService` (admin and flag checks; visibility `where` helpers).
  - **Legacy-route guard** for company Employees.
  - `/api/company/context`, `POST /api/company`, and profile.
  - Audit actions.
  - **UI:** the new navigation tab; the module shell; landing, locked and "coming soon" states; create-company wizard; company switcher.
- **Done when:**
  - Any user sees the tab.
  - A user without a grant can create a draft but no gated action.
  - A platform administrator can grant and revoke preview access.
  - Employees are denied on every legacy workspace route of a company workspace, and individual workspaces are unchanged.

**A2 Domain Connection**
- **In scope:**
  - Admin-only, entitlement-gated wrappers over the existing domain engine: add, detail, check, disconnect (blocked while identities are in use).
  - Simplified status.
  - Plain-language catalogue for every existing DNS code.
  - Provider guidance.
  - "Send instructions to my IT person" (copyable text).
  - **UI:** stepper, record cards with copy buttons, status timeline, plain errors with a details panel.
- **Done when:** the wizard covers add → ownership → records → automatic and manual checks → Connected / Needs attention, against fake DNS and provider in tests. Employees cannot reach any domain action.

**A3 Sender Addresses**
- **In scope:**
  - A catalogue over existing identity services.
  - Create shared or personal addresses on Connected domains only.
  - Mailbox confirmation (existing).
  - Per-employee assignment through existing grants.
  - Disable.
  - "My Identities" query.
  - **UI:** the catalogue and the assignment dialog.
- **Done when:**
  - Only confirmed, assigned addresses are usable by an employee.
  - Personal addresses are bound to their employee.
  - Gmail never appears in the catalogue.

**A4 Employees and Permissions**
- **In scope:**
  - Invitations carrying flags, quotas and address assignments (applied on accept).
  - Employee list; activate, suspend and remove, with reassignment of campaigns and lists.
  - Flags and quotas (admin-only, at most the policy and entitlement limits).
  - Company sending policy and limits.
  - Activity feed.
  - **UI:** Employees and Policies & Limits screens.
- **Done when:**
  - An invited employee lands ready, with no setup.
  - Employees cannot change their own flags or quotas.
  - Removal reassigns and records an audit event.

**A5 Campaigns and Recipients**
- **In scope:**
  - Company campaign APIs over existing campaign services: owner, visibility, assignment, approvals.
  - Lists with ownership, and import into own lists.
  - Company-wide suppression (existing).
  - Schedule and send through the existing engine.
  - Readiness and reserve checks: entitlement, `canSend`, quotas (member and company buckets), domain health.
  - **UI:** campaign lists for admins (all) and employees (own and assigned); reuse of the existing editor and delivery view.
- **Done when:**
  - The employee flow works end to end in **capture mode or with fake providers only**: create → approval → schedule or send.
  - Visibility holds.
  - Quotas pause sends without over-sending.
  - The holds still block real sending.

**A6 Admin Dashboard and Reports**
- **In scope:**
  - Overview: setup checklist, today's sending, campaigns by state, alerts.
  - All campaigns with progress.
  - Delivery, bounce and failure reports (signed provider events where supported; otherwise labelled "accepted, delivery not confirmed").
  - Company analytics by employee, address and domain.
  - Audit log viewer.
- **Done when:** an admin can monitor every employee's work without impersonation, and the reports make no unsupported delivery claims.

**A7 Employee Interface**
- **In scope:**
  - My Dashboard (campaigns, quota meter, next steps).
  - My Campaigns, Recipients, Identities and Reports, finalized.
  - Plain-language copy review across the module.
  - Accessibility pass.
  - Updates to the documentation and the Phase A report.
- **Done when:**
  - Every employee screen uses only visibility-filtered APIs.
  - No placeholders remain.
  - The Phase A report is delivered.

### 3.2 Developer checkpoint (end of every part)
1. `npm run build`, backend and frontend (Next build), with no type errors.
2. Backend unit suite (`npm test`): all existing tests stay green, plus new unit tests for the part.
3. The new `company-module-postgres.cjs` suite, extended per part, plus the existing isolated suites touched by the part, run through the isolated runner on a disposable database (port 55432; never 5432; never staging or production).
4. A Playwright smoke test of the part's screens, with mocked APIs.
5. Self-review of the diff: security (authorization on every route, no secrets in logs or responses), backward compatibility, no placeholders.
6. Docs updated, and a checkpoint note recorded in `docs/company-team/phase-a-checkpoints.md`.

**Failures are fixed before the next part starts.** The known local Windows P1001 flake in `sending-integration` is re-run, not ignored.

### 3.3 Out of Phase A scope
- Payments, checkout and plans (Phase D).
- Employee groups (OD-3).
- Personal Gmail in the module (OD-9; needs Phase 8).
- The platform-owned sending domain (OD-11).
- Company deletion.
- Email notifications for approvals (U-5).
- Live sending.
- Staging deployment.

## 4. Later phases
**Phase B: comprehensive testing (after all of A1–A7):**
- the full matrix in §1, regression and E2E in CI;
- usability sessions;
- live staging verification with real DNS and provider and a limited, approved email budget;
- a fix-and-retest loop.

Exit: everything green, plus a staging evidence pack, plus owner approval.

**Phase C: production readiness (after Phase B approval):**
- security review (threat model §05) and dependency and secret scan;
- performance at 1,000 employees and 100 domains or identities;
- runbooks (domain support, grant issuance, incidents);
- a checklist with a READY / NOT READY / CONDITIONAL verdict and owner approval;
- then a production pilot under preview grants, with approval.

**Phase D: subscriptions and entitlements (separate project):**
- plan catalogue, the `PLAN` entitlement source, payment provider, renewals, downgrade handling;
- only the entitlement resolver changes.

**Dependencies:**
- Phase B live tests depend on staging and the Phase 7D approvals.
- Employee Gmail depends on Phase 8.

## 5. Unresolved requirements and owner decisions

### 5.1 Product decisions (Phase A uses the recommendation unless the owner says otherwise)
| ID | Decision | Recommendation (Phase A default) |
|---|---|---|
| **OD-1** | Company tenant = a new workspace with `kind=COMPANY`, created from the tab | Yes |
| **OD-2** | Company workspaces in the existing workspace switcher | Hidden |
| **OD-3** | Employee groups | Later (not in Phase A) |
| **OD-4** | Default visibility of employee campaigns | PRIVATE (owner, assignees, admins) |
| **OD-5** | New-employee defaults | `canSend=false`, `requiresApproval=true` |
| **OD-6** | Contacts model | ~~Shared company contact base~~ **Superseded 2026-12-07:** private contacts per member, owner-limited lists, company-wide suppression ([07-company-contacts.md](07-company-contacts.md)) |
| **OD-7** | Audit metadata may include domain names and company addresses | Yes |
| **OD-8** | Preview grant recipients and duration | Staff and named pilots; at most 90 days |
| **OD-9** | Personal Gmail in the module | Off (out of Phase A) |
| **OD-10** | Domain disconnect with addresses in use | Blocked; never cascade-delete |
| **OD-11** | Platform-owned shared sending domain | Out of scope |
| **OD-12** | Domain limit under a preview grant | 3 |
| **OD-13** | **Sending provider for company domains** | EmailGenZ **managed Resend** only, in Phase A. This keeps the existing platform approval (Phase 7C) for company workspaces. Customer SMTP and bring-your-own-key: later. |
| **OD-14** | Can a Company Admin remove or demote other admins? | Owner only, matching today's rules. Admins manage employees. |

### 5.2 Process questions that need an answer before A1 starts
| ID | Question | Why it matters |
|---|---|---|
| **U-1** | May I **commit and push feature branches** (no merge, no PR merge) so that GitHub CI runs the Linux suites? | CI is the reliable PostgreSQL run; local Windows has the P1001 flake. Pushing does not deploy; only merging to `main` does. The previous instruction was "no commits or pushes" for the documentation task. |
| **U-2** | Branch layout: one long-lived `company/phase-a` branch with a commit per part (recommended), or one branch per part | Review and rollback granularity |
| **U-3** | Confirm that writing Prisma **migration files** and applying them **only to disposable local test databases** is permitted in Phase A | The previous restriction was "no migrations" for planning |
| **U-4** | Should the earlier, uncommitted Phase 8 Gmail audit docs (`docs/phase-8/`) be committed on their own branch, or left as they are? | Keeps branches clean |
| **U-5** | Approval-request notifications (email or in-app) are not in the requirements. Should Phase A have in-app indicators only (recommended), with no email? | Real email sending is restricted |
| **U-6** | Plain-language copy: English only, with the owner reviewing the copy file in the Phase A report? | Copy is part of A7 |

## 6. Risks
| ID | Risk | Mitigation |
|---|---|---|
| R-1 | A missed visibility filter or legacy route leaks other employees' data | Single helpers; legacy-route guard in A1; route × role tests from A1 onward |
| R-2 | Non-technical admins stall at DNS | Provider guidance; plain language; automatic re-check; IT-person instructions |
| R-3 | Preview grants mistaken for a subscription | Distinct source; platform-only; expiry; "Preview access" badge; never a `Subscription` row |
| R-4 | Quota buckets slow or race the send path | Same transaction pattern; concurrency tests |
| R-5 | Large Phase A batch before comprehensive testing hides defects | Per-part developer checkpoints (§3.2); regression suites at every checkpoint; Phase B before any release |
| R-6 | Domain disconnect while campaigns run | Blocked while addresses are in use |
| R-7 | Phase B staging blocked (7D approvals) | Fakes in CI; schedule live tests together with 7D |
| R-8 | Scope creep into billing | Only the resolver interface exists before Phase D |

## 7. Sequence
**Owner approval of this scope (and U-1 to U-6) → A1 → A2 → A3 → A4 → A5 → A6 → A7 → Phase A report → (owner) → Phase B → (owner) → Phase C → (owner) → pilot → Phase D**
