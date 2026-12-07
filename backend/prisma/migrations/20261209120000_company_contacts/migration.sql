-- Company Campaign Sending (Phase A completion): private contacts per company member.
-- Additive for existing data: every existing contact gets ownerKey = '' (the individual
-- workspace's shared contact base), so the new unique key (workspace, email, ownerKey)
-- accepts exactly the rows the old key (workspace, email) accepted. Only COMPANY workspaces
-- write a non-empty ownerKey (the owning member's user id), which lets two employees of the
-- same company keep the same address privately.
-- The old unique index is replaced, not removed: it is a strict subset of the new one while
-- every ownerKey is ''. No row is updated or deleted.

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "ownerKey" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "CompanySendingPolicy" ADD COLUMN     "personContactLimit" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Contact_workspaceId_normalizedEmail_ownerKey_key" ON "Contact"("workspaceId", "normalizedEmail", "ownerKey");

-- CreateIndex
CREATE INDEX "Contact_workspaceId_ownerKey_createdAt_idx" ON "Contact"("workspaceId", "ownerKey", "createdAt");

-- DropIndex
DROP INDEX "Contact_workspaceId_normalizedEmail_key";
