-- Billing core (PR1). Additive only: no table, column or row is deleted.
-- D7: the whole migration is ONE statement (a DO block), so it is atomic however it is sent. The lock
-- timeout is local to this statement's transaction: if a table lock is not granted within 5 seconds the
-- migration stops and rolls back, and nothing is applied.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

-- New product enum.
CREATE TYPE "BillingProduct" AS ENUM ('GOOGLE', 'DOMAIN', 'MANAGED', 'COMPANY_STANDARD', 'COMPANY_UNLIMITED');

-- Subscription: one Stripe customer may hold several subscriptions, so the customer id is no longer unique.
-- Dropping the unique index keeps every value. planId becomes optional (Stripe subscriptions have no legacy plan).
DROP INDEX "Subscription_billingCustomerId_key";
ALTER TABLE "Subscription" ALTER COLUMN "planId" DROP NOT NULL;
ALTER TABLE "Subscription"
  ADD COLUMN "product" "BillingProduct",
  ADD COLUMN "stripePriceId" TEXT,
  ADD COLUMN "providerStatus" TEXT,
  ADD COLUMN "cancelAt" TIMESTAMP(3),
  ADD COLUMN "canceledAt" TIMESTAMP(3),
  ADD COLUMN "endedAt" TIMESTAMP(3),
  ADD COLUMN "latestInvoiceStatus" TEXT,
  ADD COLUMN "purchasedByUserId" TEXT,
  ADD COLUMN "syncedAt" TIMESTAMP(3);
CREATE INDEX "Subscription_workspaceId_product_status_idx" ON "Subscription"("workspaceId", "product", "status");
CREATE INDEX "Subscription_billingCustomerId_idx" ON "Subscription"("billingCustomerId");

-- One Stripe customer per workspace.
CREATE TABLE "BillingCustomer" (
    "workspaceId" TEXT NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BillingCustomer_pkey" PRIMARY KEY ("workspaceId")
);
CREATE UNIQUE INDEX "BillingCustomer_stripeCustomerId_key" ON "BillingCustomer"("stripeCustomerId");
ALTER TABLE "BillingCustomer" ADD CONSTRAINT "BillingCustomer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only billing history.
CREATE TABLE "BillingAuditEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "actorUserId" TEXT,
    "action" TEXT NOT NULL,
    "stripeEventId" TEXT,
    "subscriptionId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BillingAuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BillingAuditEvent_workspaceId_createdAt_idx" ON "BillingAuditEvent"("workspaceId", "createdAt");
CREATE INDEX "BillingAuditEvent_stripeEventId_idx" ON "BillingAuditEvent"("stripeEventId");
END
$migration$;
