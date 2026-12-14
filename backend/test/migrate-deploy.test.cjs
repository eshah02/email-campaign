const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, APP_ROLE } = require('../scripts/migrate-deploy.cjs');

const owner = 'postgresql://postgres:owner-secret@db.internal:5432/railway';
const app = `postgresql://${APP_ROLE}:app-secret@db.internal:5432/railway`;

test('uses MIGRATION_DATABASE_URL when set, keeping the app on its own connection', () => {
  const p = plan({ DATABASE_URL: app, MIGRATION_DATABASE_URL: owner });
  assert.equal(p.source, 'MIGRATION_DATABASE_URL');
  assert.equal(p.user, 'postgres');
  assert.equal(p.url, owner);
});

test('falls back to DATABASE_URL when no migration connection is configured (previous behaviour)', () => {
  const p = plan({ DATABASE_URL: owner });
  assert.equal(p.source, 'DATABASE_URL');
  assert.equal(p.user, 'postgres');
});

test('refuses to migrate as the least-privilege application role', () => {
  assert.match(plan({ DATABASE_URL: app }).error, /cannot run as emailgenz_app/);
  assert.match(plan({ DATABASE_URL: owner, MIGRATION_DATABASE_URL: app }).error, /cannot run as emailgenz_app/);
});

test('reports missing or malformed configuration without echoing it', () => {
  assert.match(plan({}).error, /No database connection configured/);
  const bad = plan({ DATABASE_URL: 'not a url with secret-value' });
  assert.match(bad.error, /DATABASE_URL is not a valid connection URL/);
  assert.ok(!bad.error.includes('secret-value'));
});

// D7: failure classification and operator guidance (output shapes as printed by Prisma 6 migrate deploy).
const { classifyFailure, guidance } = require('../scripts/migrate-deploy.cjs');
const LOCK_OUTPUT = `Applying migration \`20261209120000_company_contacts\`
Error: P3018

A migration failed to apply. New migrations cannot be applied before the error is recovered from.

Migration name: 20261209120000_company_contacts

Database error code: 55P03

Database error:
ERROR: canceling statement due to lock timeout`;
const RECORDED_OUTPUT = `Error: P3009

migrate found failed migrations in the target database, new migrations will not be applied.
The \`20261209120000_company_contacts\` migration started at 2026-12-08 13:33:12 UTC failed`;

test('D7: a lock timeout is classified with the failed migration name', () => {
  assert.deepEqual(classifyFailure(LOCK_OUTPUT), { kind: 'LOCK_TIMEOUT', migration: '20261209120000_company_contacts' });
});

test('D7: lock-timeout guidance says nothing was applied, forbids a blind retry and names the recovery command', () => {
  const text = guidance(classifyFailure(LOCK_OUTPUT)).join('\n');
  assert.match(text, /FAILED \(LOCK_TIMEOUT\) migration=20261209120000_company_contacts/);
  assert.match(text, /none of its changes were applied/);
  assert.match(text, /do NOT retry blindly/);
  assert.match(text, /prisma migrate resolve --rolled-back 20261209120000_company_contacts/);
});

test('D7: a previously recorded failure is classified and explained', () => {
  const c = classifyFailure(RECORDED_OUTPUT);
  assert.deepEqual(c, { kind: 'FAILED_MIGRATION_RECORDED', migration: '20261209120000_company_contacts' });
  assert.match(guidance(c).join('\n'), /FAILED \(FAILED_MIGRATION_RECORDED\) migration=20261209120000_company_contacts[\s\S]*Confirm that none of its changes are present/);
});

test('D7: any other failure gets the generic guidance; a missing name never invents one', () => {
  assert.deepEqual(classifyFailure('Error: P1001 Can\'t reach database server'), { kind: 'OTHER', migration: null });
  assert.deepEqual(guidance({ kind: 'OTHER', migration: null }), ['migrate-deploy: FAILED; see the Prisma output above. Do not retry blindly.']);
  assert.match(guidance({ kind: 'LOCK_TIMEOUT', migration: null }).join('\n'), /migration=<migration name>/);
  assert.deepEqual(classifyFailure(''), { kind: 'OTHER', migration: null });
});

test('D7: guidance never echoes connection details from the output', () => {
  const text = guidance(classifyFailure(LOCK_OUTPUT + '\npostgresql://owner:secret-value@db.example:5432/app')).join('\n');
  assert.ok(!text.includes('secret-value') && !text.includes('postgresql://'));
});
