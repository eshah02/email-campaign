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

## Phase C personas (roles, independent sending, CSV export)

Added for the Phase C finalization (D-C2 = NO, D-C3 = YES, D-C5 = YES). Same recording rules as §2. The sending hold stays on, so every "send" ends with the plain "sending is paused" message and that counts as success for the task. Test data: the `usability-testing/test-data/` files and controlled addresses only.

## Scenario P1: Owner

**Participant:** company owner (new account).

| | |
|---|---|
| **Starting conditions** | Owner of "Bright Bakery" with early access; Admin Ada, Campaign Manager Sam (has contacts, not sharing), Editor Eli, Analyst Ann already joined. Sending suspended. |
| **User actions** | Make Ann an Editor and back; try to look at Sam's contacts; find how many contacts the company has in total; download the campaign report and open it; find who downloaded reports in the activity feed. |
| **Expected results** | Role change done from People without help. Finds that Sam's contacts cannot be seen and can say why (Sam has not shared; not even the owner sees them). Finds the total on the dashboard. The CSV opens in a spreadsheet with no customer email addresses. Finds the download in the activity feed. |
| **Pass/fail criteria** | Pass if all tasks are finished without help and the participant does not believe they can see Sam's contacts. Fail if they think the owner sees everyone's contacts, or cannot find the download. |
| **Observations to collect** | Time to find the role picker; what the participant says the Owner can see of members' contacts; whether they open the CSV and comment on its columns. |
| **Critical issues to watch** | Believing the Owner sees everyone's contacts; downloading the wrong report; any customer email shown in a report. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P2: Administrator

**Participant:** admin.

| | |
|---|---|
| **Starting conditions** | Admin Ada in Bright Bakery. Sam is a Campaign Manager with default settings. |
| **User actions** | Require approval for Sam; approve Sam's next campaign; switch Sam back to sending alone; download the per-person report. |
| **Expected results** | Finds the setting on People; understands that Sam then sees "Ask for approval" instead of "Get ready to send"; approves; restores; downloads the file. |
| **Pass/fail criteria** | Pass without help. Fail if the participant believes Sam always needs an admin, or approves the wrong campaign. |
| **Observations to collect** | Whether the participant predicts the button change for Sam ("Get ready" vs "Ask for approval"); confidence when restoring independent sending. |
| **Critical issues to watch** | Approving the wrong campaign; thinking approval also unlocks platform sending; not finding the per-person setting. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P3: Campaign Manager

**Participant:** campaign manager (non-technical).

| | |
|---|---|
| **Starting conditions** | Sam in a company with only an Owner and Sam. Sam has a confirmed sender address and default settings. Sending suspended. |
| **User actions** | Import `customers-messy.csv`; make a list; write a campaign; preview; get it ready; schedule it for tomorrow; then send it now; download the report for one past campaign. |
| **Expected results** | Completes every step alone, with no admin. Understands "Get ready to send" needs nobody's approval. Sees the plain "sending is paused" message on Send and can say that nothing was sent. The CSV shows only Sam's own campaigns. |
| **Pass/fail criteria** | Pass if all steps are done unaided and the participant correctly says nothing was sent. Fail if they look for an admin to approve, or think the email went out. |
| **Observations to collect** | Hesitation before "Get ready to send"; how they read the "sending is paused" message; whether they look for an admin. |
| **Critical issues to watch** | Believing the email was sent; believing an admin must approve; import counts misunderstood. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P4: Editor

**Participant:** editor.

| | |
|---|---|
| **Starting conditions** | Eli (Editor). Sam has assigned Eli to a draft campaign. |
| **User actions** | Improve the subject and message of Sam's draft; try to choose who receives it; find Reports. |
| **Expected results** | Edits and saves content. Understands from the screen that recipients and the sender are chosen by a campaign manager or admin. Finds reports for own work and sees no download buttons. |
| **Pass/fail criteria** | Pass if content is saved and the participant can explain why recipients are not available. Fail if they think the app is broken. |
| **Observations to collect** | How they interpret the missing recipient fields; whether they find where content is saved. |
| **Critical issues to watch** | Thinking the app is broken; trying to send; losing edits. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P5: Analyst

**Participant:** analyst.

