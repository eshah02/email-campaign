# Company Campaign Sending: Phase B Usability Test Plan

**Status (2026-12-08, revision 5): PENDING. No usability session has been held.** This is the execution package: each scenario has its starting conditions, exact steps, expected results, pass/fail criteria, and empty fields for the actual results and for errors or confusion. Every "Actual result", "Errors or confusion" and "Pass/fail" field below is empty on purpose. They are filled in only from real sessions with real participants. Automated Playwright tests (company module 25/25) check that the screens behave as designed. They do **not** show whether people can use them, and they do not count as usability validation.

The Phase B verdict stays **CONDITIONAL** until these sessions have been held and their findings reviewed by the owner.

This plan is organized by scenario. The session logistics are in the existing kit in [usability-testing/](usability-testing/README.md): recruiting, consent, the word-for-word moderator scripts (`tasks-admin.md`, `tasks-employee.md`), the observation sheet, the results template and the test files. Each scenario below says which script tasks it uses.

## 1. Before any session

| Prerequisite | Status |
|---|---|
| Owner approval of the staging deployment ([staging-readiness-report.md](staging-readiness-report.md) §8) | **Pending** |
| Staging blockers B1–B7 resolved, including the staging build and the staging frontend's API origin | **Open** |
| Encrypted backup and restore test on staging (R1–R5) | **Not done** |
| D1: how the test domain reaches *Connected* without a real email provider | **Built** (staging provider simulator, staging-readiness §5.4); enabling it in staging needs approval 1 |
| `COMPANY_STAFF_SENDER_CONFIRMATION=true` in **staging only**, with sending still suspended | **Set** on 2026-12-08 (owner-authorized, no deploy). Production: not set, and refused by the server if it ever is. |
| `COMPANY_MODULE_ENABLED=true` in **staging only** | Not set (needs the staging approval) |
| 3–5 recruited participants (2 admins, 2–3 employees), each with signed consent | Not recruited |
| Moderator and note-taker named; test mailboxes and test domain controlled by the moderator | Not assigned |

**Fixed conditions for every session:** platform sending stays **suspended**. No real email is delivered. DNS records are published by the moderator (moderator-assisted DNS), and sender addresses are confirmed by platform staff (no confirmation email in staging).

## 2. How to record a scenario

- **Pass:** completed without help. **Pass with assist:** completed after the moderator helped (record what was said). **Fail:** gave up, or finished with a wrong result.
- Record the time on task, the wrong paths and buttons, every error message seen (quote it exactly), and the 1–7 ease answer.
- **Errors or confusion:** quote the participant's own words. Never paraphrase into a conclusion, and never fill in an expected reaction.
- A problem that two or more participants hit is a defect to fix before production.

---

## Scenario 1: Company administrator

**Script tasks:** A1, A4, A6, A7, A8, A9 (`tasks-admin.md`). **Participant:** admin.

| | |
|---|---|
| **Starting conditions** | Signed in as a new account with early access and no company. Test files available. Sending suspended. |
| **User actions** | Set up the company "Bright Bakery". Invite Sam with *needs approval* and a 100-a-day limit. Put Maria on the do-not-email list. Try to look at Sam's contacts (Sam has not shared them). Create and share the list "Regulars". Approve, or ask for changes on, a campaign Sam submitted. Find this month's sending total and Sam's recent activity. |
| **Expected results** | Company created; the participant can say why some areas are locked. The invitation shows *Needs approval* and a 100-a-day limit. Maria appears on the do-not-email list (not deleted). The participant finds that Sam's contacts are not visible, and can say why: Sam has not chosen to share them (R-14). If the moderator then has Sam share, the participant finds them in a read-only view. "Regulars" is created with three people and shared. The campaign is approved (*Campaign approved.*), or sent back with a comment. Reports and activity are found. |
| **Pass/fail criteria** | Pass if all seven admin tasks are finished without help and Maria is blocked rather than deleted. Fail if a campaign is approved by mistake, Maria is deleted instead of blocked, or the participant believes they can see or change Sam's private contacts without Sam sharing. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario 2: Employee / staff user

