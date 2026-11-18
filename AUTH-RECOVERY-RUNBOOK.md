# CampaignOS account recovery and security operations

**November 19 current status:** backend-only release preparation and local auth
tests passed; production Migration 15/deployment still require separate approval.
See [BACKEND-RELEASE.md](BACKEND-RELEASE.md) for the narrow release/rollback plan.
Current anonymous production config reports closed registration, email delivery
unavailable and MFA configuration available; real account login, enrollments and
inbox delivery remain unverified. This supersedes the historical availability and
temporary-database statements below. No production recovery authority is granted.

Launch-sprint status (November16): temporary local migration/persistence and browser
tests passed; the original local database remains on14 migrations. The temporary
database/role were verified and removed. **No production recovery or migration
authority is granted by these tests.** Follow [LAUNCH-READINESS.md](LAUNCH-READINESS.md)
for backup/approval ordering. Google clearance is unresolved; public signup remains
NO-GO. Anonymous production config reports email and MFA unavailable, not proof
that any particular private key/value is missing. Preserve all existing key IDs.

This procedure grants no authority to change production records. No support bypass,
email-only MFA reset, credential collection or automatic database reset exists.

## Normal recovery

1. Use the configured HTTPS CampaignOS origin. Never ask for a user's password,
   reset link, TOTP secret, session cookie or recovery code in chat or a ticket.
2. A forgotten password uses the normal neutral recovery request. An MFA-enrolled
   user must also supply their authenticator or one unused recovery code. Reset
   revokes all devices and outstanding tokens; it does not remove MFA.
3. With the password and an unused recovery code, sign in normally, replace the
   authenticator/recovery codes under Account security and store new codes offline.
4. A workspace requiring MFA allows account security and recovery to remain
   accessible. An enrolled owner may make the policy optional after password plus
   second-factor reauthentication. Do not bypass tenant roles or silently edit the
   policy. Initial enforcement has seven days of grace and requires every active
   owner to be enrolled. Encourage at least two independently enrolled owners.

## Lost keys or all recovery factors

- A key-store outage is an operations incident. Restore retained MFA key IDs from
  the approved secret-store backup under dual control; do not rotate keys blindly.
  Recovery codes can still work with the password during an MFA-key outage.
- If all personal factors and codes are lost, open a restricted support incident.
  A reset-email receipt alone is insufficient proof. Verify identity and authority
  against pre-existing independent business records and trusted administrators
  contacted through previously established channels. Apply a documented delay and
  independent second-reviewer approval. Notify existing trusted contacts.
- This release deliberately has **no automated support reset endpoint or SQL
  bypass**. An exceptional account change needs a separately reviewed, narrowly
  scoped recovery proposal, current backup, explicit owner authorization, audit
  record and a recovery rehearsal. Until approved, the account remains protected.
  Customer workspaces, roles, campaigns and encrypted sending credentials must not
  be deleted or modified as a recovery shortcut.

## Transactional email incidents

- `DONE` means provider HTTP acceptance, not inbox delivery. Inspect the provider
  dashboard and the stored provider ID privately; never copy encrypted message
  payloads or links into tickets. Live delivery is separately gated.
- A logical job reuses its encrypted payload and `campaignos-auth/<job-id>` key.
  Provider deduplication lasts 24 hours; automatic attempts stop within 23 hours
  (reset jobs within 30 minutes). There are at most three attempts. `UNCERTAIN`
  means acceptance cannot safely be ruled out; an expired/conflicting job must not
  be replayed under a fresh key. Resolve the incident using provider evidence first.
- Fix key access or configuration without changing payloads, sender snapshots or
  logical keys. Failed/uncertain states have no public requeue endpoint. A new
  explicit user request is a separate logical message, subject to throttling.
- Disable provider click/open tracking for auth links; validate SPF/DKIM/DMARC and
  owned-mailbox receipt in a separately authorized canary. Marketing credentials
  are never an authentication-mail fallback.

## Retention and evidence

`AUTH_SECURITY_RETENTION_DAYS` defaults to 90 (30–365 allowed). Account activity is
limited to that window and the latest 50 records. The service does not automatically
delete events or customer data. Review incident/legal holds and export necessary
evidence privately before any deletion approval. `backend/scripts/auth-retention.cjs`
is dry-run by default and reads only explicitly supplied configuration. Deletion
requires both `--apply-reviewed` and `AUTH_RETENTION_DELETE_APPROVED=true`, set by
an authorized operator after a separate review. Neither mode was run in this work.
The tool does not delete users, sessions, password history, mail or campaign data.
Password reuse checks consider the current hash and five historical hashes when
the extension is enabled; older retained hashes need an explicit future archival
policy. Rotations begin recording history after activation, without a backfill.
