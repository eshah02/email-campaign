-- REVIEW REQUIRED: pending separate local/production migration approval.
-- Three empty tables only; existing data and credentials are unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- CreateTable
CREATE TABLE "AuthMailEnvelope" (
    "jobId" TEXT NOT NULL,
    "payloadCiphertext" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "providerMessageId" TEXT,

    CONSTRAINT "AuthMailEnvelope_pkey" PRIMARY KEY ("jobId")
);

-- CreateTable
CREATE TABLE "AuthPasswordHistory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthPasswordHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceAuthPolicy" (
    "workspaceId" TEXT NOT NULL,
    "requireMfa" BOOLEAN NOT NULL DEFAULT false,
    "enforceAfter" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceAuthPolicy_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateIndex
CREATE INDEX "AuthPasswordHistory_userId_createdAt_idx" ON "AuthPasswordHistory"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "AuthMailEnvelope" ADD CONSTRAINT "AuthMailEnvelope_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AuthMail"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthPasswordHistory" ADD CONSTRAINT "AuthPasswordHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceAuthPolicy" ADD CONSTRAINT "WorkspaceAuthPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
