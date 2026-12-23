-- Managed Sending (owner decision 2026-12-24). Additive only: two new tables, no existing row or column changes.
-- PlatformSendingDomain holds EmailGenZ's shared sending subdomain; ManagedSenderIdentity holds each
-- Managed Sending workspace's sender address on it. Nothing is created by this migration.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);
CREATE TABLE "PlatformSendingDomain" (
    "domain" TEXT NOT NULL,
    "providerDomainId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "encryptedKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "records" JSONB NOT NULL DEFAULT '[]',
    "verifiedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlatformSendingDomain_pkey" PRIMARY KEY ("domain")
);
CREATE TABLE "ManagedSenderIdentity" (
    "workspaceId" TEXT NOT NULL,
    "platformDomain" TEXT NOT NULL,
    "localPart" TEXT NOT NULL,
    "senderAddressId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "replyTo" TEXT NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManagedSenderIdentity_pkey" PRIMARY KEY ("workspaceId"),
    -- The customer's chosen email prefix: stored normalized (lowercase letters, digits, single inner hyphens,
    -- 2-32 characters), so the unique index below is also case-insensitive in effect.
    CONSTRAINT "ManagedSenderIdentity_localPart_format" CHECK ("localPart" ~ '^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$' AND strpos("localPart", '--') = 0)
);
CREATE UNIQUE INDEX "PlatformSendingDomain_providerDomainId_key" ON "PlatformSendingDomain"("providerDomainId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_localPart_key" ON "ManagedSenderIdentity"("localPart");
CREATE UNIQUE INDEX "ManagedSenderIdentity_senderAddressId_key" ON "ManagedSenderIdentity"("senderAddressId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_relayId_key" ON "ManagedSenderIdentity"("relayId");
CREATE INDEX "ManagedSenderIdentity_platformDomain_idx" ON "ManagedSenderIdentity"("platformDomain");
CREATE UNIQUE INDEX "ManagedSenderIdentity_senderAddressId_workspaceId_key" ON "ManagedSenderIdentity"("senderAddressId", "workspaceId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_relayId_workspaceId_key" ON "ManagedSenderIdentity"("relayId", "workspaceId");
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_platformDomain_fkey" FOREIGN KEY ("platformDomain") REFERENCES "PlatformSendingDomain"("domain") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_senderAddressId_workspaceId_fkey" FOREIGN KEY ("senderAddressId", "workspaceId") REFERENCES "SenderAddress"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
END
$migration$;
