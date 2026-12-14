-- EmailGenZ read-only database roles (PostgreSQL 16+). Idempotent: safe to run repeatedly.
--
-- Run as the database owner (the Railway `postgres` user) with psql:
--   psql -X -v ON_ERROR_STOP=1 -f backend/scripts/ops/sql/readonly-roles.sql
-- then, still in an owner session, set passwords interactively (never on a command line):
--   \password emailgenz_readonly
--   \password emailgenz_backup
-- Until a password is set neither role can log in (password authentication only).
--
-- Deliberately no ALTER DEFAULT PRIVILEGES: they are table-wide, so a new column holding a
-- secret would be exposed automatically. Instead, readonly-autogrant.sql installs an event
-- trigger that applies the same column rule to every table a migration creates or alters.
-- Run that file once after this one. Re-running this file is still the full reset (it also
-- removes grants on dropped or renamed columns); do it after any manual schema change.
--
-- emailgenz_readonly  people inspecting production. SELECT on every public table, EXCEPT
--                     columns holding password hashes, tokens, secrets or encrypted
--                     credentials. Read-only transactions by default, short timeouts.
-- emailgenz_backup    pg_dump only. pg_read_all_data (reads everything, writes nothing).
--
-- Neither role can INSERT, UPDATE, DELETE, TRUNCATE, create, alter or drop anything: they
-- hold no such privileges, and default_transaction_read_only is a second, independent layer.
-- No existing role, table, column or privilege of the application is changed.

\set ON_ERROR_STOP on
BEGIN;
-- GRANT briefly locks each table. Never queue behind a long lock: a queued GRANT would make
-- the application's own queries on that table wait behind it. Fail fast and retry instead.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'emailgenz_readonly') THEN
    CREATE ROLE emailgenz_readonly;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'emailgenz_backup') THEN
    CREATE ROLE emailgenz_backup;
  END IF;
END
$roles$;

ALTER ROLE emailgenz_readonly WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 3;
ALTER ROLE emailgenz_readonly SET default_transaction_read_only = on;
ALTER ROLE emailgenz_readonly SET statement_timeout = '30s';
ALTER ROLE emailgenz_readonly SET lock_timeout = '1s';
ALTER ROLE emailgenz_readonly SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE emailgenz_readonly SET idle_session_timeout = '15min';

ALTER ROLE emailgenz_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT 2;
ALTER ROLE emailgenz_backup SET default_transaction_read_only = on;
ALTER ROLE emailgenz_backup SET lock_timeout = '5s';
ALTER ROLE emailgenz_backup SET idle_in_transaction_session_timeout = '30min';
GRANT pg_read_all_data TO emailgenz_backup WITH INHERIT TRUE;

DO $grants$
DECLARE
  t record;
  cols text;
  hidden text;
  -- Column names treated as secrets. Keep IDENTICAL in sql/readonly-autogrant.sql,
  -- readonly-verify.cjs and readonly-role-drill.cjs (the drill checks this). Targeted on purpose:
  -- a bare 'key' would hide business columns such as Contact.ownerKey or idempotencyKey, and a
  -- bare 'pin'/'otp' would hide 'mapping' or 'footprint'.
  sensitive constant text := '(hash|secret|token|password|ciphertext|encrypted|credential|verifier|private_?key|api_?key|signing_?key|access_?key|^otp|otp$|otp_?code|^pin($|_)|pin$|pin_?code)';
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO emailgenz_readonly, emailgenz_backup', current_database());
  GRANT USAGE ON SCHEMA public TO emailgenz_readonly;

  -- Start from nothing on every run (also removes grants on dropped/renamed columns).
  -- Revoking a table privilege also revokes the matching column privileges.
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM emailgenz_readonly;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM emailgenz_readonly;
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM emailgenz_readonly;

  FOR t IN
    SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') ORDER BY c.relname
  LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FILTER (WHERE attname !~* sensitive),
           string_agg(attname, ', ' ORDER BY attnum) FILTER (WHERE attname ~* sensitive)
      INTO cols, hidden
      FROM pg_attribute WHERE attrelid = t.oid AND attnum > 0 AND NOT attisdropped;
    IF cols IS NOT NULL THEN
      EXECUTE format('GRANT SELECT (%s) ON public.%I TO emailgenz_readonly', cols, t.relname);
    END IF;
    IF hidden IS NOT NULL THEN
      RAISE NOTICE 'emailgenz_readonly: % hides %', t.relname, hidden;
    END IF;
  END LOOP;
END
$grants$;

COMMIT;

-- Summary for the operator (no secrets).
SELECT r.rolname, r.rolcanlogin AS can_login,
       r.rolconnlimit AS connection_limit, r.rolsuper AS superuser, r.rolconfig AS settings
  FROM pg_roles r WHERE r.rolname IN ('emailgenz_readonly', 'emailgenz_backup') ORDER BY 1;
