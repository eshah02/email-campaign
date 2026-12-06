# Database-level sending kill switch

## Finding (2026-12-01)

The runbooks describe two independent campaign-sending holds:

1. the environment variable `CAMPAIGN_SENDING_SUSPENDED=true`;
2. the database row `PlatformSendingControl` with `id = 'global'` and `suspended = true`.

In production the variable is `true`, but **the row does not exist**. The model defaults to
`suspended = false`, and the code treats a missing row as "not suspended"
(`platform?.suspended`). So only one hold is active today. A single mistaken variable change, for
example while editing variables or duplicating an environment, would lift all campaign-sending
protection.

## How the code uses the row

| Path | Checks the variable | Checks the row |
| --- | --- | --- |
| Campaign dispatch: `SendingService.problems()` runs before every dispatch step (claims, scheduled starts, automation and experiment sends) and adds `PLATFORM_SUSPENDED` | yes | **yes** |
| Background dispatch-evidence refresh (`refreshDispatchEvidence`) | yes | **yes** |
| Sending settings shown to workspaces | yes | yes (display) |
| Sender-confirmation emails (`requestConfirmation`) | yes, with the `SENDER_CONFIRMATION_DURING_SUSPENSION` opt-in | no (by design) |
| Account emails (sign-up, reset, MFA) | no | no (not campaign sending) |
| Managed webhook recovery | requires the variable | no |

PostgreSQL integration tests already prove that the row alone blocks dispatch
(`domain-onboarding-postgres`: the row set to suspended adds `PLATFORM_SUSPENDED`;
`scheduled-dispatch-postgres`). No code change is needed.

The app endpoint `POST /api/platform/sending/suspension` can set the row, but only for user ids
listed in `PLATFORM_ADMIN_USER_IDS`, which is **not set** in production. Today nobody can change the
row through the application, only the database owner can.

Phase 7C (not yet deployed): when that endpoint is used, every change, setting **or lifting** the
hold, requires a non-empty reason (400 without one) and writes a `PlatformAuditEvent` with the actor,
the previous and new state and the reason, in the same transaction as the change. A direct SQL change
by the database owner bypasses that audit, so prefer the endpoint once it is deployed and approved.

## Proposed implementation (needs owner approval: one row written in production)

As the owner, through the tunnel, one transaction:

```sql
BEGIN;
SELECT id, suspended, reason FROM "PlatformSendingControl" WHERE id = 'global';   -- expect no row
INSERT INTO "PlatformSendingControl" (id, suspended, reason, "updatedAt")
VALUES ('global', true, 'Platform hold set 2026-12; lift only with documented owner approval', now())
ON CONFLICT (id) DO NOTHING;                                                       -- never changes an existing row
SELECT id, suspended, reason FROM "PlatformSendingControl" WHERE id = 'global';   -- expect suspended = t
COMMIT;
```

- It only **adds** a hold; it cannot lift or weaken anything. `ON CONFLICT DO NOTHING` leaves any
  existing row untouched.
- No variable, deployment or restart is involved. The app reads the row on every check (no cache).
- Keep `PLATFORM_ADMIN_USER_IDS` unset, so lifting the row needs the database owner.
- Apply the same row to staging once its database is in use.

## Verification

1. The `SELECT` in the transaction returns `global | t`.
2. A read-only check afterwards (as `emailgenz_readonly`):
   `SELECT suspended FROM "PlatformSendingControl" WHERE id = 'global'` returns `t`.
3. Behaviour is covered by the existing integration tests named above (row-only suspension produces
   `PLATFORM_SUSPENDED`), which run in CI on every change.
4. `/api/health` 200, no new errors in the runtime log, `CAMPAIGN_SENDING_SUSPENDED=true` unchanged.

Rollback (only if it caused a problem, which it cannot by design): delete the row
(`DELETE FROM "PlatformSendingControl" WHERE id = 'global'`), which restores today's state.
Lifting the hold for real sending later is a separate, explicitly approved change:
`UPDATE "PlatformSendingControl" SET suspended = false, reason = '<approval reference>' WHERE id = 'global'`,
and only together with the planned change to `CAMPAIGN_SENDING_SUSPENDED`.

## Scope note

Neither hold stops sender-confirmation emails while `SENDER_CONFIRMATION_DURING_SUSPENSION=true`
(a release decision), or account emails. Stopping those is a separate variable decision.
