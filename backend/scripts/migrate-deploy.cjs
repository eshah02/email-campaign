#!/usr/bin/env node
// Pre-deploy migration entry point: `node scripts/migrate-deploy.cjs` (Railway pre-deploy command).
//
// Migrations need the schema owner; the running application does not. When
// MIGRATION_DATABASE_URL is set, `prisma migrate deploy` runs with it; the application keeps its
// least-privilege DATABASE_URL. Without MIGRATION_DATABASE_URL it uses DATABASE_URL, exactly as
// `npx prisma migrate deploy` did, so environments that have not been split keep working.
//
// Refuses to run migrations as the least-privilege application role, which would fail half-way
// on the first DDL statement. Connection strings are never printed.
'use strict';
const { spawnSync } = require('node:child_process');

const APP_ROLE = 'emailgenz_app';

function plan(env = process.env) {
  const source = env.MIGRATION_DATABASE_URL ? 'MIGRATION_DATABASE_URL' : 'DATABASE_URL';
  const url = env[source];
  if (!url) return { error: 'No database connection configured (MIGRATION_DATABASE_URL or DATABASE_URL)' };
  let user;
  try { user = decodeURIComponent(new URL(url).username); } catch { return { error: `${source} is not a valid connection URL` }; }
  if (user === APP_ROLE) return { error: `Migrations cannot run as ${APP_ROLE}; set MIGRATION_DATABASE_URL to the schema owner's connection` };
  return { source, user, url };
}

// D7: company migrations run in one transaction with SET LOCAL lock_timeout = '5s'. When a lock is not
// granted in time PostgreSQL cancels the statement (SQLSTATE 55P03), the whole migration rolls back,
// Prisma records it as failed and the deploy stops; the previous deployment keeps serving.
function classifyFailure(output) {
  const text = String(output || '');
  const migration = (text.match(/Migration name:\s*([0-9]{14}_[A-Za-z0-9_]+)/) || text.match(/The `([0-9]{14}_[A-Za-z0-9_]+)` migration[^\n]*failed/) || [])[1] || null;
  if (/\b55P03\b|lock timeout/i.test(text)) return { kind: 'LOCK_TIMEOUT', migration };
  if (/\bP3009\b|found failed migrations in the target database/i.test(text)) return { kind: 'FAILED_MIGRATION_RECORDED', migration };
  return { kind: 'OTHER', migration };
}

function guidance({ kind, migration }) {
  const name = migration || '<migration name>';
  if (kind === 'LOCK_TIMEOUT') return [
    `migrate-deploy: FAILED (LOCK_TIMEOUT) migration=${name}`,
    'migrate-deploy: a table lock was not granted within 5 seconds. The migration stopped and its transaction rolled back: none of its changes were applied. The previous deployment keeps serving.',
    'migrate-deploy: do NOT retry blindly. 1) Find the long-running query or open transaction holding the lock (pg_stat_activity, pg_locks). 2) With approval, mark the attempt rolled back: npx prisma migrate resolve --rolled-back ' + name + '. 3) Redeploy in a quiet window.',
  ];
  if (kind === 'FAILED_MIGRATION_RECORDED') return [
    `migrate-deploy: FAILED (FAILED_MIGRATION_RECORDED) migration=${name}`,
    'migrate-deploy: an earlier attempt of this migration is recorded as failed, so Prisma refuses to continue. Confirm that none of its changes are present, then (with approval) run: npx prisma migrate resolve --rolled-back ' + name + ', fix the cause and redeploy.',
  ];
  return [`migrate-deploy: FAILED${migration ? ' migration=' + migration : ''}; see the Prisma output above. Do not retry blindly.`];
}

function main() {
  const p = plan();
  if (p.error) { console.error(`migrate-deploy: ${p.error}`); return 1; }
  console.log(`migrate-deploy: running prisma migrate deploy using ${p.source} (role ${p.user})`);
  const env = { ...process.env, DATABASE_URL: p.url };
  let prismaCli = null;
  try { prismaCli = require.resolve('prisma/build/index.js'); } catch { /* not installed locally */ }
  // Same behaviour as the previous pre-deploy command when the CLI is not in node_modules.
  // Output is captured so a failure can be classified, then printed unchanged.
  const opts = { env, encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 };
  const r = prismaCli
    ? spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], opts)
    : spawnSync('npx', ['prisma', 'migrate', 'deploy'], { ...opts, shell: process.platform === 'win32' });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.error) { console.error(`migrate-deploy: could not start prisma (${r.error.code || 'error'})`); return 1; }
  const status = r.status ?? 1;
  if (status !== 0) for (const line of guidance(classifyFailure(`${r.stdout || ''}\n${r.stderr || ''}`))) console.error(line);
  return status;
}

if (require.main === module) process.exitCode = main();
module.exports = { plan, APP_ROLE, classifyFailure, guidance };
