-- EmailGenZ: keep emailgenz_readonly in step with schema migrations (PostgreSQL 16+).
-- Idempotent: safe to run repeatedly. Run as the database owner (Railway `postgres`) AFTER
-- readonly-roles.sql:
--   psql -X -v ON_ERROR_STOP=1 -f backend/scripts/ops/sql/readonly-autogrant.sql
--
-- Why an event trigger and not ALTER DEFAULT PRIVILEGES: default privileges are table-wide, so
-- they would expose a future column that holds a secret (a token hash, a credential). This
-- trigger applies the SAME column rule as readonly-roles.sql to each table a DDL command creates
-- or alters:
--   - non-sensitive columns the role cannot read yet get SELECT;
--   - columns whose name looks sensitive lose SELECT (covers a rename to a sensitive name).
-- Only tables in schema public are touched; nothing is granted on any other schema.
--
-- Fail-safe: errors inside the trigger become a WARNING, so a failed grant does not make a
-- migration fail. Exception: a query cancellation (statement_timeout, pg_cancel_backend) is not
-- caught by WHEN OTHERS and still aborts the statement, as it would without the trigger; the
-- trigger only does catalogue lookups and GRANTs on a table the DDL already holds locked, so this
-- is not expected in practice. It runs as the user issuing the DDL (no SECURITY DEFINER): when
-- that user may not grant on the table, it only warns. Re-running readonly-roles.sql remains the
-- full reset.
--
-- Remove with:  DROP EVENT TRIGGER IF EXISTS emailgenz_readonly_autogrant;
--               DROP SCHEMA IF EXISTS emailgenz_ops CASCADE;

\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE SCHEMA IF NOT EXISTS emailgenz_ops;
REVOKE ALL ON SCHEMA emailgenz_ops FROM PUBLIC;

CREATE OR REPLACE FUNCTION emailgenz_ops.readonly_autogrant() RETURNS event_trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  t record;
  grant_cols text;
  revoke_cols text;
  sensitive constant text := '(hash|secret|token|password|ciphertext|encrypted|credential|verifier|private_?key|api_?key|signing_?key|access_?key|^otp|otp$|otp_?code|^pin($|_)|pin$|pin_?code)';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'emailgenz_readonly') THEN
    RETURN;
  END IF;
  FOR t IN
    SELECT DISTINCT c.oid, c.relname
      FROM pg_event_trigger_ddl_commands() d
      JOIN pg_class c ON c.oid = d.objid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE d.classid = 'pg_class'::regclass AND n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
  LOOP
    BEGIN
      SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
               FILTER (WHERE attname !~* sensitive AND NOT has_column_privilege('emailgenz_readonly', t.oid, attnum, 'SELECT')),
             string_agg(quote_ident(attname), ', ' ORDER BY attnum)
               FILTER (WHERE attname ~* sensitive AND has_column_privilege('emailgenz_readonly', t.oid, attnum, 'SELECT'))
        INTO grant_cols, revoke_cols
        FROM pg_attribute WHERE attrelid = t.oid AND attnum > 0 AND NOT attisdropped;
      IF grant_cols IS NOT NULL THEN
        EXECUTE format('GRANT SELECT (%s) ON public.%I TO emailgenz_readonly', grant_cols, t.relname);
      END IF;
      IF revoke_cols IS NOT NULL THEN
        EXECUTE format('REVOKE SELECT (%s) ON public.%I FROM emailgenz_readonly', revoke_cols, t.relname);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'emailgenz_readonly auto-grant skipped for %: %', t.relname, SQLERRM;
    END;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'emailgenz_readonly auto-grant skipped: %', SQLERRM;
END
$fn$;
REVOKE ALL ON FUNCTION emailgenz_ops.readonly_autogrant() FROM PUBLIC;

DROP EVENT TRIGGER IF EXISTS emailgenz_readonly_autogrant;
CREATE EVENT TRIGGER emailgenz_readonly_autogrant ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE', 'CREATE VIEW', 'CREATE MATERIALIZED VIEW')
  EXECUTE FUNCTION emailgenz_ops.readonly_autogrant();

COMMIT;

SELECT evtname, evtevent, evtenabled, evttags FROM pg_event_trigger WHERE evtname = 'emailgenz_readonly_autogrant';
