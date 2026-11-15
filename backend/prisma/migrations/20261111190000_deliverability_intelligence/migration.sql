-- CreateEnum
CREATE TYPE "AnalyticsEventType" AS ENUM ('QUEUED', 'SUBMITTED', 'ACCEPTED_BY_RELAY', 'ACCEPTED_BY_PROVIDER', 'DELIVERED', 'DEFERRED', 'HARD_BOUNCE', 'SOFT_BOUNCE', 'REJECTED', 'FAILED', 'COMPLAINT', 'UNSUBSCRIBED', 'OPENED', 'CLICKED', 'CAPTURED', 'RATE_LIMITED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "DeliverabilityAlertStatus" AS ENUM ('ACTIVE', 'RESOLVED');

-- CreateTable
CREATE TABLE "AnalyticsOutbox" (
    "id" BIGSERIAL NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsSetting" (
    "workspaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "alertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "bouncePercent" DOUBLE PRECISION NOT NULL DEFAULT 5,
    "complaintPercent" DOUBLE PRECISION NOT NULL DEFAULT 0.1,
    "rejectionPercent" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "minimumSample" INTEGER NOT NULL DEFAULT 100,
    "cooldownMinutes" INTEGER NOT NULL DEFAULT 60,
    "openTracking" BOOLEAN NOT NULL DEFAULT false,
    "clickTracking" BOOLEAN NOT NULL DEFAULT false,
    "privacyAcknowledged" BOOLEAN NOT NULL DEFAULT false,
    "trackingHosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retentionDays" INTEGER NOT NULL DEFAULT 30,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsSetting_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "AnalyticsEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "eventType" "AnalyticsEventType" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsRecipientProjection" (
    "recipientId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "cohortAt" TIMESTAMP(3) NOT NULL,
    "counters" JSONB NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsRecipientProjection_pkey" PRIMARY KEY ("recipientId")
);

-- CreateTable
CREATE TABLE "CampaignAnalyticsAggregate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "counters" JSONB NOT NULL,
    "states" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignAnalyticsAggregate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DomainHealthSnapshot" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domainId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DomainHealthSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliverabilityAlert" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" "DeliverabilityAlertStatus" NOT NULL DEFAULT 'ACTIVE',
    "title" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "campaignId" TEXT,
    "domainId" TEXT,
    "evidence" JSONB NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "occurrences" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "DeliverabilityAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackingLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "destination" TEXT,
    "destinationHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackingLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostmasterConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domainId" TEXT NOT NULL,
    "googleSubject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "encryptedTokens" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[],
    "status" TEXT NOT NULL,
    "lastSyncedAt" TIMESTAMP(3),
    "nextSyncAt" TIMESTAMP(3),
    "lastFailureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostmasterConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostmasterOAuthState" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domainId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "sessionHash" TEXT NOT NULL,
    "browserHash" TEXT NOT NULL,
    "nonceHash" TEXT NOT NULL,
    "encryptedVerifier" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostmasterOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReputationSnapshot" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domainId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "statistics" JSONB NOT NULL,
    "compliance" JSONB,
    "source" TEXT NOT NULL DEFAULT 'GOOGLE_POSTMASTER_V2',
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReputationSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AnalyticsOutbox_workspaceId_id_idx" ON "AnalyticsOutbox"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_workspaceId_campaignId_occurredAt_id_idx" ON "AnalyticsEvent"("workspaceId", "campaignId", "occurredAt", "id");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_workspaceId_provider_eventType_occurredAt_idx" ON "AnalyticsEvent"("workspaceId", "provider", "eventType", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsEvent_workspaceId_idempotencyKey_key" ON "AnalyticsEvent"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsEvent_workspaceId_recipientId_eventType_key" ON "AnalyticsEvent"("workspaceId", "recipientId", "eventType");

-- CreateIndex
CREATE INDEX "AnalyticsRecipientProjection_workspaceId_campaignId_cohortA_idx" ON "AnalyticsRecipientProjection"("workspaceId", "campaignId", "cohortAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsRecipientProjection_recipientId_workspaceId_key" ON "AnalyticsRecipientProjection"("recipientId", "workspaceId");

-- CreateIndex
CREATE INDEX "CampaignAnalyticsAggregate_workspaceId_hour_campaignId_prov_idx" ON "CampaignAnalyticsAggregate"("workspaceId", "hour", "campaignId", "provider");

-- CreateIndex
CREATE INDEX "DomainHealthSnapshot_workspaceId_domainId_checkedAt_idx" ON "DomainHealthSnapshot"("workspaceId", "domainId", "checkedAt");

-- CreateIndex
CREATE INDEX "DeliverabilityAlert_workspaceId_status_severity_lastSeenAt_idx" ON "DeliverabilityAlert"("workspaceId", "status", "severity", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeliverabilityAlert_workspaceId_key_key" ON "DeliverabilityAlert"("workspaceId", "key");

-- CreateIndex
CREATE INDEX "TrackingLink_expiresAt_idx" ON "TrackingLink"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrackingLink_recipientId_kind_destinationHash_key" ON "TrackingLink"("recipientId", "kind", "destinationHash");

-- CreateIndex
CREATE UNIQUE INDEX "PostmasterConnection_domainId_key" ON "PostmasterConnection"("domainId");

-- CreateIndex
CREATE INDEX "PostmasterConnection_workspaceId_status_idx" ON "PostmasterConnection"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PostmasterConnection_id_workspaceId_key" ON "PostmasterConnection"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "PostmasterConnection_domainId_workspaceId_key" ON "PostmasterConnection"("domainId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "PostmasterOAuthState_stateHash_key" ON "PostmasterOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "PostmasterOAuthState_expiresAt_idx" ON "PostmasterOAuthState"("expiresAt");

-- CreateIndex
CREATE INDEX "ReputationSnapshot_workspaceId_domainId_fetchedAt_idx" ON "ReputationSnapshot"("workspaceId", "domainId", "fetchedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReputationSnapshot_workspaceId_domainId_date_key" ON "ReputationSnapshot"("workspaceId", "domainId", "date");

-- AddForeignKey
ALTER TABLE "AnalyticsOutbox" ADD CONSTRAINT "AnalyticsOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsSetting" ADD CONSTRAINT "AnalyticsSetting_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsEvent" ADD CONSTRAINT "AnalyticsEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsEvent" ADD CONSTRAINT "AnalyticsEvent_campaignId_workspaceId_fkey" FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsEvent" ADD CONSTRAINT "AnalyticsEvent_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsRecipientProjection" ADD CONSTRAINT "AnalyticsRecipientProjection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsRecipientProjection" ADD CONSTRAINT "AnalyticsRecipientProjection_campaignId_workspaceId_fkey" FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsRecipientProjection" ADD CONSTRAINT "AnalyticsRecipientProjection_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAnalyticsAggregate" ADD CONSTRAINT "CampaignAnalyticsAggregate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DomainHealthSnapshot" ADD CONSTRAINT "DomainHealthSnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DomainHealthSnapshot" ADD CONSTRAINT "DomainHealthSnapshot_domainId_workspaceId_fkey" FOREIGN KEY ("domainId", "workspaceId") REFERENCES "SendingDomain"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliverabilityAlert" ADD CONSTRAINT "DeliverabilityAlert_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingLink" ADD CONSTRAINT "TrackingLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingLink" ADD CONSTRAINT "TrackingLink_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostmasterConnection" ADD CONSTRAINT "PostmasterConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostmasterConnection" ADD CONSTRAINT "PostmasterConnection_domainId_workspaceId_fkey" FOREIGN KEY ("domainId", "workspaceId") REFERENCES "SendingDomain"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostmasterOAuthState" ADD CONSTRAINT "PostmasterOAuthState_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReputationSnapshot" ADD CONSTRAINT "ReputationSnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReputationSnapshot" ADD CONSTRAINT "ReputationSnapshot_domainId_workspaceId_fkey" FOREIGN KEY ("domainId", "workspaceId") REFERENCES "SendingDomain"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Durable, transactionally captured changes; no raw delivery evidence is rewritten.
CREATE FUNCTION campaignos_analytics_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'CampaignRecipient' THEN
    INSERT INTO "AnalyticsOutbox" ("workspaceId","recipientId") VALUES (NEW."workspaceId",NEW.id);
  ELSE
    IF NEW."recipientId" IS NOT NULL THEN
      INSERT INTO "AnalyticsOutbox" ("workspaceId","recipientId") VALUES (NEW."workspaceId",NEW."recipientId");
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER analytics_recipient_dirty AFTER INSERT OR UPDATE ON "CampaignRecipient" FOR EACH ROW EXECUTE FUNCTION campaignos_analytics_dirty();
CREATE TRIGGER analytics_attempt_dirty AFTER INSERT OR UPDATE ON "DeliveryAttempt" FOR EACH ROW EXECUTE FUNCTION campaignos_analytics_dirty();
CREATE TRIGGER analytics_delivery_dirty AFTER INSERT ON "DeliveryEvent" FOR EACH ROW EXECUTE FUNCTION campaignos_analytics_dirty();
INSERT INTO "AnalyticsOutbox" ("workspaceId","recipientId") SELECT "workspaceId",id FROM "CampaignRecipient";
CREATE INDEX "CampaignRecipient_workspace_queued_idx" ON "CampaignRecipient" ("workspaceId","queuedAt");
