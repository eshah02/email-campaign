-- AlterTable
ALTER TABLE "SenderAddress" ALTER COLUMN "sendingDomainId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "DeliveryAttempt" ADD COLUMN     "httpStatus" INTEGER,
ADD COLUMN     "providerMessageId" TEXT;

-- CreateTable
CREATE TABLE "GoogleEmailConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectedByUserId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "googleSubject" TEXT NOT NULL,
    "accountKey" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "hostedDomain" TEXT,
    "encryptedTokens" TEXT,
    "grantedScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenExpiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'REAUTH_REQUIRED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "perMinute" INTEGER NOT NULL DEFAULT 6,
    "perDay" INTEGER NOT NULL DEFAULT 50,
    "maxCampaignSize" INTEGER NOT NULL DEFAULT 50,
    "lastConnectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSuccessfulApiAt" TIMESTAMP(3),
    "lastFailureCode" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleEmailConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleOAuthState" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "connectionId" TEXT,
    "stateHash" TEXT NOT NULL,
    "browserHash" TEXT NOT NULL,
    "sessionHash" TEXT NOT NULL,
    "nonceHash" TEXT NOT NULL,
    "encryptedVerifier" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAccountControl" (
    "accountKey" TEXT NOT NULL,
    "blockedUntil" TIMESTAMP(3),
    "reason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAccountControl_pkey" PRIMARY KEY ("accountKey")
);

-- CreateTable
CREATE TABLE "GoogleSendReservation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "accountKey" TEXT NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleSendReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceOnboarding" (
    "workspaceId" TEXT NOT NULL,
    "currentStep" INTEGER NOT NULL DEFAULT 0,
    "completedSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "skippedSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "campaignId" TEXT,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceOnboarding_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleEmailConnection_relayId_key" ON "GoogleEmailConnection"("relayId");

-- CreateIndex
CREATE INDEX "GoogleEmailConnection_accountKey_status_idx" ON "GoogleEmailConnection"("accountKey", "status");

-- CreateIndex
CREATE INDEX "GoogleEmailConnection_workspaceId_status_createdAt_idx" ON "GoogleEmailConnection"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleEmailConnection_workspaceId_googleSubject_key" ON "GoogleEmailConnection"("workspaceId", "googleSubject");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleEmailConnection_relayId_workspaceId_key" ON "GoogleEmailConnection"("relayId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleEmailConnection_id_workspaceId_key" ON "GoogleEmailConnection"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleOAuthState_stateHash_key" ON "GoogleOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "GoogleOAuthState_workspaceId_userId_expiresAt_idx" ON "GoogleOAuthState"("workspaceId", "userId", "expiresAt");

-- CreateIndex
CREATE INDEX "GoogleSendReservation_accountKey_reservedAt_idx" ON "GoogleSendReservation"("accountKey", "reservedAt");

-- CreateIndex
CREATE INDEX "GoogleSendReservation_workspaceId_reservedAt_idx" ON "GoogleSendReservation"("workspaceId", "reservedAt");

-- AddForeignKey
ALTER TABLE "GoogleEmailConnection" ADD CONSTRAINT "GoogleEmailConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleEmailConnection" ADD CONSTRAINT "GoogleEmailConnection_connectedByUserId_fkey" FOREIGN KEY ("connectedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleEmailConnection" ADD CONSTRAINT "GoogleEmailConnection_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleOAuthState" ADD CONSTRAINT "GoogleOAuthState_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleOAuthState" ADD CONSTRAINT "GoogleOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleSendReservation" ADD CONSTRAINT "GoogleSendReservation_connectionId_workspaceId_fkey" FOREIGN KEY ("connectionId", "workspaceId") REFERENCES "GoogleEmailConnection"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleSendReservation" ADD CONSTRAINT "GoogleSendReservation_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceOnboarding" ADD CONSTRAINT "WorkspaceOnboarding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
