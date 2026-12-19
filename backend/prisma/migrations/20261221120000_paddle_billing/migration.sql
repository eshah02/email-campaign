-- Paddle Billing. Additive only: no table, column or row is deleted. Stripe columns stay (unused) until a later,
-- separately approved clean-up; existing Subscription rows become provider STRIPE and no longer grant access.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

CREATE TYPE "BillingProvider" AS ENUM ('STRIPE', 'PADDLE');

CREATE TYPE "BillingCheckoutStatus" AS ENUM ('OPEN', 'COMPLETED', 'CANCELED');

ALTER TABLE "Subscription" ADD COLUMN     "nextBilledAt" TIMESTAMP(3),
ADD COLUMN     "provider" "BillingProvider" NOT NULL DEFAULT 'STRIPE',
ADD COLUMN     "providerPriceId" TEXT;

ALTER TABLE "BillingAuditEvent" ADD COLUMN     "providerEventId" TEXT;

CREATE TABLE "PaddleCustomer" (
    "userId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "paddleCustomerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaddleCustomer_pkey" PRIMARY KEY ("userId","environment")
);

CREATE TABLE "BillingCheckout" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purchaserUserId" TEXT NOT NULL,
    "product" "BillingProduct" NOT NULL,
    "priceId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "status" "BillingCheckoutStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingCheckout_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BillingNotification" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "transactionId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "failedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,

    CONSTRAINT "BillingNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaddleCustomer_environment_paddleCustomerId_key" ON "PaddleCustomer"("environment", "paddleCustomerId");

CREATE UNIQUE INDEX "BillingCheckout_transactionId_key" ON "BillingCheckout"("transactionId");

CREATE UNIQUE INDEX "BillingCheckout_subscriptionId_key" ON "BillingCheckout"("subscriptionId");

CREATE INDEX "BillingCheckout_workspaceId_status_createdAt_idx" ON "BillingCheckout"("workspaceId", "status", "createdAt");

CREATE INDEX "BillingNotification_processedAt_failedAt_nextAttemptAt_idx" ON "BillingNotification"("processedAt", "failedAt", "nextAttemptAt");

ALTER TABLE "PaddleCustomer" ADD CONSTRAINT "PaddleCustomer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BillingCheckout" ADD CONSTRAINT "BillingCheckout_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

END
$migration$;
