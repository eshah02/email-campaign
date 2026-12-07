# Company Campaign Sending: Access Control, Resource Sharing, Isolation and Audit

- **Revision 2.**
- **Rule:** all authorization is enforced server-side in `CompanyAccessService` and `EntitlementService`.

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
| Do-not-email (suppression) list | ✅ view, add, remove company-added entries | add only (always applies to everyone) | ❌ | admin for view/remove |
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
| Contacts | The member who added them (`Contact.ownerKey`) | Never. Admins can view, not change. | Own contacts only |
| Recipient lists | Owner member; always limited to the owner's contacts | PRIVATE: owner and admins; COMPANY (admin's own lists only): employees can send to it, never see its contacts | Owner and admins |
| Campaigns | Owner employee, within the company | PRIVATE: owner, assignees and admins; COMPANY: read for all | Owner, assignees and admins |
| Templates | Company | All employees (read); own templates editable | Own only |
| Reports | Company | Own campaigns only | n/a |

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
| Ex-employee access | Existing removal effects plus reassignment |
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
