-- Additive request envelope for customer-owned HTTPS campaign transport.
-- Existing tables, rows, credentials and migration history are unchanged.
CREATE TABLE "CampaignApiSubmission" (
  "recipientId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "relayId" TEXT NOT NULL,
  "relayVersion" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payloadCiphertext" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignApiSubmission_pkey" PRIMARY KEY ("recipientId")
);
CREATE UNIQUE INDEX "CampaignApiSubmission_idempotencyKey_key" ON "CampaignApiSubmission"("idempotencyKey");
CREATE UNIQUE INDEX "CampaignApiSubmission_recipientId_workspaceId_key" ON "CampaignApiSubmission"("recipientId","workspaceId");
CREATE UNIQUE INDEX "CampaignApiSubmission_providerMessageId_key" ON "CampaignApiSubmission"("providerMessageId");
CREATE INDEX "CampaignApiSubmission_workspaceId_relayId_createdAt_idx" ON "CampaignApiSubmission"("workspaceId","relayId","createdAt");
ALTER TABLE "CampaignApiSubmission" ADD CONSTRAINT "CampaignApiSubmission_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId","workspaceId") REFERENCES "CampaignRecipient"("id","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignApiSubmission" ADD CONSTRAINT "CampaignApiSubmission_relayId_workspaceId_fkey" FOREIGN KEY ("relayId","workspaceId") REFERENCES "SmtpRelayConnection"("id","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
