# Phase C, item O2: transaction safety for member removal and campaign creation (plan only)

**Status (updated 2026-12-09, Phase C):** COMPLETE — VERIFIED LOCALLY. Both changes are implemented as planned. Member removal and campaign creation each run in one transaction. Tests C9 and C10 in `company-phase-c-postgres` inject a database failure and prove that nothing changes. See `phase-c-report.md` §2.4. The original investigation follows unchanged.

~~BLOCKED — REQUIRES APPROVAL.~~ This document was first written as a read-only investigation, 2026-12-09, on `company/phase-a`.

## 1. What can go wrong today

### 1.1 Removing a member (`backend/src/company/employees.service.ts`, `remove`)

The removal runs as three separate steps:

1. `MemberAdminService.remove()` (`backend/src/members/member-admin.ts:114`) deletes the membership in its own transaction, then commits.
2. A second transaction runs `reassignMember()` (`backend/src/company/contact-lists.ts:72`). It moves contacts, campaigns and lists, renames lists and cancels affected approvals.
3. Audit records are written outside both transactions.

**Failure between steps 1 and 2.** Step 2 can fail because of a lock wait, a pool timeout (Prisma P2028), the 60-second timeout on a very large contact transfer, or a process restart. The membership is already gone, but:

- the removed person's contacts, lists and campaigns stay owned by a user who is no longer a member;
- the admin cannot retry, because `remove` looks up the membership first and now returns 404;
- nothing in the product can repair this; it needs a manual database fix.

Nothing leaks: a non-member can't sign in to the company, and the engine refuses lists whose owner rules fail. But the data is stranded, and campaigns that were approved before the removal keep an owner who no longer exists.

**Failure in step 3.** The removal and transfer are committed but the audit record is missing. This is a compliance gap, not a data defect.

### 1.2 Creating a campaign (`backend/src/company/campaigns.service.ts:114`, `create`)

1. The engine's `CampaignService.create()` (`backend/src/campaigns/campaign.service.ts:101`) inserts the campaign, its content and revision 1 in one transaction, then commits.
2. A separate `campaign.update` sets `ownerUserId` and `visibility`.
3. The audit record is written separately.

**Failure between steps 1 and 2.** The result is an empty "Untitled campaign" with `ownerUserId = null` and the column default `visibility = 'COMPANY'`:

- the employee who created it can't see it (employees only see campaigns they own);
- admins see an ownerless draft;
- the employee retries and gets a second campaign, so there's a duplicate.

The orphan has no content, recipients or sender, so it can't be sent. The impact is low, but it's visible clutter and breaks "no duplicate campaigns".

## 2. Proposed change

### 2.1 Member removal: one transaction

- Split `MemberAdminService.remove()` into:
  - `removeInTx(tx, w, actorUserId, memberId)`: everything that runs in the transaction today, including taking the `workspace-members:<w>` advisory lock, checking the target and keeping the owner;
  - a wrapper that runs it in its own transaction and then does the Google disconnects.
- The wrapper keeps today's external behaviour, so the legacy `members.controller.ts` route is unchanged.
- In `CompanyEmployeesService.remove()`, open a single transaction (`maxWait 15000`, `timeout 60000`, as now) that runs:
  1. `removeInTx` (takes the members lock first);
  2. `reassignMember` (takes the `company-list-names:<w>` lock second);
  3. the audit records, written with `tx`, never `this.db`, to avoid the pool deadlock described in the Phase B report (PB-5).
- Run the Google disconnects after the commit, as now. Those are external calls and must not hold a database transaction.

**Lock order.** Always take the members lock, then the list-names lock, then any per-member contact lock. Nothing today takes them in the opposite order:
- contact add and import take only `company-contacts:<w>:<user>`;
- list operations take only list-names.

The plan also takes the heir's `company-contacts:<w>:<heir>` lock inside the transfer, last. That stops a concurrent contact add by the heir from racing the transfer.

**The heir's contact limit.** The transfer can take the heir past `personContactLimit`. That is today's behaviour and is kept. The admin chose the heir, and refusing would leave nowhere to put the contacts.

### 2.2 Campaign creation: one transaction

Add an optional fourth argument to `CampaignService.create(workspaceId, actor, raw, extra?)`. `extra` is `{ ownerUserId, visibility }`, written in the same `tx.campaign.create`.
- Only the company service passes it.
- The legacy controller's call is unchanged, so legacy campaigns keep `ownerUserId = null` and `visibility = 'COMPANY'`.
- The company audit record moves into the same transaction. That needs an `afterCreate(tx, campaign)` hook, or the company audit is written by a small helper that accepts `tx`.

**Duplicate requests.** A double-click still creates two drafts, both owned by the employee and both deletable. That's acceptable. An idempotency key would need a schema change, and is not proposed.

### 2.3 No schema change

Neither change needs a migration. The four applied company migrations are not touched.

## 3. Tests to add (in `company-phase-b-postgres` or a new `company-phase-c-postgres` suite)

| ID | Test | Expectation |
|---|---|---|
| C1 | Make `reassignMember` throw after the transfer (test-only fault injection through a module hook) | The membership still exists, nothing moved, there's no audit record, and a retry succeeds |
| C2 | Removal while the heir adds contacts concurrently (8 parallel adds) | No 500s, no deadlock, and the contact counts add up |
| C3 | Removal racing a concurrent role change or suspension of the same member | One wins; the other gets 409, never a half-removed member |
| C4 | Removal of the last owner | Refused with the existing message; nothing moved |
| C5 | Make the owner/visibility write fail in campaign creation (fault injection) | No campaign row, content or revision; no audit record |
| C6 | Legacy `POST /campaigns` | Still creates `ownerUserId = null`, `visibility = 'COMPANY'`; legacy campaign suites unchanged |
| C7 | Removal of a member with 10,000 contacts | Completes inside the 60 s timeout; measure the duration |

Regression: `company-module-postgres`, `company-phase-b-postgres`, the member-admin and campaign unit tests, and the full PostgreSQL runner once at the end.

## 4. Risks and rollback

- **Longer lock hold.** The members lock is now held for the whole transfer, up to the 60 s timeout for very large members. Invitations and role changes in that company wait meanwhile. This is acceptable for an admin action that happens rarely. C7 measures it.
- **Legacy behaviour.** The legacy route must keep its exact responses. C6 and the existing member-admin tests cover this.
- **Rollback.** The change is code only, with no migration. Reverting the commit restores today's behaviour.

## 5. Affected files

- `backend/src/members/member-admin.ts` (split `remove`)
- `backend/src/company/employees.service.ts` (`remove`)
- `backend/src/company/contact-lists.ts` (heir lock in the transfer)
- `backend/src/campaigns/campaign.service.ts` (`create` extra argument)
- `backend/src/company/campaigns.service.ts` (`create`)
- tests, as in §3

Estimate: about half a day including tests.

## 6. Decision needed

"Approved: implement Phase C item O2 as planned in `phase-c-o2-plan.md`."