| | |
|---|---|
| **Starting conditions** | Ann (Analyst). The company has two sent test campaigns (staging data). |
| **User actions** | Find which campaign had the most bounces in the last 30 days; download the campaign report; try to create a campaign. |
| **Expected results** | Finds the answer in Reports; downloads and opens the CSV; understands from the screen that analysts only read. |
| **Pass/fail criteria** | Pass without help. Fail if the participant cannot find the numbers or believes they changed something. |
| **Observations to collect** | Path to the bounce figure; whether they understand they cannot change anything. |
| **Critical issues to watch** | Not finding the download; believing they changed data; a report showing contact data. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P6: Employee without a Company Plan

**Participant:** user of a company with no plan or early access.

| | |
|---|---|
| **Starting conditions** | Signed in; member of a company whose early access has expired. |
| **User actions** | Open the Company tab; try Reports and Contacts; find out what to do next. |
| **Expected results** | Sees the plain locked message and who can unlock it; no technical error; no data from the company is shown. |
| **Pass/fail criteria** | Pass if the participant can say why it is locked and whom to ask. Fail if they see an error page or think their data is lost. |
| **Observations to collect** | Words used to describe the locked state; who they think to ask. |
| **Critical issues to watch** | An error page; believing data is lost; any company data visible without a plan. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P7: Owner removes a member and handles locked contacts (D-C6)

**Participant:** company owner.

| | |
|---|---|
| **Starting conditions** | Owner of "Bright Bakery". Campaign Manager Sam has 40 contacts and does not share them. Sam also has a Draft campaign. Sam's address book overlaps with Ada's (Admin) by 5 addresses. Sending suspended. |
| **User actions** | Remove Sam from People and give Sam's work to Ada. Before confirming, say what will happen to Sam's contacts. Then find the locked contacts, release them to Ada, and resolve the addresses Ada already had. |
| **Expected results** | The remove dialog shows counts only (contacts, lists, campaigns) and says the contacts will be locked because Sam was not sharing. Only Owner, Admin and Campaign Manager can be chosen to receive the work. The Locked contacts panel shows counts only. The release asks for confirmation. Afterwards the panel offers "resolve" for the 5 duplicates; the participant understands that Ada's own copy is kept, and that unsubscribes and the do-not-email list carry over. |
| **Pass/fail criteria** | Pass if all steps are done without help and the participant can explain that nobody saw Sam's addresses before the release. Fail if they believe the contacts were deleted, or that the Owner can see them before release. |
| **Observations to collect** | Wording the participant uses for "locked"; whether the counts are understood; hesitation at the confirmation checkboxes. |
| **Critical issues to watch** | Believing data was deleted; picking an Editor or Analyst as receiver (should not be possible); any address of Sam's shown before release. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

## Scenario P8: Do-not-email list scope (D-C7)

**Participants:** the Owner, then Campaign Manager Sam.

| | |
|---|---|
| **Starting conditions** | An address in Sam's private list unsubscribed from Sam's campaign. Sam does not share contacts. |
| **User actions** | Owner: open Contacts → Do-not-email; find how many addresses are blocked and why; look for Sam's unsubscribed address. Sam: find the same address and say whether it can still be emailed. |
| **Expected results** | The Owner sees the total and the counts by reason, and a note that addresses are shown only for their own contacts and shared ones. The Owner does not find Sam's address. Sam sees it, marked as not emailable. |
| **Pass/fail criteria** | Pass if the Owner can say why the address is not listed and that it is still blocked for the whole company. Fail if the Owner believes the unsubscribe was lost or is not enforced. |
| **Observations to collect** | Whether the scope note is read; trust in the counts. |
| **Critical issues to watch** | Believing a hidden address can be emailed; any of Sam's addresses visible to the Owner. |
| **Actual results** | |
| **Errors or confusion** | |
| **Pass/fail** | PENDING (not run) |

| Phase C persona | Participants | Pass | Pass with assist | Fail | Notes |
|---|---|---|---|---|---|
| P1 Owner | | | | | |
| P2 Administrator | | | | | |
| P3 Campaign Manager | | | | | |
| P4 Editor | | | | | |
| P5 Analyst | | | | | |
| P6 No plan | | | | | |
| P7 Owner removes a member (D-C6) | | | | | |
| P8 Do-not-email scope (D-C7) | | | | | |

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
