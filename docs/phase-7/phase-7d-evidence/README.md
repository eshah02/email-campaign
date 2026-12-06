# Phase 7D — Evidence (sanitized)

No real-delivery evidence exists yet: tests R1–R9 have not been run (see [the final report](../phase-7d-final-verification-report.md)).

When the isolated test runs, save the sanitized files here. Replace mailbox addresses with `<E4-gmail>` and similar. Never include API keys, secrets, cookies or tokens.

| File | Test | Content |
|---|---|---|
| `r1-submission.md` | R1 | Provider message ID, submission count (must be 1), timestamps |
| `r2-received.png` | R2 | Screenshot of the received message, with the address blurred |
| `r3-webhook.md` | R3 | The single DELIVERED event row; the forged-request status (403); the replay's `svix-id` compared with the original; event row count after the replay |
| `r4-headers.txt`, `r4-checker.json` | R4 | Sanitized `Authentication-Results` and `DKIM-Signature` headers, a search showing no `X-CampaignOS-Recipient-ID`, and the checker output |
| `r5-dns.md` | R5 | DKIM key size, DMARC policy, advisories |
| `r6-recheck-timeline.md` | R6 | `lastCheckedAt` and status samples, plus the time the TXT first resolved |
| `r7-bounce.md` | R7 | Stored `bounceType` and `bounceSubType`, recipient state, suppression reason |
| `r8-analytics.png` | R8 | Campaign analytics after R1, R3 and R7 |
| `r9-unsubscribe.md` | R9 | Suppression row (reason `unsubscribed`), count 1 |
| `holds-restored.md` | All | Staging variable and database query showing both holds back on, plus a production P5 re-check |
