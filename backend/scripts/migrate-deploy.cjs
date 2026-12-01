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

function main() {
  const p = plan();
  if (p.error) { console.error(`migrate-deploy: ${p.error}`); return 1; }
  console.log(`migrate-deploy: running prisma migrate deploy using ${p.source} (role ${p.user})`);
  const env = { ...process.env, DATABASE_URL: p.url };
  let prismaCli = null;
  try { prismaCli = require.resolve('prisma/build/index.js'); } catch { /* not installed locally */ }
  // Same behaviour as the previous pre-deploy command when the CLI is not in node_modules.
  const r = prismaCli
    ? spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], { stdio: 'inherit', env })
    : spawnSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.error) { console.error(`migrate-deploy: could not start prisma (${r.error.code || 'error'})`); return 1; }
  return r.status ?? 1;
}

if (require.main === module) process.exitCode = main();
module.exports = { plan, APP_ROLE };
