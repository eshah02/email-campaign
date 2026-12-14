# Script: Employee (about 50 minutes)

Same introduction as the admin script. After each task ask the 1-to-7 ease question.

Before the session the moderator: creates the company, connects the domain, invites the participant (permissions: can send, needs approval, can schedule, can add contacts, 100 per day), gives them a confirmed address, and shares one list called "Regulars".

| # | Task (read aloud) | Success means | Watch for |
|---|---|---|---|
| E0 | "Your manager sent you an invitation by email. Join the company." | Joined; sees the company dashboard | Invitation code vs link |
| E1 | "Which email address can you send from?" | Finds "My addresses" and the usable address | — |
| E2 | "You collected sign-ups at a market stall. Add the people in this file to your contacts." (give `market-signups.xlsx`) | Imported with agreement and a description of how people agreed | Excel accepted? agreement wording |
| E3 | "Add your customer Tom (tom@example.com) who signed up in the shop today. Then change his name to Thomas. Then remove the contact you added by mistake: wrong@example.com." | All three done | Agreement checkbox; finding edit/delete |
| E4 | "Make a list of only the people from the market stall, called 'Market'." | Manual list with those contacts (or import into the list) | List kinds |
| E5 | "Write an email to the 'Market' list telling them about this Saturday's offer, sent from your address." | Campaign with subject, message, sender and list saved | Editor fields; personal fields like {{first_name}} |
| E6 | "Get the campaign ready to go out." | Asks for approval; understands it must be approved | Why it can't be sent directly |
| E7 | "Once it is approved (moderator approves), arrange for it to go out on Saturday at 9:00." | Uses schedule; sees "Campaign scheduled. Sending is paused…" and can say in their own words that it will not go out yet | Time zone, the paused-scheduling message |
| E8 | "How many more emails can you send today, and is anything waiting for you?" | Finds the dashboard limits and campaigns needing attention | — |
| E9 | "Can you see your colleague Sam's contacts?" | Says no, and why | Privacy understood |
| E10 | "Let your managers see your contacts. Then change your mind and make them private again." | Uses *Share my contacts*, reads the confirmation, then *Stop sharing* | Understands who can see the contacts while they are shared (R-14) |
| E6a | *(moderator asks for a change instead of approving: "Please add the shop's opening hours")* "Your manager has replied about your campaign. Find out what they want and get it ready again." | Finds the comment, edits, asks for approval again | Is the request visible from the dashboard? |
| R3 | *(error recovery)* "Send this campaign to the 'Market' list right now." (sending is paused in staging) | Reads the paused / hold message and can say the email has not gone out and what will happen | Does the message blame the user? Do they retry repeatedly? |
| R4 | *(error recovery)* "Add tom@example.com again." (already a contact) | Understands he is already there; no duplicate | Clarity of the duplicate message |

**End:** SUS and the two closing questions.
