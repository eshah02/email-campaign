# Company Campaign Sending: Product Requirements, Navigation, Interfaces and Workflows

- **Revision 2:** the Updated Product Requirements take priority.
- **Tags:** [EXISTS] · [MODIFY] · [NEW].

## 1. Roles
| Role | Who | Mapped to (internal) |
|---|---|---|
| **Company Admin** | Company owner and administrators: complete company-level management and monitoring | Workspace `OWNER` (exactly one, the company creator) or `ADMIN` |
| **Employee** | Campaign work within authorized scope | Workspace `EDITOR`, plus module permission flags in `CompanyMemberSettings` [NEW] |
| Platform administrator | EmailGenZ staff | `PLATFORM_ADMIN_USER_IDS` [EXISTS]. Issues internal preview grants [NEW]. |

**Employee permission flags** (set by the admin; employees cannot change their own):

| Flag | Meaning | Default |
|---|---|---|
| `canSend` | May start sends of own or assigned approved campaigns | false |
| `requiresApproval` | Campaigns need admin approval before sending | true |
| `canSchedule` | May schedule campaigns | true |
| `canImportRecipients` | May import contacts into own lists | true |
| `dailyQuota`, `monthlyQuota` | Sending quotas; null means the company default | null |

## 2. Product requirements (traceable)
### PR-1 Navigation and access
| ID | Requirement | Implementation | Tag |
|---|---|---|---|
| PR-1.1 | A separate tab, **Company Campaign Sending**, visible to every authenticated user | Navigation entry in the main dashboard shell | [MODIFY] navigation; [NEW] module |
| PR-1.2 | Its own interface and workflows | Module routes and screens under `components/company/*` | [NEW] |
| PR-1.3 | Company functionality requires an eligible entitlement (Company Plan in Phase D). Without one: users can read the module's introduction and create a company draft, but **cannot** connect domains, add DNS records, create identities, invite employees or send. | `EntitlementService`; server-side guards on every gated endpoint | [NEW] |
| PR-1.4 | No subscriptions, payments or checkout now. Locked screens say "Company sending requires a Company Plan (coming soon). Contact us for early access." | UI copy; no payment calls | [NEW] |
| PR-1.5 | Development and testing access through a controlled **internal preview grant**, not a fake subscription | `CompanyEntitlementGrant` (source `INTERNAL_PREVIEW`), issued by platform administrators, audited, with expiry; module master switch `COMPANY_MODULE_ENABLED` | [NEW] |

### PR-2 Domain Connection (admin only, one time, central)
| ID | Requirement | Tag |
|---|---|---|
| PR-2.1 | Add company domain | [EXISTS] engine; [NEW] wizard |
| PR-2.2 | Verify ownership (TXT record) | [EXISTS] |
| PR-2.3 | Display the required DNS records, with copy buttons and a provider-specific "where to paste this" | [EXISTS] records and provider detection; [NEW] presentation |
| PR-2.4 | Guide SPF, DKIM and DMARC, each with a one-sentence plain explanation | [EXISTS] evaluation codes; [NEW] explanations |
| PR-2.5 | Verify automatically (background re-check) and on demand ("Check now", rate-limited) | [EXISTS] (Phase 7D re-check; check endpoint) |
| PR-2.6 | Clear status: *Not started → Waiting for DNS → Partly connected → Connected → Needs attention* | [NEW] status mapping over existing states |
| PR-2.7 | Enable company sending identities only after successful verification | [EXISTS] (identities require a verified domain) |
| PR-2.8 | Domains belong to the company workspace and are stored centrally; there is one configuration per company; a domain cannot be claimed by two companies | [EXISTS] (`SendingDomain.workspaceId`, `domain-reservation.ts`) |
| PR-2.9 | Employees can never view the setup secrets, modify DNS settings or connect or remove domains | [MODIFY] guards (admin-only) |
| PR-2.10 | Plain-language errors and safe retry or re-verification | [NEW] explanation catalogue; [EXISTS] idempotent checks |
| PR-2.11 | Domain Connection is separate from campaign creation and sending | [NEW] UI separation |
| PR-2.12 | Connecting a domain **does not** create mailboxes or identities | Design rule |

### PR-3 Central sender identities
| ID | Requirement | Tag |
|---|---|---|
| PR-3.1 | The admin creates approved identities on verified company domains: shared (`sales@`) or personal (`alex@`, assigned to one employee) | [EXISTS] identity, classification and confirmation; [NEW] catalogue UI |
| PR-3.2 | Each identity's mailbox must be confirmed (replies reach a real mailbox) before use | [EXISTS] mailbox confirmation |
| PR-3.3 | The admin assigns identities to employees (or groups); employees see only identities assigned to them | [EXISTS] grants; [NEW] assignment UI and catalogue API |
| PR-3.4 | Personal Gmail connections and private identities are never shared or granted automatically | [EXISTS] (Gmail is connector-only; grants are explicit) |

### PR-4 Company Admin dashboard
Each item is backed by existing data plus [NEW] admin APIs and screens:
- **Employees:** list, invite, activate, suspend, remove (existing engine), and **activity** (from audit events and campaign actions).
- **Campaigns:** all company campaigns, every employee's campaigns, status and progress (from delivery counts), and filters (scheduled, running, completed, failed).
- **Reports:** sending statistics; delivery, bounce and failure reports (signed provider events where the provider supports them; acceptance-only otherwise, labelled as such).
- **Management:** campaign assignments, identities, domains, permissions and policies.
- **Analytics and audit:** company-wide analytics and the audit log.
- **No impersonation:** the admin never needs to log in as an employee.

