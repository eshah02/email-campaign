# Phase 7C — Implementation Plan: Security, Sending Reliability and Domain Policy

- **Date:** 2026-12-05
- **Branch:** `phase-7c/security-sending-fixes`, based on `main` at `43f0e47`.
- **Inputs:** the four Phase 7A audit documents in this folder, and the owner decisions below.
- **Scope:** local and isolated environments only. No deploys, production database changes, environment changes, Resend changes, DNS changes or real email.

## Owner decisions applied

1. Only platform administrators (`PLATFORM_ADMIN_USER_IDS`) can lift complaint-based or unhealthy-list suspensions.
2. A new workspace needs platform administrator approval before it can send through the shared Resend account.
3. Per-sender permissions are enforced, not just logged.
4. All fixes are for local development and isolated testing only.

## Database change (one migration)

`backend/prisma/migrations/20261205120000_phase7c_sending_controls/migration.sql`. It is additive only: no drops and no renames.

| Table | Change | Purpose |
|---|---|---|
| `WorkspaceSendingSetting` | Add `suspendedAt`, `suspendedBy`, `platformApprovedAt`, `platformApprovedBy` (all nullable) | Suspension audit (K-S2); platform approval (K-S3) |
| `SendingDomain` | Add `reservationExpiresAt` (nullable) | Expiry of unverified reservations (K-D2) |
| `SendingDomain` (data) | Set `reservationExpiresAt = now() + 7 days` for existing unverified rows | Existing reservations get a grace period from the day the migration runs, instead of expiring at once |
| New `PlatformWebhookSecret` | `id` (for example `resend-managed`), `webhookId`, `encryptedSecrets`, `updatedAt` | One dedicated record for the shared webhook secret (K-S4) |

The isolated runner's expected counts change from 19 migrations and 85 tables to **20 and 86**.

## Fix by fix

### A. Mid-send suspension race (K-S1)

| File | Change |
|---|---|
| `src/sending/dispatch-gate.ts` (new) | `DispatchGateStopped` error and `isGateStop()` helper |
| `src/sending/relay-adapter.ts` | Add `NOT_SUBMITTED` to `RelayResult.state`. `deliver()` maps a gate stop that happens before submission to `NOT_SUBMITTED` / `DISPATCH_GATE_STOPPED`, instead of a false `HOST_UNREACHABLE` deferral |
| `src/sending/resend-campaign.ts` | `submit()` maps a gate stop to `NOT_SUBMITTED` instead of permanent `FAILED` |
| `src/google/gmail-adapter.ts` | Same, in the catch of `deliver()` only. OAuth and onboarding are untouched |
| `src/sending/sending.service.ts` | `gate()` throws `DispatchGateStopped`. `process()` sends `NOT_SUBMITTED` to a new `release()` that puts the recipient back to `QUEUED` (or `CANCELLED` if the job was cancelled). It marks the attempt `ABANDONED_BEFORE_SUBMISSION` and writes no delivery event, provider-backoff event or rate penalty. This matches how `recover()` already handles an expired lease |
| `src/sending/sender-confirmation.ts` and its callers | A confirmation that gets `NOT_SUBMITTED` reports "not sent" |

**Tests (new isolated suite `sending-controls-postgres`):**
- Resend, Gmail and SMTP each have a hold switched on inside the gate (environment hold and database kill switch):
  - no provider call is made;
  - the recipient is back in `QUEUED`, with no duplicate;
  - job counts stay accurate;
  - after the hold is lifted, exactly one submission happens.
- Unit tests for each adapter's mapping.

### B. Suspension protection (K-S2)

| File | Change |
|---|---|
| `src/sending/sending-policy.ts` (new) | `PLATFORM_SUSPENSION_REASONS = ['COMPLAINT_THRESHOLD','UNHEALTHY_LIST']`, `isPlatformAdmin()` |
| `src/sending/sending-setup.service.ts` | `updateSettings` refuses with 403 when a tenant tries to clear a suspension with a platform-only reason. Tenant-imposed suspensions can still be lifted by the tenant. Records `suspendedAt` and `suspendedBy` |
| `src/sending/resend-events.ts`, `sending.service.ts` (`safeguards`) | The automatic suspension records `suspendedAt`, `suspendedBy='PLATFORM'` and an audit event |
| `src/sending/platform-admin.service.ts` (new), `sending.controller.ts` | Platform admin routes: `GET /platform/sending/workspaces/:w`, `POST …/:w/reactivate` (requires a reason and an acknowledgement), and audit events `sending.platform.suspension_lifted` and `sending.platform.suspended` |
| Frontend `sending-dashboard.tsx` | For a platform-only suspension, explain that EmailGenZ support must review it, and hide the tenant control for clearing it |

