# Company Campaign Sending: Access Control, Resource Sharing, Isolation and Audit

- **Revision 2.**
- **Rule:** all authorization is enforced server-side in `CompanyAccessService` and `EntitlementService`.

> **Phase C final (2026-12-09).** Five roles (Owner, Admin, Campaign Manager, Editor, Analyst) and a server-side capability table (`company-access.ts`) supersede the Owner/Admin/Employee matrix below where they differ. Final decisions: **D-C2** nobody, the Owner included, sees another member's contacts or lists unless that member shares them (read-only, audited, revocable at once); **D-C3** Campaign Managers send on their own by default, every technical safety control unchanged; **D-C5** CSV report export, no contact data. The authoritative matrix, privacy proof, export controls and security review are in [phase-c-finalization.md](phase-c-finalization.md) §1–§4 and §9.

## 1. Access-control matrix
**Legend:**
- ✅ allowed
- **F**: allowed if the admin set the employee flag
- **O**: own or assigned resources only
- ❌ denied
- **E**: also needs an active entitlement

| Capability | Company Admin | Employee | No company role | Server enforcement |
|---|---|---|---|---|
| See the tab and introduction | ✅ | ✅ | ✅ | none needed |
| Create a company draft | ✅ | ✅ | ✅ | authenticated |
| Edit company profile | ✅ | ❌ | ❌ | `requireCompanyAdmin` |
| Add, verify, re-check or disconnect domains; view DNS records | ✅ E | ❌ | ❌ | admin + `company.domains` |
| See which domains are connected (names only) | ✅ | ✅ | ❌ | member |
| Create, confirm, disable or assign sender identities | ✅ E | ❌ | ❌ | admin + `company.identities` |
| Use an identity to send | if granted | if granted and confirmed (O) | ❌ | existing `senderAuthorizationIssues` |
| Invite employees | ✅ E (≤ `maxEmployees`) | ❌ | ❌ | admin + `company.employees` |
| Activate, suspend or remove employees | ✅ | ❌ | ❌ | admin |
| Release locked contacts of a removed member (D-C6); resolve duplicates (D-C6-A) | Owner only | ❌ | ❌ | owner, re-checked in the transaction; receiver's contact limit checked (D-C6-B); admins see counts only |
| Set employee flags and quotas | ✅ (≤ policy and entitlement) | ❌ (cannot raise own) | ❌ | admin; validation |
| Company policies and limits | ✅ | ❌ | ❌ | admin |
| View all campaigns, any employee | ✅ | ❌ | ❌ | admin |
| Create campaign | ✅ | ✅ | ❌ | member |
| View or edit campaign | ✅ | O (owner or assignee; COMPANY-visibility read) | ❌ | `campaignVisibilityWhere` |
| Assign or transfer campaigns | ✅ | ❌ | ❌ | admin |
| Approve campaigns | ✅ (separation of duties honoured) | ❌ | ❌ | admin; existing approval rules |
| Schedule | ✅ | F `canSchedule`, O | ❌ | flag check |
| Start, pause or cancel sending | ✅ E | F `canSend`, O, E | ❌ | flag + entitlement + existing readiness |
| Own contacts: add, import, edit, delete | ✅ (own contacts) | F `canImportRecipients` to add/import; own contacts only | ❌ | `ownerKey = caller` |
| View other members' contacts | ✅ read-only | ❌ | ❌ | admin |
| Recipient lists | ✅ own; share own lists | own lists only; admin-shared lists usable, never readable | ❌ | `listVisibility`, owner rule |
| Do-not-email (suppression) list (D-C7) | total and counts by reason; addresses only in own scope (own contacts, contacts shared with them, entries they added); add; remove company-added entries in scope | Campaign Manager: addresses in own scope, add. Editor and Analyst: counts only, cannot add | ❌ | `contacts.use` to add; scope in SQL; out-of-scope remove = 404. Enforcement is always company-wide |
| Change sender or reply-to of another person's campaign whose owner holds the contacts (F1/F2) | ❌ (only the campaign's owner) | ❌ | ❌ | `COMPANY_SENDER_OWNER_ONLY`; Editors' campaigns exempt |
| Send a member's own campaign to the member's list (F3) | only with the member's explicit permission for that list and person | Campaign Manager: same | ❌ | `CompanyContactUseGrant`, re-checked by the engine at every step; sharing (R-14) is view only |
| Receive a removed member's work (D-C6-D) | Owner, Admin | Campaign Manager only | ❌ | `eligibleSuccessor`, re-checked in the transaction |
| Own reports and analytics | ✅ | O | ❌ | visibility |
| Company reports, activity and audit log | ✅ | ❌ | ❌ | admin |
| Connect personal Gmail | policy | policy (connector-only; never shared) | ❌ | `employeeGmailAllowed` + Phase 8 |
| Issue internal preview grants | ❌ | ❌ | platform administrator only | `PLATFORM_ADMIN_USER_IDS` |