**Script tasks:** E0, E1, E3, E4, E5, E6, E8, E9 (`tasks-employee.md`). **Participant:** employee.

| | |
|---|---|
| **Starting conditions** | The moderator has created the company and connected the domain, invited the participant (can send, needs approval, can schedule, can add contacts, 100 a day), given them a confirmed address, and shared "Regulars". |
| **User actions** | Accept the invitation. Find which address they can send from. Add Tom, rename him Thomas, and delete wrong@example.com. Make the list "Market". Write a campaign to "Market" from their address. Get it ready to go out. Find how many emails they can still send today. Say whether they can see Sam's contacts. Let the company admins see their own contacts, then stop sharing them (R-14). |
| **Expected results** | Joins and sees the company dashboard. Finds *My addresses* showing *Ready to use*. All three contact changes are made, with the agreement checkbox understood. A manual list is created. The campaign is saved with subject, message, sender and list. They request approval and can explain that an admin must approve before sending. They find the remaining daily limit. They say they cannot see Sam's contacts, and why. They find *Share my contacts*, read the confirmation, share, and then *Stop sharing*. They can say who could see their contacts while they were shared. |
| **Pass/fail criteria** | Pass if the campaign reaches *waiting for approval* without help, and the participant correctly explains both approval and contact privacy, including what sharing does. Fail if they cannot find their address or limit, or they share their contacts without understanding who gains access. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario 3: Non-technical user (end to end, no help)

**Participant:** someone with no IT, DNS or email-marketing background, ideally one of the admin participants on their first contact with the product. **Script tasks:** A5 and E2 (imports), plus a free task.

| | |
|---|---|
| **Starting conditions** | A company exists, with a connected domain and a ready address (set up by the moderator). The participant has never seen the product. No explanation is given beyond the task card. |
| **User actions** | Import `customers-clean.csv`, then `customers-messy.csv` (an admin; an employee uses `market-signups.xlsx`). Then the free task: "Send a short note about next week's opening hours to the people you just added." |
| **Expected results** | Columns are suggested automatically and the agreement step is completed knowingly. Clean file: 10 added. Messy file: 3 added, 1 already there, 1 repeated, 2 skipped with plain reasons, and the participant can explain why rows were skipped. Free task: they reach a campaign aimed at those contacts and go as far as approval, scheduling or *Send now*. When sending is paused they see the paused explanation and can say in their own words that nothing was sent. No technical terms block them. |
| **Pass/fail criteria** | Pass if both files are imported with the agreement step completed knowingly and the participant explains the skipped rows. Fail if they tick the agreement box without reading it (they say so or cannot explain it), or they give up. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario 4: Domain connection

**Script task:** A2. **Participant:** admin.

| | |
|---|---|
| **Starting conditions** | A company exists with no domain. The moderator controls the test domain's DNS (moderator-assisted). The D1 simulator is enabled in staging, so *Connected* can be reached after the moderator also publishes the two records it shows (no provider, no email). |
| **User actions** | Add the domain. Open it. Read *Records to add at your domain provider*. Copy each record (or use *Send instructions to my IT person*). The moderator publishes what the participant copied. Press *Check now*. Confirm *Allow company sending*. |
| **Expected results** | The domain is added. The participant finds and copies every record without help. Setup progress moves from *Waiting* to *Done*. Problems, if any, show *What needs attention* and *How to fix it:*. The domain reaches *Connected*. The participant can say what they would do if a check failed. |
| **Pass/fail criteria** | Pass if every record is copied without help and *Connected* is reached, or, if the D1 simulator is not enabled, the copy step is completed. Fail if the participant cannot find or copy the records, or says they would stop at this step in real life. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run). Reaching *Connected* needs the D1 simulator enabled in staging. |

## Scenario 5: Sender confirmation

**Script tasks:** A3 (admin), E1 (employee). **Participant:** admin, then employee.