**Tests:**
- A tenant owner cannot lift a `COMPLAINT_THRESHOLD` suspension (403).
- A non-admin cannot use the platform routes.
- A platform admin can lift it, and the audit row is written.
- A tenant can still lift its own suspension.

### C. Workspace sending approval (K-S3)

| File | Change |
|---|---|
| `sending.service.ts` `problems()` | A `RESEND` job needs `platformApprovedAt`; otherwise `PLATFORM_APPROVAL_REQUIRED`. This runs at arming, preparation, claim and in the per-message gate, so it applies immediately before sending |
| `sending-setup.service.ts` `requestConfirmation` / `sender-confirmation.ts` | The Resend sender confirmation also needs approval, because it goes through the shared account |
| `platform-admin.service.ts`, `sending.controller.ts` | `POST /platform/sending/workspaces/:w/approval` (approve or revoke, with a reason). Audited. Revoking pauses active jobs |
| `dispatch-readiness.ts`, frontend | New blocker text: "Awaiting EmailGenZ approval to send through the shared sending service." |

**Tests:**
- An unapproved workspace cannot arm a Resend job.
- Revoking approval while a job is running stops it at the gate (no submission).
- A tenant cannot approve itself.

### D. Domain reservation policy (K-D1, K-D2)

| File | Change |
|---|---|
| `src/sending/domain-reservation.ts` (new) | `reservationDays()` (env `DOMAIN_RESERVATION_DAYS`, 1–30, default 7). `releaseExpiredReservation(tx, domain, claimant)` deletes another workspace's expired, unverified reservation only when it has no sender addresses, relay references, provider binding or jobs. Otherwise it refuses with "contact support". It writes audit events in both workspaces |
| `sending-setup.service.ts` `createDomain`, `domain-onboarding.service.ts` `start` | Validate the name first with the tldts-based `validateSendingDomain` (public suffix including private PSL entries such as `github.io` themselves, free-mail, invalid). Release an expired reservation inside the create transaction. Set `reservationExpiresAt` on create, and clear it when the domain becomes VERIFIED |
| `security.ts` | ~~Reject domains under private PSL suffixes~~ **Changed during implementation:** names *under* a private suffix (for example `shop.myshopify.com`, `user.github.io`) stay allowed, as the Phase 7B UX plan specifies, because the ownership TXT record must still be published. Only the private suffix itself (for example `github.io`, `vercel.app`) is rejected |

**Tests:**
- Unit: PSL, free-mail and invalid inputs.
- Isolated:
  - an expired reservation can be claimed by another tenant;
  - an unexpired or verified one cannot;
  - a reservation with dependents cannot;
  - the original owner keeps it until someone else claims it;
  - tenant isolation is preserved.

### E. DNS authentication (K-D4)

