-- EmailGenZ least-privilege APPLICATION role (PostgreSQL 16+). Idempotent: safe to run repeatedly.
--
-- Run as the database owner (the role that runs migrations, `postgres` on Railway):
--   psql -X -v ON_ERROR_STOP=1 -f backend/scripts/ops/sql/app-role.sql
-- then set the password from an owner session (never on a command line): \password emailgenz_app
--
-- emailgenz_app is what the running application connects as (DATABASE_URL). It can read and
-- write rows in every application table, use the id sequences, and fire the schema's triggers.
-- It cannot change the schema or administer anything:
--   - owns nothing, so it cannot ALTER, DROP or TRUNCATE tables, or create/replace triggers;
--   - no CREATE on the database or schema; not superuser; cannot create roles or databases;
--   - only SELECT on "_prisma_migrations" (the readiness check reads it; migrations write it);
--   - migrations keep running as the owner through a separate connection (MIGRATION_DATABASE_URL).
--
-- New tables created by future migrations (run by the owner) are granted automatically through
-- ALTER DEFAULT PRIVILEGES, so a release that adds a table works without re-running this file.
-- No existing role, table, column or privilege of other roles is changed.

\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'emailgenz_app') THEN
    CREATE ROLE emailgenz_app;
  END IF;
END
$role$;

-- Prisma's default pool is small (2 x CPU + 1); the limit only caps runaway connections.
ALTER ROLE emailgenz_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 60;

DO $grants$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO emailgenz_app', current_database());
  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM emailgenz_app', current_database());
  GRANT USAGE ON SCHEMA public TO emailgenz_app;
  REVOKE CREATE ON SCHEMA public FROM emailgenz_app;

  -- Rows: read and write every table; never TRUNCATE, REFERENCES, TRIGGER or MAINTAIN.
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM emailgenz_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO emailgenz_app;
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON public."_prisma_migrations" FROM emailgenz_app;
  END IF;

  -- Id sequences (BIGSERIAL / autoincrement): nextval needs USAGE; never setval (UPDATE).
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM emailgenz_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO emailgenz_app;

  -- Trigger functions run as the caller (none is SECURITY DEFINER); EXECUTE is needed to fire them.
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO emailgenz_app;

  -- Objects the owner creates later (migrations) get the same row-level grants automatically.
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO emailgenz_app', current_user);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO emailgenz_app', current_user);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO emailgenz_app', current_user);
END
$grants$;

COMMIT;

-- Summary for the operator (no secrets).
SELECT r.rolname, r.rolcanlogin AS can_login, r.rolsuper AS superuser, r.rolcreatedb AS createdb,
       r.rolcreaterole AS createrole, r.rolconnlimit AS connection_limit,
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND has_table_privilege(r.oid, c.oid, 'INSERT')) AS writable_tables
  FROM pg_roles r WHERE r.rolname = 'emailgenz_app';