## 2. Company-level resource-sharing rules
| Resource | Owned by | Shared with employees as | Employees may modify? |
|---|---|---|---|
| Domains and DNS configuration | Company | Domain names only (no records or secrets) | ❌ |
| Sender identities | Company | Only identities assigned to the employee (and confirmed) | ❌ |
| Personal identity (`alex@`) | Company, assigned to Alex | Alex only (personal confirmation binds it to Alex) | ❌ |
| Personal Gmail connection | The connecting employee | Nobody | Own connection only |
| Sending policy and company limits | Company | Effective values shown read-only | ❌ |
| Quotas | Company (per employee) | Own quota shown | ❌ |
| Suppression and unsubscribes | Company | Applied automatically to every send | ❌ |
| Contacts | The member who added them (`Contact.ownerKey`) | Never automatically. Owner and admins can view read-only only while the member shares (R-14 / D-C2), audited | Own contacts only |
| Recipient lists | Owner member; always limited to the owner's contacts | PRIVATE: the list's owner only (Owner and admins too while the member shares, audited); COMPANY (admin's own lists only): members can send to it, never see its contacts | List owner (and admins for their shared lists) |
| Campaigns | Owner employee, within the company | PRIVATE: owner, assignees and admins; COMPANY: read for all | Owner, assignees and admins |
| Templates | Company | All employees (read); own templates editable | Own only |
| Reports and CSV export | Company | Owner, Admin, Analyst: company-wide; Campaign Manager and Editor: own and assigned campaigns; CSV download for all but Editors; never contact data | n/a |

**Configured once:** domain, DNS, identities, policy, reply-to and postal footer, limits. Employees inherit them. There are no per-employee setup steps.

## 3. Tenant and intra-company isolation
| Layer | Control | Tag |
|---|---|---|
| Between companies | `workspaceId` on every row; composite foreign keys; lookups always `{id, workspaceId}` | [EXISTS] |
| Company versus personal | A company is its own workspace (`kind=COMPANY`); personal workspaces never share rows with it | [EXISTS] mechanism, [NEW] kind |
| Between employees | `campaignVisibilityWhere` and `listVisibilityWhere` are mandatory in every campaign, list, delivery, report and export query. A not-visible resource returns 404. | [NEW] |
| **Legacy-route bypass** | The existing workspace routes (`/workspaces/:w/campaigns`, contacts, segments, sending, analytics, …) would otherwise let an EDITOR read all campaigns and contacts in the workspace. For `kind=COMPANY`, `legacy-route.guard` denies these routes to Employees (403 `USE_COMPANY_MODULE`); admins are redirected in the UI. This is tested route by route. | [NEW] guard, [MODIFY] controllers |
| Send path | Actor-bound identity authorization (always enforced in production); quotas keyed by workspace and user; holds and platform approval unchanged | [EXISTS] / [NEW] |
| Entitlement | Checked on the server for every gated action, including the background send path (a lapsed grant pauses new sends with a plain reason) | [NEW] |
| Secrets | Domain-provider setup secrets and tokens are encrypted and never returned; read-only database roles cannot read them | [EXISTS] |

**Threats and mitigations:**
| Threat | Mitigation |
|---|---|
| Insecure direct object references across employees | Visibility helpers, 404s, the endpoint × role × ownership test matrix |
| Legacy-route bypass | Guard plus tests |
| Self-escalation (quota or flags) | Admin-only writes; validation against policy and entitlement |
| Identity squatting | Admin creates identities; personal confirmation by the assigned employee |
| Domain hijack | Ownership TXT; reservation; admin-only |
| Grant misuse | Only platform administrators; reason and expiry required; platform audit; never a subscription row |
| Ex-employee access | Existing removal effects plus reassignment of campaigns. Contacts and lists move only if the member shared them. Otherwise they are locked (D-C6): no one sees, sends to or exports them until the Owner releases them, explicitly and with an audit record. Addresses the receiver already had can then be resolved by the Owner (D-C6-A). The receiver must be an Owner, Admin or Campaign Manager (D-C6-D), within their contact limit (D-C6-B). Do-not-email entries keep applying after removal, re-invitation, transfer and merge (D-C7) |
| Admin impersonation | Not needed and not built; monitoring is through admin APIs |

## 4. Audit events (existing `AuditEvent` table; new action names)
| Area | Actions |
|---|---|
| Company | `company.created`, `company.profile-updated` |
| Entitlement | `company.entitlement-granted` and `company.entitlement-revoked` (also `PlatformAuditEvent`) |
| Domains | `company.domain-added`, `company.domain-checked`, `company.domain-connected`, `company.domain-needs-attention`, `company.domain-disconnected` |
| Identities | `company.identity-created`, `company.identity-confirmed`, `company.identity-assigned`, `company.identity-unassigned`, `company.identity-disabled` |
| Employees | `company.employee-invited`, `company.employee-flags-updated`, `company.employee-quota-updated`, `company.employee-suspended`, `company.employee-reactivated`, `company.employee-removed`, `company.campaigns-reassigned` |
| Policy | `company.policy-updated` |
| Campaigns | `company.campaign-assignment-changed` (existing campaign and sending events continue) |
| Quotas | `company.quota-exhausted` (throttled) |

**Metadata rules:**
- IDs and codes only.
- Domain names and company identity addresses are allowed (company data, OD-7).
- Never recipient data, content, DNS secrets or tokens.
