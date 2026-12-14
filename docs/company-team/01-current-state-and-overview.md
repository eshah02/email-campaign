# Company Campaign Sending: Overview, Current State and Revision Notes

- **Revision 3, 2026-12-07 (final for Phase A planning).**
  - Revision 2 applied the *Updated Product Requirements*, which take priority over revision 1.
  - Revision 3 applies the owner's **revised execution strategy**: all of Phase A (A1–A7) is developed first, with developer checkpoints. Comprehensive testing and staging verification move to Phase B; production readiness is Phase C.
  - The finalized A1–A7 scope and the unresolved items are in [06 §3 and §5](06-testing-deployment-roadmap.md).
- **Status:** architecture and planning only. No code, migration, configuration, deployment or commit.
- **Branch:** local `company-team/architecture`, from `main` at `a374d44`. Not pushed.

## Documents
| # | Document | Content |
|---|---|---|
| 01 | This file | Revision changes, repository inventory, design summary, impact register |
| 02 | [02-requirements-and-workflows.md](02-requirements-and-workflows.md) | Updated product requirements, navigation, admin and employee interfaces, workflows, UX rules |
| 03 | [03-data-architecture.md](03-data-architecture.md) | Database architecture, ERD, entitlement data, migration strategy |
| 04 | [04-application-architecture.md](04-application-architecture.md) | API specification; domain connection and DNS verification; sender identities; sending engine; frontend; entitlement integration |
| 05 | [05-security-and-permissions.md](05-security-and-permissions.md) | Access-control matrix, resource-sharing rules, tenant isolation, audit |
| 06 | [06-testing-deployment-roadmap.md](06-testing-deployment-roadmap.md) | Testing, deployment, revised roadmap (Phases A–D), risks, owner decisions |

**Tags used throughout:**
- **[EXISTS]:** already implemented and reused as is.
- **[MODIFY]:** existing infrastructure that needs changes.
- **[NEW]:** completely new functionality.

## 1. What changed from revision 1
| Topic | Revision 1 | Revision 2 (now) |
|---|---|---|
| Product shape | Company features woven into the existing workspace UI | **A standalone module**: its own navigation tab "Company Campaign Sending", with its own interface and workflows |
| Access | Feature flag only | Tab visible to **every authenticated user**. Company functionality is gated by a **Company Plan entitlement** that is designed now and implemented in Phase D. For development and testing, a controlled **internal preview grant** (not a fake subscription). |
| Roles | Five workspace roles plus team LEAD and MEMBER | Two clear company roles: **Company Admin** and **Employee**. Employees get permission flags. Teams are optional grouping (owner decision OD-3). |
| Domains | Reused existing onboarding inside sending settings | A dedicated, admin-only **Domain Connection** section. One-time, central, non-technical guidance, plain-language errors. Separate from campaign creation. |
| Legacy screens | Company workspaces reachable through existing tabs | A company workspace is operated **only** through the module. Legacy workspace routes are closed to Employees, so company visibility rules cannot be bypassed (05 §3). |
| Billing | Deferred (OD-6) | **Explicitly excluded** until Phase D. An entitlement interface is designed now. |
| Roadmap | CT-0 to CT-8 | Phases **A** (build, as sub-phases A0–A7) → **B** (test and verify) → **C** (security and production readiness) → **D** (subscriptions and entitlements) |
| Execution (rev. 3) | Every sub-phase staging-verified before the next | A1–A7 run back to back, each closing with a **developer checkpoint** (06 §3.2). The owner reviews the full Phase A report after A7. Comprehensive testing and staging verification happen in Phase B, after Phase A is complete. |

