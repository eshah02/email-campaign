# Script: Company admin (about 60 minutes)

Read each task aloud exactly as written. Do not name buttons or screens beyond what the task says. After each task ask: **"How easy was that, from 1 (very hard) to 7 (very easy)?"**

**Introduction (3 min):** "We are testing the website, not you. There are no wrong answers. Please think aloud: tell me what you are looking for and what you expect. I can't help during the tasks, but you can stop at any time."

| # | Task (read aloud) | Success means | Watch for |
|---|---|---|---|
| A1 | "You run a small business called Bright Bakery. Set up Bright Bakery as a company in EmailGenZ." | Company created; participant can say why some areas are locked | Do they understand "early access" / "plan"? |
| A2 | "Your bakery's website is brightbakery-test.click. Connect it so your company can send emails from it." | Reaches the DNS records; copies them or the instructions; uses "Check"; sees *Connected*. **Moderator-assisted:** the moderator publishes the records the participant copied. | Fear of the DNS step, unclear wording, what "records" means |
| A3 | "Create an email address hello@brightbakery-test.click that the whole team can use, and make sure it really works." | Address created; participant looks for how to confirm it. **In staging no confirmation email is sent:** the moderator says the mailbox owner has confirmed it, and platform staff confirm it (`POST /api/platform/company-addresses/:id/confirm`). The participant reloads and sees *Ready*. | Shared vs personal choice; whether *Needs confirmation* and *Ready* are understood. (If they press *Send confirmation* they see a refusal: note it, but do not count it as a failure.) |
| A4 | "Invite your employee Sam (sam@<test mailbox>) so Sam can write campaigns but you check them before they go out, and Sam can send at most 100 emails a day." | Invitation with "needs approval" and a daily limit of 100 | Permission wording, where to set limits |
| A5 | "You have a customer list in a file. Add these people to your contacts." (give `customers-clean.csv`) Then: "Here is another file from your old shop system. Add these too." (give `customers-messy.csv`) | Both imported with agreement confirmed; can explain why some rows were skipped | Column matching, the agreement step, understanding skipped rows |
| A6 | "A customer, Maria, phoned and asked never to be emailed again. Make sure nobody in your company emails her." Then: "Can you see Sam's contacts?" | Maria on the do-not-email list; says Sam's contacts are private because Sam has not shared them (R-14) | Do-not-email vs delete; read-only oversight understood |
| A7 | "Make a recipient list called 'Regulars' with three people you choose, and let your team use it." | Manual list created, people added, shared | "Only the people I choose" vs "All my contacts"; sharing meaning |
| A8 | "Sam has asked you to check a campaign. Look at it and either approve it or ask for a change." (moderator prepares the request) | Approves, or asks for changes with a comment | Finding the waiting list |
| A9 | "How many emails did your company send this month, and what has Sam done recently?" | Finds reports and activity | Reports locked-plan message if applicable |
| A10 | "Sam has been doing well. Let Sam send campaigns without waiting for you to check them, but keep the 100-a-day limit." | Turns off "needs approval" for Sam only; limit unchanged | Finding per-person permissions vs company rules |
| A11 | "Someone approved a campaign last week. Find out who, and when." | Finds the activity / audit log entry | Wording of activity entries |
| R1 | *(error recovery; moderator prepares a domain whose records are not published yet)* "Check whether your website is ready for sending, and if it isn't, find out what you need to do." | Reads the status and the plain explanation; can say which record is missing and that checking again later is safe | Does the message say what to do next? Panic at red states? |
| R2 | *(error recovery)* "Add this file of people too." (give a file with a wrong column heading and two bad addresses) | Picks the email column; understands the skipped rows and why | Column choice; skipped-row reasons |

**End (5 min):** System Usability Scale (observation sheet), then: "What was the most confusing moment? What would you tell a friend about this?"
