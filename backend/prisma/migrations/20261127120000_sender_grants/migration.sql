-- Additive: workspace-scoped sender authorization grants. No existing table or row is modified.
-- CreateTable
CREATE TABLE "SenderGrant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "senderAddressId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "senderEmail" TEXT NOT NULL,
    "grantedByUserId" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revokeReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SenderGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SenderGrant_workspaceId_userId_revokedAt_idx" ON "SenderGrant"("workspaceId", "userId", "revokedAt");

-- CreateIndex
CREATE INDEX "SenderGrant_workspaceId_senderAddressId_revokedAt_idx" ON "SenderGrant"("workspaceId", "senderAddressId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SenderGrant_senderAddressId_userId_key" ON "SenderGrant"("senderAddressId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SenderGrant_id_workspaceId_key" ON "SenderGrant"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "SenderGrant" ADD CONSTRAINT "SenderGrant_senderAddressId_workspaceId_fkey" FOREIGN KEY ("senderAddressId", "workspaceId") REFERENCES "SenderAddress"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderGrant" ADD CONSTRAINT "SenderGrant_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId") REFERENCES "Membership"("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Defense in depth: only the two supported grant kinds; revocation fields are set together.
ALTER TABLE "SenderGrant" ADD CONSTRAINT "SenderGrant_kind_check" CHECK ("kind" IN ('PERSONAL', 'SHARED'));
ALTER TABLE "SenderGrant" ADD CONSTRAINT "SenderGrant_revocation_check" CHECK (("revokedAt" IS NULL AND "revokedByUserId" IS NULL) OR ("revokedAt" IS NOT NULL AND "revokedByUserId" IS NOT NULL));
