# Phase 7D — Final Production Verification Report

- **Date:** 2026-12-06
- **Final classification: BLOCKED — OWNER APPROVAL.** No approval A1–A5 has been granted. External requirements E1–E4 are also not yet provided (section 4). No real email has been sent, and no real-delivery or authentication evidence exists.

## 1. Git commits
- **Start:** `main` at `6e37a9a` (Merge PR #9). Its application code is identical to the production deployment `45661a7`; the only addition is the plan document.
- **End:** documentation only, on local branch `phase-7d/verification-execution`. It adds this report, [phase-7d-verification-runbook.md](phase-7d-verification-runbook.md) and [phase-7d-evidence/README.md](phase-7d-evidence/README.md). No application code, migration or configuration changed.

## 2. Environment and deployment
| Item | State (read-only checks, 2026-12-06) |
|---|---|
| Production backend | Railway `79ac1450…` SUCCESS at `6e37a9a` (code identical to `45661a7`); health 200 directly and through Vercel |
| Production database | 21 migrations, 87 tables; global suspension `true`; 0 active jobs |
| Staging environment | Exists. `email-campaign` service with **no deployments**, its own Postgres service, and staged configuration that is isolated from production (own database reference, staging URLs, all sending flags `false`, hold `true`, all secrets different from production). Details in runbook §1.1. |
| Isolated environment for the test | **Not created**: needs A1 |

## 3. Approval register (A1–A5)
| # | Action | Why | Resources affected | Security implications | Cost | Status | Owner authorisation still required? |
|---|---|---|---|---|---|---|---|
| A1 | Configure and deploy the staging `email-campaign` service and its Postgres (runbook §1.2), including a public Railway domain | Isolated backend for the test | Railway `staging` environment only | New public endpoint (staging). Staging must never reference production; verified for the staged configuration. | Railway usage for 2 small services during the test | **Prepared, not executed** | **Yes** |
| A2 | Use of the E1 Resend account and key, the E2 domain with DNS records (published by the owner), and the E4 mailboxes | Real provider, domain and recipients | External Resend account, DNS for one subdomain, test mailboxes | A full-access test key entered by the owner in staging, then revoked afterwards | Resend free plan | **Not available** (E1–E4 missing) | **Yes** |
| A3 | Send real test emails, maximum 10 (plan §4 budget) | R1, R7 and S5 need real mail | Test mailboxes and Resend test addresses | Authorised recipients only | Within the free quota | **Not granted** | **Yes** |
| A4 | Release the **staging** holds (`CAMPAIGN_SENDING_SUSPENDED` and the staging global suspension) for the test window only | Sending is blocked otherwise | Staging only. **Production holds are never touched.** | Staging can send during the window | — | **Not granted** | **Yes** |
| A5 (optional) | Click Check on one production domain to fill in DNS evidence and advisories (P2) | Shows K-S9 advisories in production | One production domain row (`dnsEvidence`) | DNS read only; no email | — | **Not granted** | **Yes** |

## 4. External requirements (E1–E5)
| # | Requirement | Status |
|---|---|---|
| E1 | Separate Resend account or team plus full-access key | **Missing** |
| E2 | Test subdomain | **Missing** (owner to choose) |
| E3 | DNS access for E2 | **Missing**. Records are prepared in runbook §2. |
| E4 | Authorised Gmail (and optionally Outlook) mailbox | **Missing** |
| E5 | Public HTTPS endpoint | Available once A1 is done (Railway domain). The staged `SENDING_PUBLIC_BASE_URL` points at a failing Vercel preview and must be changed (runbook §1.2). |

## 5. Setup results (S1–S6)
| Step | Result |
|---|---|
| S1 environment | **BLOCKED** (A1). Configuration prepared and staging isolation verified. |
| S2 workspace | **BLOCKED** (needs S1) |
| S3 domain | **BLOCKED** (S1, E1–E3) |
| S4 platform approval | **BLOCKED** (S1) |
| S5 sender confirmation | **BLOCKED** (A3, A4, E4) |
| S6 campaigns | **BLOCKED** (S2–S5) |

## 6. Test results (R1–R9)
None of the tests ran, so none of them is PASS or FAIL. Every one is **BLOCKED**; the table lists what each is waiting for.

| Test | Precondition | Status |
|---|---|---|
| R1 one-recipient dispatch | S1–S6, A3, A4 | **BLOCKED** |
| R2 mailbox receipt, unsubscribe headers | R1, E4 | **BLOCKED** |
| R3 signed webhook, forged rejection, replay | R1 | **BLOCKED**. The expected replay behaviour is now documented (section 9, K-V2). |
| R4 checker and header absence | R2 | **BLOCKED**. The checker itself passes its automated tests. |
| R5 SPF/DKIM/DMARC and advisories | S3 | **BLOCKED** |
| R6 automatic pending re-check | S3, E3 | **BLOCKED** |
| R7 hard bounce and complaint | S6, A3, A4 | **BLOCKED** |
| R8 analytics, no double counting | R1, R3, R7 | **BLOCKED** |
| R9 one-click unsubscribe | R2 | **BLOCKED** |

## 7. Production results (P1–P5)
The session ran as `emailgenz_backup` with `default_transaction_read_only=on` and `transaction_read_only=on` (asserted by the script). It used SELECT statements only and printed counts only.

| Check | Result | Matches "expected now"? |
|---|---|---|
| P1 pending re-check | 1 PENDING domain, 11.0 days old, outside the 48-hour window. 0 eligible; 0 domains checked since the deploy. | Yes. Not observable until a new domain is added. |
| P2 DNS evidence and advisories | 0 domains with advisories; 0 with `dkimKeyBits` | Yes. Written on the next DNS check (A5 or the owner's Check). |
| P3 received-message checks | 0 stored; 0 audit events | Yes |
| P4 events and analytics | 0 delivery events since the deploy; 0 soft-bounce events; 0 `SOFT_BOUNCE` facts; 0 soft-bounce recipients with a `REJECTED` fact | Yes |
| P5 holds | Global suspension `true`; `CAMPAIGN_SENDING_SUSPENDED="true"`; `PLATFORM_ADMIN_USER_IDS` not set; 0 active jobs | Yes |

## 8. Evidence locations
- `docs/phase-7/phase-7d-evidence/`: layout defined; **no evidence files yet**.
- The P1–P5 output is summarised in section 7. The script stays in the operator's scratchpad because it uses the operator tunnel and the secret store.

## 9. Risk findings
- **K-V1, Resend soft-bounce value: largely resolved by documentation evidence.**
  - Resend's official OpenAPI spec defines `WebhookEventBounce.type` as `Undetermined | Transient | Permanent`. The spec is `resend/resend-openapi`, file `resend.yaml`, last changed in commit `52ced564cb6d` on 2026-11-27, and its README calls it "the source of truth".
  - The same schema lists the sub-types `Undetermined, General, NoEmail, MailboxFull, MessageTooLarge, ContentRejected, AttachmentRejected`.
  - "Temporary" appears only as an example on one docs page. The SDK types `bounce.type` as a plain string.
  - The deployed code (only `Transient` is soft; `Permanent`, `Undetermined` and anything else is hard) matches the spec. **No code change is recommended.**
  - What remains is confirming it from real traffic. No Resend test address produces a soft bounce. Optionally, ask Resend support to confirm that `email.bounced` can carry `Transient`, or whether transient failures only arrive as `email.delivery_delayed`.
- **K-V2, webhook replay IDs: largely resolved.**
  - Svix, which Resend uses for webhooks, documents that `svix-id` "will be the same when the same webhook is being resent (e.g. due to a previous failure)".
  - EmailGenZ deduplicates on the relay ID plus `svix-id`, so automatic retries and resends are recorded once.
  - Svix does not state this explicitly for "Replay Missing" (messages never attempted), but those have no earlier delivery, so no duplicate can arise.
  - Even if an ID changed, analytics facts are unique per recipient and type, and recipient outcomes are sticky; only an extra delivery-event row would be stored.
  - R3 confirms this in practice.
- **Repeated soft bounces (outstanding, not implemented).** Today every soft bounce fails only that message, and the address is never suppressed however often it soft-bounces. Proposed follow-up, which needs its own approval, tests and deploy:
  - When a verified soft bounce is recorded (Resend Transient, SendGrid 4.x, signed `soft_bounce`), count soft bounces for the same workspace and address in the last 30 days.
  - At 3 or more, add a suppression with reason `soft_bounce_repeated` (source `signed-provider-event`). Use the same transaction and advisory-lock pattern as the existing hard-bounce suppression, and add an audit event.
  - It needs no schema change: `Suppression.reason` is free text.
- **Vercel previews:** all branch previews fail within seconds at "Failed to load next.config.ts". The most likely cause is that `API_PROXY_ORIGIN` is not set for the Preview environment (Phase 7D report §8.3). The staging configuration also points at a Vercel branch preview (`email-campaign-git-staging…`), which would fail for the same reason, so the test plan uses the staging Railway domain directly. No Vercel setting was changed.

## 10. Security and production isolation
- No production write was made. Production checks used the read-only role in read-only mode, SELECT statements only.
- Railway inspections were read-only (environment config, variables, deployment list). Secret values were compared by hash in memory and never printed or stored. The temporary configuration dump was deleted.
- No production Resend key, database, webhook or URL is used in the prepared staging plan. The staged staging configuration was verified not to reference production.
- No emails were sent, and no DNS, credentials, configuration or code changed.

## 11. Sending holds
Both production holds were verified **on** at the start and end of this work: `CAMPAIGN_SENDING_SUSPENDED="true"` and global suspension `true`. Staging holds were never released; staging has never been deployed.

## 12. Remaining blockers
1. Owner approvals A1–A4 (A5 optional).
2. External requirements E1–E4.
3. Staging `SENDING_PUBLIC_BASE_URL` must be changed to the staging Railway domain as part of A1.
4. Staging tracks `main`. Decide whether auto-deploy stays on during the test.

## 13. Follow-up fixes
| Item | Type | Needs |
|---|---|---|
| Repeated soft-bounce suppression | Code change (proposal in §9) | Separate approval, tests, review and deploy |
| Vercel Preview `API_PROXY_ORIGIN` | Configuration (owner) | Owner decision; preferably a non-production API |
| K-S10 `CANCELLED`/`CANCELED` | Migration | Separate approval; not a Phase 7D blocker |
| K-V1 | None recommended | Optional Resend support confirmation |

## 14. Recommendation
Grant A1 and provide E1–E4. Then run the runbook through S4 with the holds on, and grant A3 and A4 for one short test window. Phase 7D can be classified **PRODUCTION READY** only after R1–R9 pass with the evidence listed in `phase-7d-evidence/README.md` and both holds are confirmed restored.

**Current classification: BLOCKED — OWNER APPROVAL.**