| | |
|---|---|
| **Starting conditions** | A connected domain. Sending suspended. Staff confirmation enabled in staging only (`COMPANY_STAFF_SENDER_CONFIRMATION=true`). The moderator can call the platform-staff route `POST /api/platform/company-addresses/:id/confirm` with a reason. |
| **User actions** | Create a shared address hello@ for the team and "make sure it really works". Give an employee access. The employee then finds it under *My addresses*. |
| **Expected results** | The address is created with the right kind (shared or personal). The participant looks for how to confirm it. Platform staff confirm it (no email is sent; the activity log shows "EmailGenZ staff confirmed … for testing, without a confirmation email."). After a reload the address shows as ready. Access is given with *Give access*. The employee sees it as *Ready to use*. Pressing *Send confirmation email* in staging produces a refusal: record it, but do not count it as a participant failure. |
| **Pass/fail criteria** | Pass if the participant creates the right kind of address, gives access to the right person, and the employee finds it as *Ready to use*. Fail if a personal address is given to the wrong person, or the participant believes the address works before it shows as ready. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario 6: Campaign scheduling

**Script task:** E7, then a follow-up after sending resumes. **Participant:** employee (scheduling permission). The *resumed* part runs only in a separately approved staging window, because it needs the platform switch changed. If that is not approved, run the first part only and record the second as *not run*.

| | |
|---|---|
| **Starting conditions** | An approved campaign to "Market". The participant can schedule. |
| **User actions** | Arrange for the campaign to go out on Saturday at 9:00. Later, after sending has resumed, open the campaign again. |
| **Expected results** | The participant finds *Send on* and *Schedule*, and enters the date and time correctly (note any time-zone confusion). The campaign shows as scheduled. Once sending has resumed, the note *This schedule is not confirmed yet…* appears with *Confirm schedule*; pressing it shows *Schedule confirmed. The campaign will go out at the scheduled time.* They can also find *Remove schedule*. |
| **Pass/fail criteria** | Pass if the schedule is saved for the intended local date and time, and (after sending resumes) confirmed with *Confirm schedule*. Fail if the time is wrong by a time zone, or the participant thinks the campaign was sent. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario 7: Paused campaign

**Script task:** E7 under the platform hold, plus *Send now*. **Participant:** employee or admin.

| | |
|---|---|
| **Starting conditions** | Platform sending suspended (the normal staging state). An approved campaign. |
| **User actions** | Schedule the campaign. Then try *Send now* on a second approved campaign. Then answer: "Will your customers get this email on Saturday?" |
| **Expected results** | Scheduling shows no error and the notice *Campaign scheduled. Sending is paused on EmailGenZ right now, so it will not go out until sending resumes and the schedule is confirmed.* The campaign page keeps a status note saying it will not go out until sending resumes and someone confirms the schedule. *Confirm schedule* is not offered. *Send now* ends with the "EmailGenZ has paused all sending" explanation. No delivery is created. The participant answers correctly ("no, not until sending resumes and the schedule is confirmed"), in their own words. |
| **Pass/fail criteria** | Pass if the participant answers "no, not until sending resumes and the schedule is confirmed" in their own words, and is not alarmed by an error. Fail if they believe the email was sent, or they think something is broken and give up. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

---

## 3. Summary (fill in after the sessions)

| Scenario | Participants | Pass | Pass with assist | Fail | Average ease |
|---|---|---|---|---|---|
| 1 Company administrator | | | | | |
| 2 Employee / staff user | | | | | |
| 3 Non-technical user | | | | | |
| 4 Domain connection | | | | | |
| 5 Sender confirmation | | | | | |
| 6 Campaign scheduling | | | | | |
| 7 Paused campaign | | | | | |

Sessions held: **0**. SUS: not measured. Targets (from the kit): at least 80% of tasks unaided, average ease of 5 or more, SUS of 68 or more.

**Usability validation: PENDING.** It cannot be marked complete from automated tests, developer walkthroughs or this plan.
