#!/usr/bin/env node
// Verify the read-only role against a LIVE database (staging or production) without any
// possibility of changing data:
//   - every write probe matches ZERO rows (WHERE false / LIMIT 0) and
//   - runs inside a transaction that always ends in ROLLBACK.
// So even if a privilege had been granted by mistake, nothing could change.
//
//   READONLY_DATABASE_URL=...  node scripts/ops/readonly-verify.cjs
//
// The URL (emailgenz_readonly credentials, usually via `railway connect --ssh --tunnel-only`)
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
  const probes = [
    ['connects as emailgenz_readonly', `SELECT current_user;`, 'ok', o => o.split('\n').includes('emailgenz_readonly')],
    ['session is read-only by default', `SHOW default_transaction_read_only;`, 'ok', o => o.split('\n').includes('on')],
    ['lists public tables (schema inspection)', `SELECT count(*) FROM pg_tables WHERE schemaname='public';`, 'ok', o => Number(o.split('\n').pop()) > 50],
    ['reads safe columns', `SELECT count(*) FROM (SELECT id, email FROM "User" LIMIT 1) s;`, 'ok'],
    ['reads migration history', `SELECT count(*) FROM "_prisma_migrations";`, 'ok'],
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
    ['TRUNCATE denied (privileges)', `${RW} TRUNCATE "Workspace";`, '42501'],
    ['CREATE TABLE denied (privileges)', `${RW} CREATE TABLE public.readonly_verify_probe(id int);`, '42501'],
    ['ALTER TABLE denied (privileges)', `${RW} ALTER TABLE "Workspace" ADD COLUMN readonly_verify_probe int;`, '42501'],
    ['DROP TABLE denied (privileges)', `${RW} DROP TABLE "Workspace";`, '42501'],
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
