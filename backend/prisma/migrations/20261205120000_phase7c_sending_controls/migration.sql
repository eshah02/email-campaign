-- Phase 7C: additive only. Nullable columns and one new table; no drops or renames.

-- Suspension audit and platform sending approval.
ALTER TABLE "WorkspaceSendingSetting" ADD COLUMN     "platformApprovedAt" TIMESTAMP(3),
ADD COLUMN     "platformApprovedBy" TEXT,
ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedBy" TEXT;
ALTER TABLE "WorkspaceSendingSetting" ADD CONSTRAINT "WorkspaceSendingSetting_suspendedBy_check" CHECK ("suspendedBy" IS NULL OR "suspendedBy" IN ('PLATFORM', 'WORKSPACE'));

-- Expiring domain reservations.
ALTER TABLE "SendingDomain" ADD COLUMN     "reservationExpiresAt" TIMESTAMP(3);
-- emailgenz: destructive-change-reviewed
-- Reviewed (Phase 7C): the UPDATE below only fills the new, previously NULL column; no existing value changes.
-- Existing unverified reservations get a grace period that starts when this migration runs,
-- rather than lapsing immediately. Verified domains never expire (column stays NULL).
UPDATE "SendingDomain" SET "reservationExpiresAt" = (NOW() AT TIME ZONE 'UTC') + INTERVAL '7 days' WHERE "status" <> 'VERIFIED' AND "dnsVerifiedAt" IS NULL;

-- Dedicated platform webhook secret record.
CREATE TABLE "PlatformWebhookSecret" (
    "id" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "encryptedSecrets" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformWebhookSecret_pkey" PRIMARY KEY ("id")
);
