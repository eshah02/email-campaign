#!/usr/bin/env node
// D6: create verified test accounts in the STAGING database (moderators and usability participants),
// because staging sends no account email and sign-up therefore cannot complete (blocker B8).
//
//   node scripts/ops/staging-seed-accounts.cjs --project <railway project id> \
//     --staging-db-service <staging Postgres service> --production-db-service <production Postgres service> \
//     --accounts accounts.json --out <new file OUTSIDE the repository> [--dry-run]
//     [--staging staging] [--production production] [--service email-campaign] [--staging-service email-campaign-staging]
//
// accounts.json: [{ "email": "moderator1@test-domain.example", "name": "Moderator 1" }, ...] (at most 20).
// Use only mailboxes the moderator controls; never real customer addresses.
//
// Safety:
// - The target connection string is read from the STAGING environment's Postgres service via the
//   Railway CLI, into memory only. It is never accepted on the command line and never printed.
// - Refused if the staging environment name looks like production, if the target matches any
//   production database (host, port and database, or password), if the database is missing any of the
//   repository's migrations, or if it already holds more than MAX_EXISTING_USERS accounts.
// - Only creates users. An existing account is never changed (no password reset, no verification).
// - Passwords are random, written only to --out (new file, owner-only, outside the repository) and
//   never printed. Each creation is recorded as an AuthSecurityEvent and a PlatformAuditEvent.
//
// Tests and drills: --target-file / --staging-file / --production-file replace the Railway reads.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const MAX_ACCOUNTS = 20;
const MAX_EXISTING_USERS = 50;
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations');

const productionLike = name => /^production/i.test(String(name || '').trim());

function identity(url) {
  try {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) return null;
    return { key: `${u.hostname.toLowerCase()}:${u.port || '5432'}/${decodeURIComponent(u.pathname.slice(1))}`, password: decodeURIComponent(u.password || '') };
  } catch { return null; }
}

