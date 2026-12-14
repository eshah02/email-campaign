# Company & Team Campaign Sending: activation readiness

**Read-only assessment, 2026-12-15, of the code at `756c6f9`** (unchanged in PR #12).

**Verdict: NOT READY to activate.**
- The server-side permission model matches the documented matrix, and no critical or high defect was found.
- Activation is blocked by unexecuted verification (staging V1–V23, signed-in checks, usability) and four low-severity defects to fix or decide.

## 1. Implementation status

| Feature | Status | Evidence |
|---|---|---|
| Module flag (`COMPANY_MODULE_ENABLED`, only the exact string `'true'`) | Implemented; unset (off) in production and staging | `entitlement.ts:25`; `company-access.ts:59,64`; `company.service.ts:26` |
| Send engine refuses company jobs while the flag is off | Implemented | `company-rules.ts:150` → `sending.service.ts:108` |
| Generic `/workspaces/:id` routes closed to company workspaces | Implemented, independent of the flag | `auth.guard.ts:17-18` |
| Roles: Owner, Admin, Campaign Manager, Editor, Analyst | Implemented | `company-access.ts:23-39` (`CAPABILITIES`); an unknown role is treated as Analyst (`:44`) |
| Private contacts, view-only sharing, locks on removal | Implemented | `contacts.service.ts:89-110,180-241`; `employees.service.ts:242-380` |
| Campaign-use permission per list and person (F3) | Implemented | `contacts.service.ts:139-175`; `company-rules.ts:90-96` |
| Entitlement grants and preview limits | Implemented | `entitlement.ts:34-54`; `company.service.ts:111-160` (≤ 90 days, ≤ 250 people, ≤ 3 domains) |
| Company and per-person send limits | Implemented | `company-rules.ts:43-62`; `sending.service.ts:162,201` |
| Report export (counts only) | Implemented | `report-export.ts:30-47` |
| Campaign-count limit per plan | Not built (known product gap) | `production-readiness-report.md` |

## 2. Permission and security audit

**Matrix:** every row of `phase-c-finalization.md` §1 matches the code. No rule is enforced only in the frontend; the server recomputes rights for every action.

| Role | What the code allows |
|---|---|
| Owner, Admin | Manage the company (`requireAdmin`); approve any campaign. Admins cannot manage other Admins or the Owner (`employees.service.ts:64-70,120,217`). Only the Owner releases locked contacts or resolves duplicates (`:329,337`). |
| Campaign Manager | Sends within their own settings; approves only their own request, re-checked by the engine (`company-rules.ts:181`; `sending.service.ts:121`). |
| Editor | Content only. List, sender, sender name and reply-to changes are refused (`campaigns.service.ts:231`); sending is refused (`:313`; `company-rules.ts:27-29`). |
| Analyst | Read-only; company reports and export (`company-access.ts:27,38`). |

**Isolation:** every company request requires the caller's ACTIVE membership of that COMPANY workspace, and otherwise returns 404 (`company-access.ts:63-70`). Lookups are scoped to the workspace throughout. Cross-company id substitution is covered by tests C8 and B3.

**Contact privacy:**
- Contacts are filtered by `ownerKey`. Owner and Admins see a member's contacts only while that member shares, read-only, and each view is audited.
- Members can edit or delete only their own contacts.
- Do-not-email addresses are shown only within the viewer's own scope.

**Sending authorisation:** `problems()` runs at send start, at claim and immediately before the provider call (`sending.service.ts:159,212,224`). It covers:
- the entitlement;
- the flag;
- list scope (`companyListAccess`);
- the person's sending rights;
- whether the sender and approver are still active;
- the limits;
- the platform suspension.

No path sends while the suspension is on.

**F3:**
- A grant covers one list and one person, needs explicit confirmation and is audited. Revoking is idempotent.
- The engine requires both people to be ACTIVE and the grantee to hold a sending role.
- Removing a member revokes grants in both directions.

### Confirmed defects (low; none can send while the module is off or the suspension is on)

**Status (2026-12-15):** D1, D2 (campaign and contact edits) and D4 are fixed, and D3 is decided, on branch `fix/company-activation-defects`. Regression test: `company-phase-c-postgres` C21. Do-not-email audit rows still carry no address (deliberate, D-C7).

| Id | Finding | Location | Fix |
|---|---|---|---|
| D1 | Accepting an invitation ignores the module flag: an invitation issued while the flag was on can still be accepted after it is turned off, creating an active company membership and settings. Sending is still refused. | `saas.controller.ts:153-172` (no `requireModule`) | Return 503 for company invitations while the flag is off, or expire pending company invitations when it is switched off |
| D2 | Audit gaps: campaign edits (including another person's list, sender or reply-to) write no `company.*` event; contact edits are not audited; do-not-email add and remove are audited without the address (deliberate, decision D-C7). | `campaigns.service.ts:222-267`; `contacts.service.ts:323-332,459,481` | Add `campaign.updated` (names of changed fields) and `contact.updated`; consider a hashed address for do-not-email |
| D3 | An Admin can stop another Admin's company-wide list being shared company-wide. Campaigns using it then stop at dispatch. The change is audited. | `campaigns.service.ts:427-443` | Limit visibility changes to the list owner, or record it as a design decision |
| D4 | F3 permissions survive the list owner's demotion to Editor or Analyst. The owner's role isn't checked, and role changes don't revoke grants. | `company-rules.ts:93-95`; `employees.service.ts:208-228` | Check the owner's role too, and revoke grants on demotion |

### Concerns not proven

- **S1:** revoking an F3 permission and a dispatch claim take different locks. A revoke that commits just after the final check could let messages already in flight go out. The window is small, and no concurrent test exists.
- **S2:** the flag is global. Once it is on, every signed-in user can create up to 5 company shells. Without an entitlement grant they cannot add contacts, lists or campaigns, invite people, add domains or send, but they can edit the profile and settings and add do-not-email entries. There is no allowlist.
- **S3:** not verified whether company invitation emails respect the sending suspension. They are transactional email.

## 3. Outstanding activation requirements

1. Staging checks V1–V23 have never been run (staging has no users). Add a V-check for F3.
2. Signed-in production verification (see the dependencies report, section A).
3. Usability sessions have not been held.
4. ~~Fix D1, D2 and D4; decide D3~~ (done on `fix/company-activation-defects`, pending merge). Still to decide: S2 (allowlist or accept) and S3.
5. Monitoring: company-specific alerting, such as `COMPANY_*` pause reasons and entitlement-grant expiry.
6. No end-to-end company send through the real provider has ever been done. This needs the platform suspension lifted, which is a separate decision.

## 4. Tests required before activation

- **Existing, must pass:**
  - backend unit tests `company-*.test.cjs`;
  - `company-module-postgres` (14), `company-phase-b-postgres` (16), `company-phase-c-postgres` (21);
  - `frontend/test/company-module.spec.ts` (37 in the company Playwright configuration).
- **Last run:** all passed on 2026-12-14 at this code.
- **To add:**
  - ~~invitation acceptance with the flag off (D1); audit events (D2); list un-sharing (D3); owner or grantee demotion with an active F3 grant (D4)~~: added as C21;
  - a concurrent revoke-versus-claim test (S1);
  - revoking the entitlement mid-send pauses a running job;
  - a staging F3 check.

## 5. Safe activation sequence

Each step is separately approved and verified before the next.

| Step | Action | Verify | Rollback |
|---|---|---|---|
| 1 | Fix D1, D2, D4 (and D3 or S2 as decided) in a reviewed PR; run all company suites | Suites green, new tests included | Revert the PR |
| 2 | **Staging:** `COMPANY_MODULE_ENABLED=true`, suspension kept on; seed staff accounts; run V1–V23 plus F3 | Expected refusals and audit rows; no send jobs leave the simulator | Unset the flag: routes return 503 and the engine refuses |
| 3 | **Production:** enable the flag with the suspension on; signed-in verification with staff accounts only | Tab loads; a company without a grant is plan-gated; generic routes 404; no send jobs | Unset the flag |
| 4 | **Single pilot company:** one `INTERNAL_PREVIEW` grant with small daily and monthly limits and minimum features; usability sessions | Limits enforced, audit complete, monitor quiet | Revoke the grant (`company.controller.ts:303`): the next dispatch step stops with `COMPANY_PLAN_REQUIRED` |
| 5 | **First real company send** (needs the platform suspension lifted under its own approval): internal list first | Pause reasons, delivery events, monitor | Turn the suspension back on (database control and environment variable); it is checked at every step |
| 6 | **Wider rollout:** one grant per customer, each ≤ 90 days, expiry monitored; a PLAN source before general availability | Per-company limits and audit | Revoke grants |
