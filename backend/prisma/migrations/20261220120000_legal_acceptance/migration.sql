-- Legal acceptance (Terms, Privacy, Refund & Cancellation, Acceptable Use, Cookies). Additive only.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.
-- Existing users keep NULL and are asked to accept the current version the next time they sign in.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

ALTER TABLE "User" ADD COLUMN "legalVersion" TEXT;
ALTER TABLE "User" ADD COLUMN "legalAcceptedAt" TIMESTAMP(3);

CREATE TYPE "LegalAcceptanceContext" AS ENUM ('REGISTRATION', 'CHECKOUT', 'UPDATED_TERMS');

CREATE TABLE "LegalAcceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "context" "LegalAcceptanceContext" NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LegalAcceptance_userId_acceptedAt_idx" ON "LegalAcceptance"("userId", "acceptedAt");
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END
$migration$;
