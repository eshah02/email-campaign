# Company Campaign Sending: Contacts, Recipient Lists and the Do-Not-Email List

**Status:** Phase A completion (owner clarification, 2026-12-07). This replaces **OD-6**, which described a shared company contact base. Every member now has their own private contacts.

## 1. Requirements (owner clarification)

1. Each employee can upload CSV files, add contacts manually, manage personal contact lists and run their own campaigns, within their permissions and limits.
2. The Company Admin has the same independent contact and campaign functionality.
3. The Admin can also monitor and manage all employee campaigns, approve or reject campaigns, and manage company-wide settings.
4. Employees must not see each other's private contacts, lists or campaigns.
5. Company-wide suppression applies to everyone.

## 2. Data model

| Element | Design |
|---|---|
| `Contact.ownerKey` (new, `TEXT NOT NULL DEFAULT ''`) | In a COMPANY workspace this is the user id of the member who owns the contact. In an individual workspace it is always `''`, the existing shared contact base, so nothing changes there. |
| Unique key | `(workspaceId, normalizedEmail, ownerKey)` replaces `(workspaceId, normalizedEmail)`. While every `ownerKey` is `''`, the new key accepts exactly the same rows as the old one. Two employees can each hold the same address privately. |
| Index | `(workspaceId, ownerKey, createdAt)` for the per-person contacts screen. |
| `CompanySendingPolicy.personContactLimit` (new, nullable) | The most contacts each employee may keep. Admins are exempt. Hard ceiling: 50,000 per person. |
| Agreement | Each company contact is created with `status = SUBSCRIBED`, `consentAt`, `consentSource` (the member's own words, e.g. "Signed up at our shop") and a `SUBSCRIBED` `ConsentEvent` whose proof records that a company member confirmed the agreement. Contacts cannot be added without that confirmation. |
| Recipient lists | `Segment` rows with `ownerUserId` and `visibility` (Phase A). Every company list filter starts with the rule `owner = <user id>`. |
| Manual lists ("Only the people I choose") | `AND [owner, status = SUBSCRIBED, tag = list:<uuid>]`. Membership is the internal tag `list:<uuid>` on each contact. The tag is never shown and never matches a user-chosen tag. |
| "All of my contacts" lists | `AND [owner, status = SUBSCRIBED]`. |
| Do-not-email list | The existing `Suppression` table, one row per address per workspace. In a company it is shared by every member. |

Migration: `20261209120000_company_contacts`. It adds a column with a constant default, adds a nullable column, creates two indexes and replaces one unique index. No row is updated or deleted. It passes the repository's migration check (no drift, no blocking statements).

## 3. Privacy rules and where they are enforced

| Rule | API layer (`CompanyContactsService`, `CompanyCampaignsService`) | Engine layer |
|---|---|---|
| A member reads and changes only their own contacts | Every contact query filters `ownerKey = caller`. Another member's contact id returns 404. | — |
| Admin oversight is read-only | `GET contacts?owner=<id>\|all` is admin-only. Write routes always use `ownerKey = caller`. | — |
| A list reaches only its owner's contacts | Lists are created only by the service, always with the owner rule first. Legacy segment routes stay closed to companies. | `compileRules` compiles `owner` to `ownerKey = <id>`. `companyDispatchRule` refuses any company send whose frozen audience has no top-level owner rule (`COMPANY_LIST_UNSCOPED`), at every dispatch step. |
| Employees cannot share lists | `createList` / `setListVisibility`: sharing (`COMPANY`) is admin-only, and an admin may share only their own list. Demoting an admin makes their shared lists private (Phase B). | Only a list owned by an **active admin** counts as shared. |
| A campaign uses only allowed lists (Phase B) | The campaign editor accepts the campaign owner's own lists or lists an active admin shares. An admin cannot attach an employee's private list. `campaign-options` lists only those. | `companyListAllowed()` at every dispatch step: the frozen list must still exist, still belong to the frozen owner, and be the campaign owner's own list or shared by an active admin. Otherwise the result is `COMPANY_LIST_NOT_ALLOWED`. Unsharing, demoting, or moving a list stops campaigns approved earlier. |
| Only your own lists and contacts in list membership | `listMembers` requires a manual list owned by the caller and contacts owned by the caller. | — |
| Picking a list for a campaign | Only lists you own or admin-shared lists (`listVisibility`). Others can send to a shared admin list but never see its contacts. | Owner rule frozen into the approved revision. |
| Company-wide do-not-email list | Any member can add an address. Only admins can see the list. Admins can remove only entries the company added (`manual`), never unsubscribes, bounces or spam reports. | `SendingService.suppress()` updates every contact with that address (all owners) and cancels queued messages. `eligible()` checks `Suppression` before every message. New contacts on the list are created already unsubscribed. |
| Activity feed | Contact sentences never include email addresses. | — |
| Schedules (Phase B) | Arming a schedule needs "can schedule". | A scheduled campaign stops at preparation (`COMPANY_SCHEDULE_NOT_ALLOWED`) if the employee who armed it lost "can schedule". |
| Authenticator policy (Phase B) | The workspace "require an authenticator" policy now applies to every `/api/company/:id/...` route (auth guard). | — |

## 4. Permissions and limits

| Who | Add / import contacts | Contact limit | Lists | Share lists | Do-not-email |
|---|---|---|---|---|---|
| Owner / Admin | Always | 50,000 | Own (all / chosen people) | Own lists only | Add, view, remove company-added entries |
| Employee | Needs "Can add and import contacts" (`canImportRecipients`, default on) | Company setting, at most 50,000 | Own only | Never | Add only; sees the count |

Rate limits per member: 300 manual adds/hour, 60 file previews/hour, 20 imports/hour, 120 do-not-email additions/hour.

## 5. File import

1. **Preview** (`POST /company/:c/contacts/import/preview`). The file is read by the existing reader (CSV or XLSX, at most 5 MB and 10,000 rows, with the existing workbook and formula protections). The response contains the headings, the first five rows and suggested columns. Nothing is saved.
2. **Import** (`POST /company/:c/contacts/import`). The member confirms the column mapping (email required; first and last name optional), confirms agreement and says how people agreed, and can choose one of their own lists. In one transaction, under a per-member advisory lock:
   - check the member's limit first (a file that would exceed it is refused whole, with the number still allowed);
   - skip addresses the member already has, but still add them to the chosen list;
   - create the new contacts, consent events and list tags in batches of 1,000.
   The response lists counts and the first 50 skipped rows with plain reasons.

## 6. Removing a member

When an admin removes someone, their campaigns and lists move to the person taking over (Phase A), and now their contacts do too. Moved lists always become **private** (Phase B), so the new owner's contacts are never shared without their choice. If the new owner already has a list with the same name, the moved list is renamed "Name (from <former member>)".

**Approvals after reassignment (owner decision O1).** Removal and reassignment happen in one transaction (`reassignMember()`). Every list of the new owner is marked `audienceChangedAt = now`. Every campaign using one of those lists that was waiting for approval, approved, scheduled, or sending without a prepared recipient list:
- has its approvals marked `INVALIDATED` and its schedules `CANCELLED` (the records are kept);
- has any unprepared send job cancelled (`AUDIENCE_REASSIGNED`);
- goes back to **Draft**.

The campaign shows "The approval of this campaign was cancelled because contacts were moved…". The activity feed and the audit log (`company.campaign.approval_cancelled`) record it. The owner must review the recipients and ask again; an admin approves afresh where approval is required. The **engine** enforces the same rule independently: while a campaign's recipients are not yet fixed, an approval given before `audienceChangedAt` is refused (`COMPANY_AUDIENCE_CHANGED`). Campaigns whose recipients were already fixed before the move keep going. Their recipient list cannot change. Campaigns frozen on a moved list's old owner are also refused (`COMPANY_LIST_NOT_ALLOWED`). `transferContacts()` changes `ownerKey` for every contact the new owner does not already have, and re-points the owner rule in the moved lists. If the new owner already has an address, the removed member's copy stays in the company records, visible to admins under the former member.

## 7. API

| Route | Who | Purpose |
|---|---|---|
| `GET /company/:c/contacts?q=&list=&page=&owner=` | Member (own); admin may pass `owner` | Paginated contacts (50 per page) with status, lists, count and limit |
| `POST /company/:c/contacts` | Admin, or employee with permission | Add one contact with agreement (optional `listIds`) |
| `PATCH /company/:c/contacts/:id` | Owner of the contact | Change names |
| `POST /company/:c/contacts/:id/remove` | Owner of the contact | Delete (delivery history kept, link cleared) |
| `POST /company/:c/contacts/import/preview`, `POST …/contacts/import` | Admin, or employee with permission | File import (section 5) |
| `POST /company/:c/lists/:id/contacts`, `…/contacts/remove` | Owner of the manual list | Add or remove own contacts (max 500 per call) |
| `GET/POST /company/:c/do-not-email`, `POST …/do-not-email/remove` | View and remove: admin. Add: any member. | Company-wide do-not-email list |
| `GET/POST /company/:c/lists`, `POST …/lists/:id/visibility` | Member / admin | Lists with `kind`, `canReceive`, `canShare`, `canAddContacts` |

## 7a. Recipient list names (owner decision O4)

- Names are unique **per owner** (database key `Segment(workspaceId, ownerKey, name)`; `ownerKey` is the owner's user id for company lists and `''` elsewhere, so individual workspaces keep one name per workspace). Checks ignore letter case.
- Names of lists **shared with the company** are unique among shared lists (checked when a list is created as shared or shared later, under a per-company lock).
- A refusal only ever mentions your own lists ("You already have a recipient list with this name") or shared lists everyone can see. A colleague's private list name is never revealed.
- The campaign list picker labels lists you don't own as "Name (shared by <owner>)".

## 8. Known limitations

- **Approved dynamic lists include contacts the owner adds later.** An approved campaign freezes the list *rule*, not a set of people. Contacts *moved* to the owner when a member is removed do **not** slip in (owner decision O1, section 6).
- **Employees learn when an address they add is on the do-not-email list.** They are told the contact cannot receive emails. They are not told who added it or why.
- Contacts that a new owner already holds stay with the removed member, visible only in the admin view.
- Admin oversight is view-only. Admins cannot edit or delete an employee's contacts.
- Taking an address off the do-not-email list does not resubscribe anyone. The person must agree again.
- Imports run inside the request (up to 10,000 rows). They are not a background job. Phase B measured a 10,000-row import at about 19 seconds locally. During that time, other adds by the same member wait (up to 15 seconds) and may be told to try again.
- Contact fields are email, first name and last name only. There are no custom fields or tags in the company screens.