## 2. What the repository already has (verified in source)
| Area | What exists | Evidence | Use in the module |
|---|---|---|---|
| Authentication | Users, sessions, email verification, MFA, per-workspace MFA policy | `backend/src/auth/*`; `WorkspaceAuthPolicy` | **[EXISTS]** |
| Tenant boundary | `Workspace`; `workspaceId` and composite foreign keys `(id, workspaceId)` on business tables | `backend/prisma/schema.prisma:214` and the composite keys | **[EXISTS]**: the company's isolation boundary |
| Membership, roles, invitations, member administration | `Membership` (5 roles; INVITED, ACTIVE, SUSPENDED); invite and accept; change role, suspend, reactivate, remove (ends grants, disconnects Gmail, pauses jobs) | `saas.controller.ts:122-167`; `members/members.controller.ts:25-30` | **[EXISTS]** engine; **[MODIFY]** company role mapping |
| **Domain engine** | Ownership TXT; managed provider (Resend) records; SPF, DKIM and DMARC evaluation with result codes (`SPF_NOT_FOUND`, `SPF_MULTIPLE`, `SPF_MERGE_REQUIRED`, `DKIM_NOT_FOUND`, `DMARC_MISSING`, `DMARC_MONITORING_ONLY`, …); DNS-provider detection with links (Cloudflare, GoDaddy, Route 53, Namecheap, Vercel, Hostinger, Squarespace, …); automatic re-check of pending domains (Phase 7D); cross-workspace domain reservation (7-day expiry for unverified domains) | `sending/domain-onboarding.service.ts`, `domain-onboarding-guidance.ts`, `domain-dns.ts`, `domain-authentication.ts`, `domain-reservation.ts`, `spf-evaluator.ts`; routes `…/sending/onboarding*`, `…/sending/domains*` (`sending.controller.ts:24-34`) | **[EXISTS]** engine; **[MODIFY]** admin-only gate, entitlement gate, plain-language layer; **[NEW]** Domain Connection UI |
| Sender identities | `SenderAddress`; PERSONAL or SHARED classification; mailbox confirmation; `SenderGrant`; actor-bound authorization always enforced in production | `sender-authorization.ts:50,70-84`; `…/identities*`, `…/sender-grants*` | **[EXISTS]**; **[NEW]** company identity catalogue and assignment UI |
| Gmail | Per-user OAuth; only the connector may send | `backend/src/google/*` | **[EXISTS]**. **Never granted automatically** to company identities. |
| Campaigns | Workspace-scoped; revisions; approvals; separation of duties; schedules; `createdBy` | `backend/src/campaigns/*` | **[MODIFY]**: owner, assignment and visibility needed |
| Contacts and recipients | Contacts, segments, imports, consent, suppression (workspace-wide) | `saas.controller.ts:168-501` | **[MODIFY]**: list ownership for employees |
| Sending engine | Queue, worker, leases, rate buckets, `ProviderRouter`, dispatch gate, holds, platform approval | `sending.service.ts`, `provider-router.ts`, `sending-policy.ts` | **[EXISTS]**; **[MODIFY]** employee quotas |
| Delivery and bounce data | Signed provider webhooks (Resend) → delivery events, bounces, complaints, suppression; analytics facts | `resend-events.ts`, `analytics/*` | **[EXISTS]**; **[MODIFY]** company and employee reports |
| Audit | `AuditEvent` writes | `schema.prisma:1225` | **[EXISTS]**; **[NEW]** viewer |
| Billing | `Plan`, `Subscription`, `UsageEvent`, `UsageReservation`, `BillingWebhookEvent` | `schema.prisma:293-323,1201-1240` | **Schema only; no code uses it.** Not used before Phase D. |
| Platform administration | `PLATFORM_ADMIN_USER_IDS`, platform approval and suspension | `platform-admin.ts` | **[EXISTS]**; issues internal preview grants **[NEW]** |

**Not implemented anywhere:**
- the company module and tab;
- entitlements;
- company roles and employee permission flags;
- campaign owner, assignment and visibility;
- employee quotas;
- the admin dashboard;
- the employee interface;
- plain-language DNS explanations;
- the identity catalogue;
- the audit viewer;
- the platform-owned shared sending domain.

## 3. Design summary
1. **The module:** a new tab, "Company Campaign Sending", with its own routes, screens, backend controller set (`/api/company/...`) and services. It reuses the existing engines underneath (domain, identity, campaign, contacts, sending, analytics, audit).
2. **The company tenant:**
   - Created from the tab as a workspace with `kind=COMPANY`.
   - It is separate from the user's individual workspace(s), so company data never mixes with personal campaigns.
   - Isolation is inherited from the existing `workspaceId` design.
3. **Entitlements:** one `EntitlementService.resolve(company)` decides access, domain connection, employee count, sending limits and features. Today its only source is an **internal preview grant** issued by a platform administrator. Phase D adds the **Company Plan** source without redesign.
4. **Domain Connection:** an admin-only wizard over the existing domain engine, adding plain-language status and error explanations. It is configured once per company, and its result is a verified company domain.
5. **Central sender identities:**
   - The admin creates approved identities on verified company domains, confirms the mailbox for each, and assigns them to employees or groups.
   - Employees never repeat any setup.
   - Personal Gmail and private identities are never shared automatically.
6. **Roles:**
   - **Company Admin** maps to workspace OWNER or ADMIN.
   - **Employee** maps to workspace EDITOR with module permission flags: may send, needs approval, may schedule, may import recipients.
   - Server-side checks go through a single `CompanyAccessService`.
7. **Admin dashboard and employee interface:** two distinct experiences in the module, both served by visibility-filtered APIs.

## 4. Impact register (where each requirement lands)
| Requirement | New database | New backend API | New frontend | Modify existing |
|---|---|---|---|---|
| Separate tab, visible to all | none | `GET /api/company/context` | Navigation entry, landing and paywall states | Navigation in `campaign-dashboard.tsx` |
| Entitlement gating and internal preview | `CompanyEntitlementGrant` | Entitlement checks; platform grant endpoints | Locked states | `platform-admin.ts` (grant issuing) |
| Company creation | `CompanyProfile`, `Workspace.kind` | `POST /api/company` | Create-company wizard | `Workspace` |
| Domain Connection | none (reuses `SendingDomain`, `ManagedSendingDomain`) | `/api/company/:c/domains*` (wrappers) | Domain Connection wizard | Domain routes gated to admin and entitlement; plain-language mapping |
| Central identities | `CompanyIdentityAssignment` (or team grants) | `/api/company/:c/identities*` | Identity catalogue | Identity services reused |
| Admin dashboard | none (reads existing data) | `/api/company/:c/admin/*` | Dashboard screens | Analytics queries (company and employee dimensions) |
| Employee interface | `CompanyMemberSettings`, campaign ownership columns, list ownership | `/api/company/:c/me/*`, campaigns, recipients | Employee screens | Campaign and contact services (visibility) |
| Quotas and limits | `CompanyMemberSettings` quotas | Reserve hooks | Quota meter | `SendingService.reserve()` |
| Audit | none | `/api/company/:c/audit-events` | Audit viewer | none |
| Legacy-route protection | none | Guard on legacy workspace routes for company Employees | none | `saas`, `campaign`, `sending`, `analytics` controllers |
