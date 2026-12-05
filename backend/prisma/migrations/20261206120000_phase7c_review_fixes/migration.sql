-- Phase 7C review fixes (M5, M6, L6, L9). One nullable column, one new table, and reviewed,
-- idempotent data classification. No drops, renames or type changes.
-- emailgenz: destructive-change-reviewed
-- Reviewed (Phase 7C review fixes): the UPDATE statements below only (a) record a reason on legacy
-- suspensions that are already in force, never lifting or imposing one, and (b) clear the 7-day
-- reservation expiry the Phase 7C backfill gave to domains with evidence of past verification. Each
-- suspension classification writes an audit event. Backup first; rollback is in
-- docs/phase-7/phase-7c-security-sending-report.md section 15.

-- M6: complaints count from the last platform reactivation.
ALTER TABLE "WorkspaceSendingSetting" ADD COLUMN     "healthWindowStartedAt" TIMESTAMP(3);

-- L6: audit trail for platform-wide actions (the global kill switch has no workspace).
CREATE TABLE "PlatformAuditEvent" (
    "id" TEXT NOT NULL,
    "actorUserId" TEXT,
    "action" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PlatformAuditEvent_action_createdAt_idx" ON "PlatformAuditEvent"("action", "createdAt");

-- M5: classify legacy suspensions (recorded before Phase 7C, suspendedBy NULL). Suspensions stay in
-- force; no row is unsuspended. Rerunning changes nothing (each WHERE excludes classified rows).
-- (a) Automatic safeguard suspensions: these reasons were only ever written by EmailGenZ's own
--     complaint and list-health safeguards, so they are recorded as platform-imposed.
WITH classified AS (
  UPDATE "WorkspaceSendingSetting" SET "suspendedBy" = 'PLATFORM'
  WHERE "suspended" = true AND "suspendedBy" IS NULL AND "suspensionReason" IN ('COMPLAINT_THRESHOLD', 'UNHEALTHY_LIST')
  RETURNING "workspaceId", "suspensionReason"
)
INSERT INTO "AuditEvent" ("id", "workspaceId", "action", "metadata")
SELECT gen_random_uuid()::text, "workspaceId", 'sending.platform.legacy_suspension_classified',
  jsonb_build_object('previousReason', "suspensionReason", 'previousSuspendedBy', NULL, 'reason', "suspensionReason", 'suspendedBy', 'PLATFORM', 'stillSuspended', true, 'migration', '20261206120000_phase7c_review_fixes')
FROM classified;
-- (b) Suspensions with no recorded reason: origin unprovable (a workspace pause or a manual
--     operator suspension), so they get an explicit LEGACY_UNRECORDED reason and require platform
--     review to lift. suspendedBy stays NULL because who imposed it is unknown.
WITH classified AS (
  UPDATE "WorkspaceSendingSetting" SET "suspensionReason" = 'LEGACY_UNRECORDED'
  WHERE "suspended" = true AND "suspensionReason" IS NULL
  RETURNING "workspaceId", "suspendedBy"
)
INSERT INTO "AuditEvent" ("id", "workspaceId", "action", "metadata")
SELECT gen_random_uuid()::text, "workspaceId", 'sending.platform.legacy_suspension_classified',
  jsonb_build_object('previousReason', NULL, 'previousSuspendedBy', "suspendedBy", 'reason', 'LEGACY_UNRECORDED', 'suspendedBy', "suspendedBy", 'stillSuspended', true, 'requiresPlatformReview', true, 'migration', '20261206120000_phase7c_review_fixes')
FROM classified;

-- L9: the Phase 7C backfill gave a 7-day reservation expiry to every non-verified domain. The runtime
-- rule only lets never-verified reservations lapse (a verified domain's expiry is cleared and never
-- set again), so clear the expiry where there is evidence the domain was verified before: a recorded
-- owned=true check, a sender identity or a managed binding. Disabled domains are deliberately not
-- exempted: disabling is a workspace action, and at runtime a never-verified disabled domain lapses
-- too. Idempotent (only non-NULL values are cleared).
UPDATE "SendingDomain" SET "reservationExpiresAt" = NULL
WHERE "reservationExpiresAt" IS NOT NULL AND "dnsVerifiedAt" IS NULL AND (
  EXISTS (SELECT 1 FROM "AuditEvent" a WHERE a."workspaceId" = "SendingDomain"."workspaceId" AND a."action" = 'sending.domain-checked' AND a."metadata"->>'domainId' = "SendingDomain"."id" AND a."metadata"->>'owned' = 'true')
  OR EXISTS (SELECT 1 FROM "SenderAddress" s WHERE s."sendingDomainId" = "SendingDomain"."id")
  OR EXISTS (SELECT 1 FROM "ManagedSendingDomain" m WHERE m."sendingDomainId" = "SendingDomain"."id" OR m."domain" = "SendingDomain"."domain")
);
