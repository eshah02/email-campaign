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