/** Pure decision: which URL may be seeded. Never returns or prints production values. */
function checkTarget({ stagingName, productionName, target, stagingVars = {}, productionVars = [] }) {
  if (!stagingName || productionLike(stagingName)) return { error: 'The staging environment name is missing or looks like production' };
  if (stagingName === productionName) return { error: 'Staging and production must be different environments' };
  if (stagingVars.RAILWAY_ENVIRONMENT_NAME && stagingVars.RAILWAY_ENVIRONMENT_NAME !== stagingName) return { error: 'The staging service reports a different environment name' };
  if (productionLike(stagingVars.RAILWAY_ENVIRONMENT_NAME)) return { error: 'The staging service reports a production environment' };
  const t = identity(target);
  if (!t) return { error: 'The staging Postgres service has no usable public connection URL (DATABASE_PUBLIC_URL)' };
  for (const vars of productionVars) for (const [k, v] of Object.entries(vars || {})) {
    if (typeof v !== 'string' || !/^postgres(ql)?:\/\//.test(v)) continue;
    const p = identity(v);
    if (p && (p.key === t.key || (p.password && p.password === t.password))) return { error: `Refused: the target matches a production database (${k})` };
  }
  return { url: target };
}

function parseAccounts(raw, emailFn) {
  if (!Array.isArray(raw) || !raw.length) throw Error('accounts file must be a non-empty JSON array');
  if (raw.length > MAX_ACCOUNTS) throw Error(`at most ${MAX_ACCOUNTS} accounts per run`);
  const seen = new Set();
  return raw.map((a, i) => {
    let address;
    try { address = emailFn(a && a.email); } catch { throw Error(`account ${i + 1}: invalid email address`); }
    if (seen.has(address)) throw Error(`account ${i + 1}: duplicate email address`);
    seen.add(address);
    const name = a.name === undefined ? null : String(a.name).trim();
    if (name !== null && (name.length > 100 || /[\r\n\0]/.test(name))) throw Error(`account ${i + 1}: name must be at most 100 characters`);
    return { email: address, name: name || null };
  });
}

function checkOut(out) {
  if (!out || !path.isAbsolute(out)) throw Error('--out must be an absolute path');
  const resolved = path.resolve(out);
  const rel = path.relative(REPO_ROOT, resolved);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw Error('--out must be outside the repository');
  if (fs.existsSync(resolved)) throw Error('--out already exists; choose a new file');
  if (!fs.existsSync(path.dirname(resolved))) throw Error('--out directory does not exist');
  return resolved;
}

function newPassword() { return crypto.randomBytes(18).toString('base64url'); }

function parseArgs(argv) {
  const o = { staging: 'staging', production: 'production', service: 'email-campaign', stagingService: 'email-campaign-staging', dryRun: false };
  const map = { '--project': 'project', '--staging': 'staging', '--production': 'production', '--service': 'service', '--staging-service': 'stagingService', '--staging-db-service': 'stagingDbService', '--production-db-service': 'productionDbService', '--accounts': 'accounts', '--out': 'out', '--target-file': 'targetFile', '--staging-file': 'stagingFile', '--production-file': 'productionFile' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') { o.dryRun = true; continue; }
    const k = map[argv[i]];
    if (!k || argv[i + 1] === undefined) throw Error(`Unknown or incomplete argument ${argv[i]}`);
    o[k] = argv[++i];
  }
  return o;
}

function readSources(o) {
  if (o.targetFile) {
    const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
    // Security review L3: a file target is compared against production too, never against nothing.
    if (!o.productionFile) throw Error('--target-file needs --production-file, so the target is still compared with production');
    return { target: read(o.targetFile).DATABASE_PUBLIC_URL, stagingVars: o.stagingFile ? read(o.stagingFile) : {}, productionVars: o.productionFile ? [read(o.productionFile)] : [] };
  }
  if (!o.project || !o.stagingDbService || !o.productionDbService) throw Error('--project, --staging-db-service and --production-db-service are required');
  const { railwayCli, readRailway } = require('./staging-env-check.cjs');
  const cli = railwayCli();
  const stagingDb = readRailway(cli, o.project, o.staging, o.stagingDbService);
  return {
    target: stagingDb.DATABASE_PUBLIC_URL,
    stagingVars: readRailway(cli, o.project, o.staging, o.stagingService),
    productionVars: [readRailway(cli, o.project, o.production, o.productionDbService), readRailway(cli, o.project, o.production, o.service)],
  };
}

async function main(argv, { log = console.log } = {}) {
  const o = parseArgs(argv);
  const crypto_ = require(path.resolve(__dirname, '../../dist/auth/crypto.js'));
  if (!o.accounts) throw Error('--accounts is required');
  const accounts = parseAccounts(JSON.parse(fs.readFileSync(o.accounts, 'utf8')), crypto_.email);
  const out = o.dryRun ? null : checkOut(o.out);
  const decision = checkTarget({ stagingName: o.staging, productionName: o.production, ...readSources(o) });
  if (decision.error) throw Error(decision.error);

  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient({ datasources: { db: { url: decision.url } } });
  try {
    const expected = fs.readdirSync(MIGRATIONS).filter(n => /^\d{14}_/.test(n));
    let applied = [];
    try { applied = (await db.$queryRawUnsafe('SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).map(r => r.migration_name); }
    catch { throw Error('The target has no migration history; deploy the schema to staging first'); }
    const missing = expected.filter(n => !applied.includes(n));
    if (missing.length) throw Error(`The target is missing ${missing.length} migration(s); deploy the current schema to staging first`);
    const users = await db.user.count();
    if (users > MAX_EXISTING_USERS) throw Error(`The target already has ${users} accounts (limit ${MAX_EXISTING_USERS}); this does not look like the staging database`);

    log(`staging-seed: target is the "${o.staging}" database (${users} existing accounts, ${applied.length} migrations). ${o.dryRun ? 'DRY RUN: nothing is written.' : ''}`.trim());
    const results = [], secrets = [];
    for (const a of accounts) {
      const existing = await db.user.findUnique({ where: { email: a.email }, select: { id: true } });
      if (existing) { results.push({ email: a.email, status: 'exists (unchanged)' }); continue; }
      if (o.dryRun) { results.push({ email: a.email, status: 'would create' }); continue; }
      const password = newPassword();
      crypto_.password(password);
      const passwordHash = await crypto_.hashPassword(password);
      const created = await db.$transaction(async tx => {
        if (await tx.user.findUnique({ where: { email: a.email }, select: { id: true } })) return null;
        const user = await tx.user.create({ data: { email: a.email, displayName: a.name, passwordHash, emailVerifiedAt: new Date(), legacyAccount: false }, select: { id: true } });
        await tx.authSecurityEvent.create({ data: { userId: user.id, kind: 'STAGING_ACCOUNT_SEEDED' } });
        await tx.platformAuditEvent.create({ data: { actorUserId: null, action: 'staging.account_seeded', metadata: { userId: user.id, email: a.email, environment: o.staging, tool: 'staging-seed-accounts' } } });
        return user;
      });
      if (!created) { results.push({ email: a.email, status: 'exists (unchanged)' }); continue; }
      secrets.push({ email: a.email, userId: created.id, password });
      results.push({ email: a.email, status: 'created (verified)', userId: created.id });
    }
    if (out && secrets.length) fs.writeFileSync(out, JSON.stringify({ environment: o.staging, createdAt: new Date().toISOString(), note: 'Move these to the password manager (EmailGenZ staging), then delete this file.', accounts: secrets }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    for (const r of results) log(`staging-seed: ${r.email} — ${r.status}${r.userId ? ' — id ' + r.userId : ''}`);
    if (out) log(secrets.length ? `staging-seed: ${secrets.length} password(s) written to the --out file (not printed).` : 'staging-seed: no account created; no file written.');
    return results;
  } finally { await db.$disconnect(); }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => { process.exitCode = 0; }).catch(e => { console.error('staging-seed: REFUSED ' + String(e.message).replace(/postgres(?:ql)?:\/\/\S+/g, '[connection withheld]')); process.exitCode = 1; });
}
module.exports = { checkTarget, parseAccounts, checkOut, identity, main, MAX_ACCOUNTS, MAX_EXISTING_USERS };