### PR-5 Employee interface
| Employees **can** | Employees **cannot** |
|---|---|
| Use assigned identities | Add or modify DNS; connect or remove domains |
| Create and manage own or assigned campaigns | Change company policies |
| Manage recipients (own lists; company lists shared with them) | Increase their own quotas |
| Prepare and schedule (if `canSchedule`) | Access another employee's private campaigns without assignment |
| Send according to permissions (`canSend`, `requiresApproval`) | Access admin functions |
| Monitor own campaign progress, analytics and reports | n/a |

### PR-6 Company-level configuration
These are configured once by the admin and inherited by employees:
- domain;
- DNS authentication;
- identities;
- sending policy;
- shared sender configuration (reply-to, postal address footer);
- company limits.

Adding an employee means: invite, then set flags and identity assignment. **No employee setup steps.**

### PR-7 Entitlement-ready design
These are controlled later by the Company Plan:
- module access;
- domain connection (and number of domains);
- number of employees;
- sending limits;
- available features.

Designed now (04 §6); implemented in Phase D.

## 3. Navigation structure
```
Main navigation (existing tabs unchanged) + [NEW] "Company Campaign Sending"
└── Company Campaign Sending
    ├── (no company)        → Introduction · Create company · Join via invitation · Locked-state explanation
    ├── Company Admin
    │   ├── Overview         (health, today's sending, campaigns by state, alerts, setup checklist)
    │   ├── Domain Connection
    │   ├── Sender Identities
    │   ├── Employees        (list, invite, permissions, activity)
    │   ├── Campaigns        (all; filters by employee/state; assignment)
    │   ├── Recipients       (company lists, suppression)
    │   ├── Reports & Analytics
    │   ├── Policies & Limits
    │   └── Audit Log
    └── Employee
        ├── My Dashboard     (my campaigns, quota meter, what to do next)
        ├── My Campaigns     (own + assigned; create/schedule/send)
        ├── Recipients       (my lists + shared lists)
        ├── My Identities    (read-only list of assigned identities)
        └── My Reports
```
- **Several companies:** a user who belongs to more than one company gets a company switcher inside the module.
- **Company workspaces in the regular switcher:** they are hidden from the existing workspace switcher, or opened read-only (OD-2), so the module is the single interface.

## 4. Workflows
**W1. First visit (any user)** [NEW]
1. The tab shows an introduction.
2. Without an entitlement: a "Create company" draft (name and profile only) and a "Request early access" note.
3. With an entitlement (internal preview now; plan later): the full setup checklist.

**W2. Create company** [NEW]
1. Profile: legal name, website, postal address.
2. The workspace is created with `kind=COMPANY`, and the creator becomes **Company Admin (owner)**.
3. Checklist: ① Connect domain ② Create identities ③ Invite employees ④ Set policies.

**W3. Domain Connection** [NEW UI over EXISTS engine]
1. **Add domain.** Input `company.com`, with a plain explanation: "This is the part after @ in your company email."
2. **Prove ownership.** One TXT record. The provider is detected and shown: "Your domain is managed at Cloudflare. Open Cloudflare → DNS → Add record."
3. **Email authentication records.** Each record is shown with a purpose line:
   - **SPF** ("lists who may send for your domain");
   - **DKIM** ("a digital signature that proves emails really came from you");
   - **DMARC** ("tells inboxes what to do with emails that fail these checks").
   - Copy buttons; one record per card.
4. **Automatic checking.** "We check every few minutes; DNS changes can take up to 48 hours." A "Check now" button (rate-limited).
5. **Status and errors:** each technical code is mapped to plain language plus a fix (04 §2.3).
6. **Connected.** Domain marked **Connected**; the Sender Identities section unlocks.
7. **Re-verification:** periodic background checks, and an admin can re-run any time. A domain that degrades to **Needs attention** blocks new sends from its identities, with a plain message.

**W4. Create and assign identities** [EXISTS engine + NEW UI]
1. Choose a domain, then enter `sales` (or `alex`).
2. Type: shared or personal (personal is assigned to one employee).
3. A confirmation email goes to that mailbox; once confirmed, the identity is approved.
4. Assign it to employees.

**W5. Invite an employee** [MODIFY]
1. Enter the email, then the permission flags (and quotas, and identities to assign after joining).
2. The employee accepts.
3. The employee lands in **My Dashboard** with identities already available. No setup.

**W6. Employee campaign** [MODIFY]
1. Create the campaign. Owner = the employee; visibility = PRIVATE (owner, assignees, admins) by default (OD-4).
2. Pick an assigned identity.
3. Choose recipients from own or shared lists.
4. Schedule, or request approval.
5. The admin approves.
6. Send (if `canSend`), subject to quota.

**W7. Admin monitoring** [NEW]: the dashboard shows all employees' campaigns live. The admin drills into any campaign's progress and report, reassigns, pauses or cancels.

**W8. Offboarding** [EXISTS + NEW]: remove the employee (existing effects), reassign their campaigns and lists to a chosen employee, and the audit records it.

## 5. UX requirements (non-technical users)
- Every technical term gets a one-line explanation on first use, with a "Learn more" link.
- No raw error codes in the UI; codes appear only in a collapsible "Details for your IT person" section.
- One primary action per screen; progress indicators on multi-step flows; checklists on Overview and My Dashboard.
- Statuses use words and colour plus an icon, never colour alone (accessibility).
- Errors say what happened, why, and exactly what to do next. Retry is always safe and explained.
- Employees never see setup screens. Admins can always see what employees see (permission previews), without impersonation.