| File | Change |
|---|---|
| `src/sending/spf-evaluator.ts` (new) | Recursive SPF evaluation: `include` and `redirect` are followed, and `a`, `mx`, `ptr` and `exists` are counted. Limits: 10 DNS lookups (RFC 7208 §4.6.4), 2 void lookups, recursion depth, loop detection, and multiple records → `PERMERROR`. Reports whether an expected sender (for example Resend's return path) is authorised |
| `src/sending/domain-dns.ts` | Use the evaluator. DMARC is validated more strictly (`p`, `sp`, `pct`, `adkim`, `aspf`, `rua` syntax). Alignment is assessed as potential only: DKIM `d=` against the From domain, and the return-path domain against From under the domain's `adkim`/`aspf` mode. `messageAlignment` stays `NOT_EVALUATED`: published records are never reported as authentication passing |
| `domain-authentication.ts`, frontend evidence | Show "records published" separately from "authentication proven (requires a real message)" |

**Tests:**
- Unit tests with a fake resolver:
  - nested includes;
  - more than 10 lookups;
  - include loops;
  - void lookups;
  - multiple records;
  - `redirect`;
  - temporary errors;
  - DMARC parsing and alignment modes;
  - never a "pass" without message evidence.

### F. Domain status sync (K-D3)

| File | Change |
|---|---|
| `sending-setup.service.ts` `verifyDomain` | `FAILED` (with an actionable reason in `dnsEvidence.failure`) when the ownership TXT is present but carries the wrong value, or when DNS returns definite invalid records. Missing records and propagation stay `PENDING`. An inconclusive lookup does not change the status |
| `sending-setup.service.ts` `domainAction` | Re-enabling sets `PENDING` and recalculates at once (DNS check). It never leaves the domain `SUSPENDED`, and never goes straight to `VERIFIED` without a check |
| Frontend `sending-dashboard.tsx`, `domain-onboarding.tsx` | `FAILED` label and reason |

**Tests:**
- Isolated:
  - wrong token → `FAILED` with a reason;
  - missing → `PENDING`;
  - inconclusive → unchanged;
  - re-enable → recalculated `VERIFIED` or `PENDING`.

### G. Webhook security (K-S4, K-S5)

| File | Change |
|---|---|
| `src/sending/managed-webhook-secret.ts` (new) | Secrets come from (1) `RESEND_MANAGED_WEBHOOK_SECRETS` (comma-separated, newest first, for rotation) or (2) the `PlatformWebhookSecret` row, encrypted with the credential key ring. Format is validated (`whsec_` plus base64). **There is no "oldest row" lookup any more.** Migration fallback: if neither is configured, bindings are used only when **every** active binding has the same webhook ID and secret, so the result does not depend on row order. Otherwise the webhook is refused with 503 |
| `domain-onboarding.service.ts`, `managed-webhook-recovery.ts` | Write or refresh the platform row whenever the shared webhook is created or recovered |
| `managed-events.ts` | Verify the signature before any per-event database work |
| `src/sending/webhook-rate-limit.ts` (new), `sending.controller.ts` | In-memory per-IP and global limit on `webhooks/email-provider/*` (env `WEBHOOK_RATE_LIMIT_PER_MINUTE`, default 1200 per IP). Returns 429, which providers retry. No database writes |
| `scripts/managed-webhook-secret-backfill.cjs` (new) | Operator script: read-only dry run by default. It copies the consensus secret into the platform row. It is **not** run against production in 7C |

**Tests:**
- The signature is still enforced.
- Deleting or re-creating the oldest binding does not change verification.
- Disagreeing bindings with no configuration → 503.
- Rotation accepts the previous secret.
- The rate limit returns 429.
- Malformed secret configuration is rejected.

### H. Per-sender authorization (K-S6)

| File | Change |
|---|---|
| `sender-authorization.ts` | `senderGrantsEnforced()` returns true unless `SENDER_GRANTS_ENFORCED=false` **and** `NODE_ENV` is not `production`. Production always enforces |
| `sending-setup.service.ts` (`saveIdentity` path for campaign choice), `campaign.service.ts` scheduling | Enforcement already applies in `problems()` at arming, claim and gate. Also refuse to arm when the actor has no grant for the sender |
| Test fixtures in suites not about authorization | Set the explicit non-production shadow switch, with a comment. `sender-authorization-postgres` keeps full coverage of enforcement |

**Tests:**
- Unit: default enforced; production ignores `false`.
- Isolated: an unauthorized actor cannot send from a confirmed sender on a verified domain, at arming and at the gate.

### I. Hard-coded domain exception (K-S7)

| File | Change |
|---|---|
| `managed-domain-reconciliation.ts` | Remove `failedRootsDuplicate` (the domain, provider IDs, regions and workspace slug). Replace it with an optional operator approval argument. It must name the exact domain, both provider IDs, the workspace ID, the approver and a ticket reference, and it must match the proof. The same no-jobs and no-submissions checks run for any domain. The approval is copied into the audit event |
| `scripts/reconcile-roots-managed-domain.cjs` | Reads the approval from `--failed-duplicate-approval <file>` instead of constants. Read-only by default. Not run in 7C |

**Tests:** existing reconciliation tests still pass. New tests: a failed duplicate is refused without an approval, refused with a mismatched approval, and accepted with a matching approval (audited).

### Tests and CI (K-T1, K-T2)

- `test/sending-integration.cjs`: authorize the workspace before sender confirmation (K-T1). No assertion is removed.
- `test/domain-authentication-postgres.cjs`, `test/failed-domain-reconciliation-postgres.cjs`: accept the disposable runner port (`CAMPAIGNOS_QA_PORT`) as the other suites do, instead of hard-coding 5432.
- `scripts/run-webhook-recovery-isolated.cjs` and the guard allowlist: add the new `sending-controls-postgres` suite plus the two domain suites. CI runs the isolated runner, so they run in CI too. `sending-integration` and `campaign-integration` need a `.env`-based harness; they are added to the runner if they can run with the runner's environment, and otherwise documented.

## Order of work

Each step builds and has its tests green before the next starts:

1. Migration
2. A
3. B
4. C
5. H
6. G
7. D
8. F
9. E
10. I
11. Test and CI wiring
12. Frontend
13. Full test run
14. Docs

## Out of scope (needs separate approval)

- Any deploy.
- Running the webhook backfill or the reconciliation script against production.
- Classifying production senders or approving production workspaces.
- Lifting either hold.
- The Phase 7D live email test.
