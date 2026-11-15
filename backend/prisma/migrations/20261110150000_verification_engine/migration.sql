-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "VerificationStatus" ADD VALUE 'VALID';
ALTER TYPE "VerificationStatus" ADD VALUE 'INVALID';
ALTER TYPE "VerificationStatus" ADD VALUE 'ERROR';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "verificationEvidence" JSONB,
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "VerificationJob" ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "depth" TEXT NOT NULL DEFAULT 'basic',
ADD COLUMN     "duplicates" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "errors" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "invalid" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "risky" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sourceType" TEXT NOT NULL DEFAULT 'upload',
ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "unknown" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "valid" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "EmailRecord" ADD COLUMN     "catchAllStatus" TEXT NOT NULL DEFAULT 'NOT_TESTED',
ADD COLUMN     "confidence" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "contactId" TEXT,
ADD COLUMN     "contactWorkspaceId" TEXT,
ADD COLUMN     "domain" TEXT,
ADD COLUMN     "domainExists" BOOLEAN,
ADD COLUMN     "evidence" JSONB,
ADD COLUMN     "isDisposable" BOOLEAN,
ADD COLUMN     "isRoleBased" BOOLEAN,
ADD COLUMN     "leaseToken" TEXT,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "mxFound" BOOLEAN,
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "normalizedEmail" TEXT,
ADD COLUMN     "nullMx" BOOLEAN,
ADD COLUMN     "reasonCode" TEXT,
ADD COLUMN     "smtpAccepted" BOOLEAN,
ADD COLUMN     "smtpChecked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "smtpEnhancedCode" TEXT,
ADD COLUMN     "smtpState" TEXT NOT NULL DEFAULT 'NOT_CHECKED',
ADD COLUMN     "state" TEXT NOT NULL DEFAULT 'queued',
ADD COLUMN     "syntaxValid" BOOLEAN,
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "VerificationAttempt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "mxHost" TEXT,
    "smtpCode" INTEGER,
    "enhancedCode" TEXT,
    "errorType" TEXT,
    "duration" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DomainVerificationCache" (
    "domain" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DomainVerificationCache_pkey" PRIMARY KEY ("domain")
);

-- CreateTable
CREATE TABLE "VerificationSetting" (
    "workspaceId" TEXT NOT NULL,
    "smtpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "catchAllEvidence" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerificationSetting_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "SmtpLease" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "mxHost" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmtpLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationDestination" (
    "key" TEXT NOT NULL,
    "nextStartAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cooldownUntil" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "policyBlocked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "VerificationDestination_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "VerificationAttempt_workspaceId_recordId_idx" ON "VerificationAttempt"("workspaceId", "recordId");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationAttempt_recordId_attempt_key" ON "VerificationAttempt"("recordId", "attempt");

-- CreateIndex
CREATE INDEX "SmtpLease_expiresAt_idx" ON "SmtpLease"("expiresAt");

-- CreateIndex
CREATE INDEX "Contact_workspaceId_verificationStatus_verifiedAt_idx" ON "Contact"("workspaceId", "verificationStatus", "verifiedAt");

-- CreateIndex
CREATE INDEX "EmailRecord_state_nextAttemptAt_leaseUntil_idx" ON "EmailRecord"("state", "nextAttemptAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "EmailRecord_workspaceId_jobId_state_idx" ON "EmailRecord"("workspaceId", "jobId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "EmailRecord_id_workspaceId_key" ON "EmailRecord"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "VerificationJob" ADD CONSTRAINT "VerificationJob_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailRecord" ADD CONSTRAINT "EmailRecord_contactId_contactWorkspaceId_fkey" FOREIGN KEY ("contactId", "contactWorkspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationAttempt" ADD CONSTRAINT "VerificationAttempt_recordId_workspaceId_fkey" FOREIGN KEY ("recordId", "workspaceId") REFERENCES "EmailRecord"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationSetting" ADD CONSTRAINT "VerificationSetting_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailRecord" ADD CONSTRAINT "EmailRecord_contact_workspace_check" CHECK ("contactWorkspaceId" IS NULL OR "contactWorkspaceId" = "workspaceId");
