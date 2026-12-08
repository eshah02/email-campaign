-- Company Campaign Sending (Phase A). Additive only: one enum, new company tables, and
-- defaulted ownership columns. Existing rows keep today's behaviour (kind INDIVIDUAL,
-- visibility COMPANY). No backfill is required: ownership is used only in COMPANY workspaces,
-- which are created by the module with owners set.
-- D7: the whole migration is ONE statement (a DO block), so it is atomic however it is sent, and a
-- failure never leaves the session inside an aborted transaction (PostgreSQL's own error and SQLSTATE
-- reach Prisma, which records the failed attempt). The lock timeout is local to this statement's
-- transaction: if a table lock is not granted within 5 seconds the migration stops and rolls back
-- instead of queueing behind a long-running query and blocking every later query on that table.
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

-- CreateEnum
CREATE TYPE "WorkspaceKind" AS ENUM ('INDIVIDUAL', 'COMPANY');

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "kind" "WorkspaceKind" NOT NULL DEFAULT 'INDIVIDUAL';

-- AlterTable
ALTER TABLE "Segment" ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "visibility" TEXT NOT NULL DEFAULT 'COMPANY';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "visibility" TEXT NOT NULL DEFAULT 'COMPANY';

-- CreateTable
CREATE TABLE "CompanyProfile" (
    "workspaceId" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "website" TEXT NOT NULL DEFAULT '',
    "postalAddress" TEXT NOT NULL DEFAULT '',
    "defaultReplyTo" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyProfile_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "CompanySendingPolicy" (
    "workspaceId" TEXT NOT NULL,
    "defaultCanSend" BOOLEAN NOT NULL DEFAULT false,
    "defaultRequiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "defaultCanSchedule" BOOLEAN NOT NULL DEFAULT true,
    "defaultCanImport" BOOLEAN NOT NULL DEFAULT true,
    "defaultDailyQuota" INTEGER,
    "defaultMonthlyQuota" INTEGER,
    "companyDailyLimit" INTEGER,
    "companyMonthlyLimit" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanySendingPolicy_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "CompanyMemberSettings" (
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "canSend" BOOLEAN NOT NULL DEFAULT false,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "canSchedule" BOOLEAN NOT NULL DEFAULT true,
    "canImportRecipients" BOOLEAN NOT NULL DEFAULT true,
    "dailyQuota" INTEGER,
    "monthlyQuota" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyMemberSettings_pkey" PRIMARY KEY ("workspaceId","userId")
);

-- CreateTable
CREATE TABLE "CompanyEntitlementGrant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'INTERNAL_PREVIEW',
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "maxEmployees" INTEGER,
    "maxDomains" INTEGER,
    "dailySendLimit" INTEGER,
    "monthlySendLimit" INTEGER,
    "grantedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyEntitlementGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyInvitationTerms" (
    "invitationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "canSend" BOOLEAN NOT NULL DEFAULT false,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "canSchedule" BOOLEAN NOT NULL DEFAULT true,
    "canImportRecipients" BOOLEAN NOT NULL DEFAULT true,
    "dailyQuota" INTEGER,
    "monthlyQuota" INTEGER,
    "identityIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyInvitationTerms_pkey" PRIMARY KEY ("invitationId")
);

-- CreateTable
CREATE TABLE "CampaignAssignment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'COLLABORATOR',
    "assignedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "CampaignAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CompanyEntitlementGrant_workspaceId_revokedAt_expiresAt_idx" ON "CompanyEntitlementGrant"("workspaceId", "revokedAt", "expiresAt");

-- CreateIndex
CREATE INDEX "CompanyInvitationTerms_workspaceId_idx" ON "CompanyInvitationTerms"("workspaceId");

-- CreateIndex
CREATE INDEX "CampaignAssignment_workspaceId_userId_removedAt_idx" ON "CampaignAssignment"("workspaceId", "userId", "removedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignAssignment_campaignId_userId_key" ON "CampaignAssignment"("campaignId", "userId");

-- CreateIndex
CREATE INDEX "Segment_workspaceId_ownerUserId_idx" ON "Segment"("workspaceId", "ownerUserId");

-- CreateIndex
CREATE INDEX "Campaign_workspaceId_ownerUserId_idx" ON "Campaign"("workspaceId", "ownerUserId");

-- AddForeignKey
ALTER TABLE "CompanyProfile" ADD CONSTRAINT "CompanyProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanySendingPolicy" ADD CONSTRAINT "CompanySendingPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyMemberSettings" ADD CONSTRAINT "CompanyMemberSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyMemberSettings" ADD CONSTRAINT "CompanyMemberSettings_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId") REFERENCES "Membership"("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyEntitlementGrant" ADD CONSTRAINT "CompanyEntitlementGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyInvitationTerms" ADD CONSTRAINT "CompanyInvitationTerms_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "Invitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyInvitationTerms" ADD CONSTRAINT "CompanyInvitationTerms_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAssignment" ADD CONSTRAINT "CampaignAssignment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAssignment" ADD CONSTRAINT "CampaignAssignment_campaignId_workspaceId_fkey" FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAssignment" ADD CONSTRAINT "CampaignAssignment_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId") REFERENCES "Membership"("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Allowed values (enforced in the database as well as in the services).
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_visibility_check" CHECK ("visibility" IN ('PRIVATE', 'COMPANY'));
ALTER TABLE "Segment" ADD CONSTRAINT "Segment_visibility_check" CHECK ("visibility" IN ('PRIVATE', 'COMPANY'));
ALTER TABLE "CampaignAssignment" ADD CONSTRAINT "CampaignAssignment_role_check" CHECK ("role" IN ('COLLABORATOR', 'REVIEWER'));
ALTER TABLE "CompanyEntitlementGrant" ADD CONSTRAINT "CompanyEntitlementGrant_source_check" CHECK ("source" IN ('INTERNAL_PREVIEW', 'PLAN'));
ALTER TABLE "CompanyEntitlementGrant" ADD CONSTRAINT "CompanyEntitlementGrant_window_check" CHECK ("expiresAt" > "startsAt");
END
$migration$;
