#!/usr/bin/env node
// Verify the read-only role against a LIVE database (staging or production) without any
// possibility of changing data:
//   - every write probe matches ZERO rows (WHERE false / LIMIT 0) and
//   - runs inside a transaction that always ends in ROLLBACK.
// So even if a privilege had been granted by mistake, nothing could change.
//
//   READONLY_DATABASE_URL=...  node scripts/ops/readonly-verify.cjs
//
// The URL (emailgenz_readonly credentials, through the OpenSSH tunnel in docs/operations/readonly-database-access.md;
// never `railway connect`, which prints the postgres password)
// is read from the environment, never printed. Exit 0 only if every check passes.
'use strict';
const cp = require('node:child_process');
const { exe, cleanEnv, makeRedactor } = require('./pg-local.cjs');

function env(raw) {
  let u; try { u = new URL(raw || ''); } catch { throw Error('READONLY_DATABASE_URL is missing or not a URL'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return {
    password: decodeURIComponent(u.password || ''), user: decodeURIComponent(u.username),
    pg: { PGHOST: u.hostname.replace(/^\[|\]$/g, ''), PGPORT: u.port || '5432', PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password || ''), PGSSLMODE: u.searchParams.get('sslmode') || (loopback ? 'prefer' : 'require'), PGAPPNAME: 'emailgenz-readonly-verify', PGCONNECT_TIMEOUT: '15' },
  };
}

function run(c, body) {
  // Always ROLLBACK; ON_ERROR_STOP stops at the first error so ROLLBACK is implicit on exit.
  const r = cp.spawnSync(exe('psql'), ['-X', '-w', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate'], { input: `BEGIN;\n${body}\nROLLBACK;\n`, env: cleanEnv(c.pg), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const code = (String(r.stderr).match(/ERROR:\s+([0-9A-Z]{5})/) || [])[1] || (r.status === 0 ? 'ok' : 'error');
  return { code, stdout: String(r.stdout || '').replace(/\r/g, '').trim() };
}

function main() {
  const c = env(process.env.READONLY_DATABASE_URL);
  const redact = makeRedactor([c.password]);
  if (c.user !== 'emailgenz_readonly') throw Error('Use the emailgenz_readonly credentials for this check');
  const RW = 'SET LOCAL transaction_read_only = off;';
  const SENSITIVE = '(hash|secret|token|password|ciphertext|encrypted|credential|verifier|private_?key|api_?key|signing_?key|access_?key|^otp|otp$|otp_?code|^pin($|_)|pin$|pin_?code)'; // same rule as sql/readonly-roles.sql
  const probes = [
    ['connects as emailgenz_readonly', `SELECT current_user;`, 'ok', o => o.split('\n').includes('emailgenz_readonly')],
    ['session is read-only by default', `SHOW default_transaction_read_only;`, 'ok', o => o.split('\n').includes('on')],
    ['lists public tables (schema inspection)', `SELECT count(*) FROM pg_tables WHERE schemaname='public';`, 'ok', o => Number(o.split('\n').pop()) > 50],
    ['reads safe columns', `SELECT count(*) FROM (SELECT id, email FROM "User" LIMIT 1) s;`, 'ok'],
    ['reads migration history', `SELECT count(*) FROM "_prisma_migrations";`, 'ok'],
    ['reads company tables', `SELECT (SELECT count(*) FROM "CompanyProfile") + (SELECT count(*) FROM "CompanySendingPolicy") + (SELECT count(*) FROM "CompanyMemberSettings") + (SELECT count(*) FROM "CompanyEntitlementGrant") + (SELECT count(*) FROM "CompanyContactUseGrant") + (SELECT count(*) FROM "CompanyContactLock") + (SELECT count(*) FROM "CompanyContactLockItem") + (SELECT count(*) FROM "CompanyInvitationTerms") + (SELECT count(*) FROM "CampaignAssignment") >= 0;`, 'ok', o => o.split('\n').pop() === 't'],
    ['reads company columns on shared tables', `SELECT count(*) FROM (SELECT w.kind, c."ownerKey", s."ownerUserId", s.visibility, cp."ownerUserId", cp.visibility, x."addedBy" FROM "Workspace" w, "Contact" c, "Segment" s, "Campaign" cp, "Suppression" x LIMIT 0) q;`, 'ok'],
    ['joins company data (membership, lists, campaign-use grants)', `SELECT count(*) FROM "Workspace" w JOIN "Membership" m ON m."workspaceId" = w.id LEFT JOIN "Segment" s ON s."workspaceId" = w.id LEFT JOIN "CompanyContactUseGrant" g ON g."segmentId" = s.id WHERE w.kind = 'COMPANY';`, 'ok'],
    ['every non-sensitive public column is readable', `SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND a.attnum > 0 AND NOT a.attisdropped AND a.attname !~* '${SENSITIVE}' AND NOT has_column_privilege(c.oid, a.attnum, 'SELECT');`, 'ok', o => o.split('\n').pop() === '0'],
    ['no sensitive-named column is readable', `SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND a.attnum > 0 AND NOT a.attisdropped AND a.attname ~* '${SENSITIVE}' AND has_column_privilege(c.oid, a.attnum, 'SELECT');`, 'ok', o => o.split('\n').pop() === '0'],
    ['no table-level or sequence privilege beyond column SELECT', `SELECT (SELECT count(*) FROM information_schema.table_privileges WHERE grantee = current_user) + (SELECT count(*) FROM information_schema.usage_privileges WHERE grantee = current_user AND object_type = 'SEQUENCE');`, 'ok', o => o.split('\n').pop() === '0'],
    ['no function privilege granted to the role (routine_privileges)', `SELECT count(*) FROM information_schema.routine_privileges WHERE grantee = current_user;`, 'ok', o => o.split('\n').pop() === '0'],
    // Trigger functions keep PostgreSQL's default PUBLIC EXECUTE but cannot be called directly; any other
    // function the role could execute (e.g. a future SECURITY DEFINER helper) must be reviewed first.
    ['no callable (non-trigger) function in schemas public or emailgenz_ops', `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'emailgenz_ops') AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype) AND has_function_privilege(p.oid, 'EXECUTE');`, 'ok', o => o.split('\n').pop() === '0'],
    ['cannot read password hashes', `SELECT "passwordHash" FROM "User" LIMIT 0;`, '42501'],
    ['cannot read MFA secrets', `SELECT "mfaSecret" FROM "User" LIMIT 0;`, '42501'],
    ['cannot read session tokens', `SELECT "tokenHash" FROM "AuthSession" LIMIT 0;`, '42501'],
    ['cannot read SMTP credentials', `SELECT credentials FROM "SmtpRelayConnection" LIMIT 0;`, '42501'],
    ['cannot read Google tokens', `SELECT "encryptedTokens" FROM "GoogleEmailConnection" LIMIT 0;`, '42501'],
    ['INSERT denied (read-only)', `INSERT INTO "Workspace"(id,name,slug) SELECT 'x','x','x' WHERE false;`, '25006'],
    ['UPDATE denied (read-only)', `UPDATE "Workspace" SET name = name WHERE false;`, '25006'],
    ['DELETE denied (read-only)', `DELETE FROM "Workspace" WHERE false;`, '25006'],
    ['CREATE TABLE denied (read-only)', `CREATE TABLE public.readonly_verify_probe(id int);`, '25006'],
    ['INSERT denied (privileges)', `${RW} INSERT INTO "Workspace"(id,name,slug) SELECT 'x','x','x' WHERE false;`, '42501'],
    ['UPDATE denied (privileges)', `${RW} UPDATE "Workspace" SET name = name WHERE false;`, '42501'],
    ['DELETE denied (privileges)', `${RW} DELETE FROM "Workspace" WHERE false;`, '42501'],
    ['TRUNCATE denied (read-only)', `TRUNCATE "Workspace";`, '25006'],
    ['TRUNCATE denied (privileges)', `${RW} TRUNCATE "Workspace";`, '42501'],
    ['CREATE TABLE denied (privileges)', `${RW} CREATE TABLE public.readonly_verify_probe(id int);`, '42501'],
    ['ALTER TABLE denied (privileges)', `${RW} ALTER TABLE "Workspace" ADD COLUMN readonly_verify_probe int;`, '42501'],
    ['DROP TABLE denied (privileges)', `${RW} DROP TABLE "Workspace";`, '42501'],
    ['CREATE SCHEMA denied (privileges)', `${RW} CREATE SCHEMA readonly_verify_probe;`, '42501'],
    // GRANT without grant option only warns ("no privileges were granted"), so check the outcome.
    ['GRANT to itself has no effect (no privilege escalation)', `${RW} DO $$ BEGIN EXECUTE 'GRANT INSERT, UPDATE, DELETE ON "Workspace" TO emailgenz_readonly'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$; SELECT has_table_privilege('"Workspace"', 'INSERT') OR has_table_privilege('"Workspace"', 'UPDATE') OR has_table_privilege('"Workspace"', 'DELETE');`, 'ok', o => o.split('\n').pop() === 'f'],
    ['SET ROLE to the database owner denied (no privilege escalation)', `DO $$ BEGIN EXECUTE format('SET ROLE %I', (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database())); END $$;`, '42501'],
  ];
  let failed = 0;
  for (const [name, body, want, check] of probes) {
    const r = run(c, body);
    const ok = r.code === want && (!check || check(r.stdout));
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` (expected ${want}, got ${redact(r.code)})`}`);
  }
  console.log(`\n${failed ? 'NOT VERIFIED' : 'VERIFIED'}: ${probes.length - failed}/${probes.length} checks passed; every probe ran in a rolled-back transaction`);
  return failed ? 1 : 0;
}

try { process.exitCode = main(); } catch (e) { console.error('ERROR ' + e.message); process.exitCode = 2; }
