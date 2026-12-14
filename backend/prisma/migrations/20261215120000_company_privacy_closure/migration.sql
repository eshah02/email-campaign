-- D-C6-A and D-C7 (2026-12-13): nullable columns only. No table is rewritten, no row is changed, no index is
-- built, and no existing access is granted: every new column starts NULL, which means "unknown / not resolved".
--   "Suppression"."addedBy": the company member who typed a manual do-not-email entry (D-C7). Existing rows stay
--     NULL, so they are shown only to members who hold a contact with that address (never wider than today).
--   "CompanyContactLockItem": per-record outcome of a release or a duplicate resolution (D-C6-A).
--   "CompanyContactLock": who resolved the duplicate addresses kept after a release, when, and the counts.
-- Forward-only. Reverting means dropping these columns (the information they hold is then lost; the
-- suppression entries themselves are unaffected).
--
-- One statement (a DO block), atomic however it is sent; local 5 s lock timeout. ADD COLUMN without a default
-- only changes the catalog, but it needs a brief ACCESS EXCLUSIVE lock on "Suppression": with the timeout a busy
-- table makes the migration fail fast (and change nothing) instead of queueing every query behind it.
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

ALTER TABLE "Suppression" ADD COLUMN "addedBy" TEXT;

ALTER TABLE "CompanyContactLockItem" ADD COLUMN "outcome" TEXT;
ALTER TABLE "CompanyContactLockItem" ADD COLUMN "mergedInto" TEXT;
ALTER TABLE "CompanyContactLockItem" ADD COLUMN "resolvedAt" TIMESTAMP(3);

ALTER TABLE "CompanyContactLock" ADD COLUMN "duplicatesResolvedBy" TEXT;
ALTER TABLE "CompanyContactLock" ADD COLUMN "duplicatesResolvedAt" TIMESTAMP(3);
ALTER TABLE "CompanyContactLock" ADD COLUMN "resolvedContacts" INTEGER;
ALTER TABLE "CompanyContactLock" ADD COLUMN "mergedContacts" INTEGER;
END
$migration$;
