-- DropForeignKey
ALTER TABLE "DeliveryEvent" DROP CONSTRAINT "DeliveryEvent_contactId_workspaceId_fkey";

-- AlterTable
ALTER TABLE "SendingDomain" ADD COLUMN     "disabledAt" TIMESTAMP(3),
ADD COLUMN     "dkimSelector" TEXT NOT NULL DEFAULT 'default',
ADD COLUMN     "dnsEvidence" JSONB,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "ownershipToken" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "SenderAddress" ADD COLUMN     "confirmationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "confirmationHash" TEXT,
ADD COLUMN     "confirmedRelayVersion" INTEGER,
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "disabledAt" TIMESTAMP(3),
ADD COLUMN     "displayName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "postalAddress" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "relayId" TEXT,
ADD COLUMN     "replyTo" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "verificationStatus" TEXT NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "DeliveryEvent" ADD COLUMN     "contactWorkspaceId" TEXT,
ADD COLUMN     "details" JSONB,
ADD COLUMN     "recipientId" TEXT,
ALTER COLUMN "contactId" DROP NOT NULL;

-- Preserve existing delivery history and its tenant ownership while making
-- contact deletion retain history via nullable references instead of cascading.
UPDATE "DeliveryEvent" SET "contactWorkspaceId"="workspaceId" WHERE "contactId" IS NOT NULL;

-- CreateTable
CREATE TABLE "WorkspaceSendingSetting" (
    "workspaceId" TEXT NOT NULL,
    "smtpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "suspended" BOOLEAN NOT NULL DEFAULT false,
    "suspensionReason" TEXT,
    "perMinute" INTEGER NOT NULL DEFAULT 30,
    "perDay" INTEGER NOT NULL DEFAULT 500,
    "maxRecipients" INTEGER NOT NULL DEFAULT 10000,
    "bouncePercent" INTEGER NOT NULL DEFAULT 5,
    "bounceMinimum" INTEGER NOT NULL DEFAULT 20,
    "complaintLimit" INTEGER NOT NULL DEFAULT 1,
    "authorizedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceSendingSetting_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "SmtpRelayConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "tlsMode" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'SMTP',
    "credentials" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'UNTESTED',
    "perMinute" INTEGER NOT NULL DEFAULT 20,
    "perDay" INTEGER NOT NULL DEFAULT 500,
    "maxConnections" INTEGER NOT NULL DEFAULT 1,
    "allowedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "providerReference" TEXT NOT NULL DEFAULT '',
    "dkimAttested" BOOLEAN NOT NULL DEFAULT false,
    "webhookProvider" TEXT NOT NULL DEFAULT 'signed',
    "webhookPublicKey" TEXT,
    "lastTestAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailure" TEXT,
    "testedVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmtpRelayConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RelayConnectionTest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "relayVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "duration" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RelayConnectionTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSendJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "relayVersion" INTEGER NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PREPARING',
    "snapshot" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preparedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "preparationCursor" TEXT,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "total" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignSendJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignRecipient" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "contactId" TEXT,
    "contactWorkspaceId" TEXT,
    "email" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "destinationDomain" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "submissionStartedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "complainedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "reason" TEXT,
    "providerMessageId" TEXT,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryAttempt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PREPARED',
    "smtpCode" INTEGER,
    "enhancedCode" TEXT,
    "response" TEXT,
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "captureMime" TEXT,

    CONSTRAINT "DeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnsubscribeToken" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "UnsubscribeToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SendRateBucket" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "resetAt" TIMESTAMP(3) NOT NULL,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SendRateBucket_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "SendingHealthEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "jobId" TEXT,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SendingHealthEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformSendingControl" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "suspended" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSendingControl_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SmtpRelayConnection_workspaceId_enabled_createdAt_idx" ON "SmtpRelayConnection"("workspaceId", "enabled", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SmtpRelayConnection_id_workspaceId_key" ON "SmtpRelayConnection"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "RelayConnectionTest_workspaceId_relayId_createdAt_idx" ON "RelayConnectionTest"("workspaceId", "relayId", "createdAt");

-- CreateIndex
CREATE INDEX "CampaignSendJob_state_dueAt_leaseUntil_idx" ON "CampaignSendJob"("state", "dueAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "CampaignSendJob_workspaceId_campaignId_createdAt_idx" ON "CampaignSendJob"("workspaceId", "campaignId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_id_workspaceId_key" ON "CampaignSendJob"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_workspaceId_idempotencyKey_key" ON "CampaignSendJob"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_campaignId_revisionId_mode_key" ON "CampaignSendJob"("campaignId", "revisionId", "mode");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignRecipient_messageId_key" ON "CampaignRecipient"("messageId");

-- CreateIndex
CREATE INDEX "CampaignRecipient_state_nextAttemptAt_leaseUntil_idx" ON "CampaignRecipient"("state", "nextAttemptAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "CampaignRecipient_workspaceId_jobId_state_idx" ON "CampaignRecipient"("workspaceId", "jobId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignRecipient_id_workspaceId_key" ON "CampaignRecipient"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignRecipient_jobId_normalizedEmail_key" ON "CampaignRecipient"("jobId", "normalizedEmail");

-- CreateIndex
CREATE INDEX "DeliveryAttempt_workspaceId_recipientId_startedAt_idx" ON "DeliveryAttempt"("workspaceId", "recipientId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryAttempt_recipientId_number_key" ON "DeliveryAttempt"("recipientId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "UnsubscribeToken_tokenHash_key" ON "UnsubscribeToken"("tokenHash");

-- CreateIndex
CREATE INDEX "UnsubscribeToken_workspaceId_normalizedEmail_idx" ON "UnsubscribeToken"("workspaceId", "normalizedEmail");

-- CreateIndex
CREATE INDEX "SendingHealthEvent_workspaceId_createdAt_idx" ON "SendingHealthEvent"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignApproval_id_workspaceId_key" ON "CampaignApproval"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryEvent" ADD CONSTRAINT "DeliveryEvent_contactId_contactWorkspaceId_fkey" FOREIGN KEY ("contactId", "contactWorkspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryEvent" ADD CONSTRAINT "DeliveryEvent_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceSendingSetting" ADD CONSTRAINT "WorkspaceSendingSetting_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SmtpRelayConnection" ADD CONSTRAINT "SmtpRelayConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RelayConnectionTest" ADD CONSTRAINT "RelayConnectionTest_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_campaignId_workspaceId_fkey" FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_revisionId_workspaceId_fkey" FOREIGN KEY ("revisionId", "workspaceId") REFERENCES "CampaignRevision"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_approvalId_workspaceId_fkey" FOREIGN KEY ("approvalId", "workspaceId") REFERENCES "CampaignApproval"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_senderId_workspaceId_fkey" FOREIGN KEY ("senderId", "workspaceId") REFERENCES "SenderAddress"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_jobId_workspaceId_fkey" FOREIGN KEY ("jobId", "workspaceId") REFERENCES "CampaignSendJob"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_contactId_contactWorkspaceId_fkey" FOREIGN KEY ("contactId", "contactWorkspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryAttempt" ADD CONSTRAINT "DeliveryAttempt_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnsubscribeToken" ADD CONSTRAINT "UnsubscribeToken_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendingHealthEvent" ADD CONSTRAINT "SendingHealthEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
