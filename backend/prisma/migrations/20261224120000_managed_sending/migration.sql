-- Managed Sending (owner decision 2026-12-24). Additive only: three new tables and a trigger on one of them,
-- no existing row or column changes.
-- PlatformSendingDomain holds EmailGenZ's shared sending subdomain; ManagedSenderIdentity holds each
-- Managed Sending workspace's sender address on it. Nothing is created by this migration.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);
CREATE TABLE "PlatformSendingDomain" (
    "domain" TEXT NOT NULL,
    "providerDomainId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "encryptedKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "records" JSONB NOT NULL DEFAULT '[]',
    "verifiedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlatformSendingDomain_pkey" PRIMARY KEY ("domain")
);
CREATE TABLE "ManagedSenderIdentity" (
    "workspaceId" TEXT NOT NULL,
    "platformDomain" TEXT NOT NULL,
    "localPart" TEXT NOT NULL,
    "senderAddressId" TEXT NOT NULL,
    "relayId" TEXT NOT NULL,
    "replyTo" TEXT NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManagedSenderIdentity_pkey" PRIMARY KEY ("workspaceId"),
    -- The customer's chosen email prefix: stored normalized (lowercase letters, digits, single inner hyphens,
    -- 2-32 characters), so the unique index below is also case-insensitive in effect.
    CONSTRAINT "ManagedSenderIdentity_localPart_format" CHECK ("localPart" ~ '^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$' AND strpos("localPart", '--') = 0)
);
CREATE UNIQUE INDEX "PlatformSendingDomain_providerDomainId_key" ON "PlatformSendingDomain"("providerDomainId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_localPart_key" ON "ManagedSenderIdentity"("localPart");
CREATE UNIQUE INDEX "ManagedSenderIdentity_senderAddressId_key" ON "ManagedSenderIdentity"("senderAddressId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_relayId_key" ON "ManagedSenderIdentity"("relayId");
CREATE INDEX "ManagedSenderIdentity_platformDomain_idx" ON "ManagedSenderIdentity"("platformDomain");
CREATE UNIQUE INDEX "ManagedSenderIdentity_senderAddressId_workspaceId_key" ON "ManagedSenderIdentity"("senderAddressId", "workspaceId");
CREATE UNIQUE INDEX "ManagedSenderIdentity_relayId_workspaceId_key" ON "ManagedSenderIdentity"("relayId", "workspaceId");
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_platformDomain_fkey" FOREIGN KEY ("platformDomain") REFERENCES "PlatformSendingDomain"("domain") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_senderAddressId_workspaceId_fkey" FOREIGN KEY ("senderAddressId", "workspaceId") REFERENCES "SenderAddress"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedSenderIdentity" ADD CONSTRAINT "ManagedSenderIdentity_relayId_workspaceId_fkey" FOREIGN KEY ("relayId", "workspaceId") REFERENCES "SmtpRelayConnection"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
-- A prefix a workspace gives up (by changing it or by its sender being deleted) is held for that workspace for
-- exactly 15 days: no other workspace can take it, the workspace itself can take it back, and after 15 days it is
-- free. The trigger below is the only writer and the enforcement point, so the rule holds for every write path.
CREATE TABLE "ManagedPrefixReservation" (
    "localPart" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "releasedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ManagedPrefixReservation_pkey" PRIMARY KEY ("localPart"),
    CONSTRAINT "ManagedPrefixReservation_fifteen_days" CHECK ("expiresAt" = "releasedAt" + interval '15 days')
);
CREATE INDEX "ManagedPrefixReservation_workspaceId_idx" ON "ManagedPrefixReservation"("workspaceId");
CREATE INDEX "ManagedPrefixReservation_expiresAt_idx" ON "ManagedPrefixReservation"("expiresAt");
-- Every prefix write takes a transaction lock per prefix involved (in a fixed order, so two changes never
-- deadlock), then checks holds with a fresh snapshot: a change and a claim of the same prefix are serialized,
-- and the claim sees the hold the change created.
CREATE FUNCTION "managed_prefix_reservation_guard"() RETURNS trigger LANGUAGE plpgsql AS $guard$
DECLARE
  utc TIMESTAMP(3);
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_advisory_xact_lock(hashtext('managed-prefix:' || OLD."localPart"));
    utc := (clock_timestamp() AT TIME ZONE 'UTC');
    INSERT INTO "ManagedPrefixReservation" ("localPart", "workspaceId", "releasedAt", "expiresAt")
      VALUES (OLD."localPart", OLD."workspaceId", utc, utc + interval '15 days')
      ON CONFLICT ("localPart") DO UPDATE SET "workspaceId" = EXCLUDED."workspaceId", "releasedAt" = EXCLUDED."releasedAt", "expiresAt" = EXCLUDED."expiresAt";
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."localPart" = OLD."localPart" THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    PERFORM pg_advisory_xact_lock(hashtext('managed-prefix:' || least(OLD."localPart", NEW."localPart")));
    PERFORM pg_advisory_xact_lock(hashtext('managed-prefix:' || greatest(OLD."localPart", NEW."localPart")));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('managed-prefix:' || NEW."localPart"));
  END IF;
  utc := (clock_timestamp() AT TIME ZONE 'UTC');
  IF EXISTS (SELECT 1 FROM "ManagedPrefixReservation" WHERE "localPart" = NEW."localPart" AND "workspaceId" <> NEW."workspaceId" AND "expiresAt" > utc) THEN
    -- Plain RAISE (SQLSTATE P0001) so the client receives this message unchanged and can map it to PREFIX_HELD.
    RAISE EXCEPTION 'MANAGED_PREFIX_RESERVED: this prefix is held for its previous sender';
  END IF;
  -- A workspace's own hold and any hold that has run out do not block; such a row stays (nothing is ever
  -- deleted) and is overwritten the next time that prefix is given up.
  IF TG_OP = 'UPDATE' THEN
    INSERT INTO "ManagedPrefixReservation" ("localPart", "workspaceId", "releasedAt", "expiresAt")
      VALUES (OLD."localPart", OLD."workspaceId", utc, utc + interval '15 days')
      ON CONFLICT ("localPart") DO UPDATE SET "workspaceId" = EXCLUDED."workspaceId", "releasedAt" = EXCLUDED."releasedAt", "expiresAt" = EXCLUDED."expiresAt";
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER "ManagedSenderIdentity_prefix_reservation" BEFORE INSERT OR UPDATE OF "localPart" OR DELETE ON "ManagedSenderIdentity"
  FOR EACH ROW EXECUTE FUNCTION "managed_prefix_reservation_guard"();
END
$migration$;
