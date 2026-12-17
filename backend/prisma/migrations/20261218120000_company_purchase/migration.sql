-- Company & Team purchase journey. Additive only: no table, column or row is deleted.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

-- Stripe mode of each subscription. Existing rows are test-mode rows (no live key has ever been configured).
ALTER TABLE "Subscription" ADD COLUMN "livemode" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "CompanyPurchaseStatus" AS ENUM ('PENDING', 'ACTIVATED');

-- A Company plan bought before the company exists: the purchaser becomes Owner only once the plan is paid.
CREATE TABLE "CompanyPurchase" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaserUserId" TEXT NOT NULL,
    "product" "BillingProduct" NOT NULL,
    "status" "CompanyPurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    CONSTRAINT "CompanyPurchase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CompanyPurchase_workspaceId_key" ON "CompanyPurchase"("workspaceId");
CREATE INDEX "CompanyPurchase_purchaserUserId_status_idx" ON "CompanyPurchase"("purchaserUserId", "status");
ALTER TABLE "CompanyPurchase" ADD CONSTRAINT "CompanyPurchase_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyPurchase" ADD CONSTRAINT "CompanyPurchase_purchaserUserId_fkey" FOREIGN KEY ("purchaserUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END
$migration$;
