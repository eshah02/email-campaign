# Company Campaign Sending: Moderated Usability Sessions (preparation)

**Status:** prepared 2026-12-07. **No session has been held.** Usability is not tested until real non-technical participants have completed these sessions and the findings are recorded. Developer walkthroughs (Phase B report §9) do not count.

## 1. Goal

Find out whether people without technical knowledge can set up and use Company Campaign Sending without help, and where they get stuck.

## 2. Participants (3 to 5)

| Who | How many | Must have | Must not have |
|---|---|---|---|
| **Company admin** (owner or office manager who would set the company up) | 2 | Runs or manages a small team; sends newsletters or offers by email (any tool, even Outlook) | IT, developer or DNS-administration job |
| **Employee** (salesperson, shop assistant, receptionist) | 2 to 3 | Uses email and spreadsheets at work | Ever having configured email-marketing software |

- Recruit people **outside** the project team. Avoid friends of the moderator where possible.
- Every participant signs the consent form ([consent-form.md](consent-form.md)) before the session.
- Optional thank-you payment, per the owner's decision.

## 3. Session format

- **60 minutes**, one participant at a time. Remote (screen sharing) or in person.
- **Moderator** reads the scripts word for word and does not help unless the participant has been stuck for 3 minutes or asks to give up. Every help is recorded as an *assist*.
- **Note-taker** fills in the observation sheet ([observation-sheet.md](observation-sheet.md)).
- Think aloud: "Please say what you are looking for and what you expect to happen."
- Recording (screen and voice) only with consent. Recordings are kept in the owner's chosen private location, never in the repository.

## 4. Tasks

Admin script: [tasks-admin.md](tasks-admin.md). Employee script: [tasks-employee.md](tasks-employee.md). Together they cover:

| Workflow | Admin | Employee |
|---|---|---|
| Create the company, read the locked-plan message | A1 | — |
| Domain connection (DNS records, check, connected) | A2 | — |
| Sender address creation, mailbox confirmation, assigning it to an employee | A3 | E1 (find "my addresses") |
| Inviting an employee with permissions and limits | A4 | E0 (accept invitation) |
| CSV import (clean file, then a messy file) | A5 | E2 |
| Contact management (add one with agreement, find, edit, delete, do-not-email) | A6 | E3 |
| Recipient lists (create, add people, share) | A7 | E4 |
| Campaign creation (write, sender, list) | — | E5 |
| Approval (request, approve, ask for changes) | A8 | E6 |
| Scheduling | — | E7 |
| Reading reports and activity | A9 | E8 (my dashboard) |

**Sending stays paused** on the platform. *Schedule* saves the schedule and explains that it will not go out until sending resumes (no error, no delivery). *Send now* ends with the "EmailGenZ has paused all sending" explanation. That is the expected result; the question is whether the participant understands it.

**Moderator assistance (owner decision, revision 3):** DNS records are published by the moderator while the participant follows the steps, and sender addresses are confirmed by platform staff (no confirmation email is sent in staging). See [../staging-readiness-report.md](../staging-readiness-report.md) §5.

## 5. Measures

| Measure | How |
|---|---|
| Task success | Completed unaided / completed with assist / failed or gave up |
| Time on task | From reading the task to saying "done" |
| Errors | Wrong path, wrong button, error message seen |
| Single Ease Question after each task | "How easy was that?" 1 (very hard) to 7 (very easy) |
| System Usability Scale | 10 questions at the end ([observation-sheet.md](observation-sheet.md)) |
| Quotes | Words that show confusion or confidence |

**Success targets** (proposed): at least 80% of tasks completed without help; average task ease of 5 or more; SUS of 68 or more. Any task that two or more participants fail is a defect to fix before production.

## 6. Environment (needs owner approval before use)

Sessions need the **staging** environment with the company module turned on. The pre-staging checklist below must be completed and approved first. Nothing has been deployed.

| Requirement | How it will be checked | Status |
|---|---|---|
| Staging deployment plan presented | [phase-b-migration-and-staging-plan.md](../phase-b-migration-and-staging-plan.md) §3–§4 | Prepared, **awaiting approval** |
| Backup and restore process confirmed | Encrypted backup of the staging database plus a restore test into a disposable database ([staging-readiness-report.md](../staging-readiness-report.md) §4, steps R1–R5). The manifest is shown to the owner. | **Not done** |
| Staging uses isolated data | Read-only check on 2026-12-07: staging has its own Postgres service, volume, host and password; the staging app is bound only to it (readiness report §3.1). | **Verified**; contents to record at S2 |
| Isolated sending credentials | Staging has **no** provider key, no account email key and all sending switches off; every secret differs from production (§3.3–§3.4). `staging-env-check`: SAFE 28/28 (2026-12-08). | **Verified** |
| No access to production by accident | Separate database and secrets; Railway isolates each environment's network. The staging frontend's API origin (Vercel) must be checked by the owner (B5). | **Verified except the frontend (owner)** |
| Test accounts | One owner account per admin participant, created by the moderator before the session. Test mailboxes the moderator controls (for invitations and sender confirmation). | Prepared on approval |
| Test domain | A domain the moderator controls. **Moderator-assisted DNS**: the participant reads the steps and copies the records; the moderator publishes them. Reaching *Connected* needs owner decision D1. | **Blocked on D1** |
| Test files | [test-data/](test-data/): clean and messy CSV files and an Excel file | **Ready** |
| Explicit owner approval | Before any staging deployment or change | **Pending** |

## 7. Open decisions for the owner

1. Approve the staging deployment (plan in the migration and staging document; blockers in the [staging readiness report](../staging-readiness-report.md)).
2. ~~Test domain: participants editing DNS, or the moderator doing it~~ **Decided: moderator-assisted DNS.** Still open: **D1**, how the test domain reaches *Connected* without a real provider.
3. ~~Sender confirmation emails in staging~~ **Decided: platform-staff confirmation**, no email (`COMPANY_STAFF_SENDER_CONFIRMATION=true` in staging only).
4. ~~Scheduling task~~ **Decided: keep the hold.** Scheduling now saves cleanly while paused.

## 8. After the sessions

Fill in [results-template.md](results-template.md) per participant, then a summary: success rates, ease scores, SUS, the top problems ranked by how many participants hit them, and the proposed fixes. Fixes are retested with at least one new participant.
