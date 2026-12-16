// Phase 5 operations tooling: backup envelope, staging safety rules, deploy gate, migration scan.
// Pure unit tests: no database, network or production access.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { Readable } = require('node:stream');
const fmt = require('../scripts/ops/backup-format.cjs');
const { evaluate } = require('../scripts/ops/staging-env-check.cjs');
const { decide, REQUIRED } = require('../scripts/ops/deploy-gate.cjs');
const { scan, RULES, MARKER } = require('../scripts/ops/migration-check.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'egz-ops-'));

test('backup envelope: round trip, checksums and key fingerprint', async () => {
  const dir = tmp(), key = crypto.randomBytes(32), data = crypto.randomBytes(200000);
  const sums = await fmt.encryptStream(Readable.from([data]), path.join(dir, 'b.enc'), key);
  assert.equal(sums.plaintext.bytes, data.length);
  assert.equal(sums.plaintext.sha256, crypto.createHash('sha256').update(data).digest('hex'));
  assert.equal((await fmt.sha256File(path.join(dir, 'b.enc'))).sha256, sums.file.sha256);
  assert.ok(fs.readFileSync(path.join(dir, 'b.enc')).subarray(0, 8).equals(fmt.MAGIC));
  const out = await fmt.decryptFile(path.join(dir, 'b.enc'), path.join(dir, 'b.out'), key);
  assert.equal(out.sha256, sums.plaintext.sha256);
  assert.ok(fs.readFileSync(path.join(dir, 'b.out')).equals(data));
  assert.match(fmt.keyFingerprint(key), /^[0-9a-f]{16}$/);
  assert.notEqual(fmt.keyFingerprint(key), fmt.keyFingerprint(crypto.randomBytes(32)));
});

test('backup envelope: wrong key, altered byte and truncation fail without leaving plaintext', async () => {
  const dir = tmp(), key = crypto.randomBytes(32);
  await fmt.encryptStream(Readable.from([Buffer.from('secret rows '.repeat(5000))]), path.join(dir, 'b.enc'), key);
  await assert.rejects(fmt.decryptFile(path.join(dir, 'b.enc'), path.join(dir, 'w.out'), crypto.randomBytes(32)), /wrong key or the file was altered/);
  assert.equal(fs.existsSync(path.join(dir, 'w.out')), false);
  const bytes = fs.readFileSync(path.join(dir, 'b.enc')); bytes[100] ^= 1; fs.writeFileSync(path.join(dir, 't.enc'), bytes);
  await assert.rejects(fmt.decryptFile(path.join(dir, 't.enc'), path.join(dir, 't.out'), key), /altered/);
  assert.equal(fs.existsSync(path.join(dir, 't.out')), false);
  fs.writeFileSync(path.join(dir, 's.enc'), bytes.subarray(0, 20));
  await assert.rejects(fmt.decryptFile(path.join(dir, 's.enc'), path.join(dir, 's.out'), key), /truncated/);
});

test('backup envelope: key must be 32 bytes base64', () => {
  assert.throws(() => fmt.parseKey(''), /not set/);
  assert.throws(() => fmt.parseKey(Buffer.alloc(16).toString('base64')), /32 bytes/);
  assert.equal(fmt.parseKey(crypto.randomBytes(32).toString('base64')).length, 32);
});

const production = {
  RAILWAY_ENVIRONMENT_NAME: 'production', NODE_ENV: 'production', DATABASE_URL: 'postgresql://postgres:prodpass@postgres.railway.internal:5432/railway',
  JWT_SECRET: 'p'.repeat(48), SMTP_CREDENTIAL_KEYS: '{"v1":"' + 'k'.repeat(44) + '"}', UNSUBSCRIBE_SIGNING_KEY: 'u'.repeat(44), AUTH_EMAIL_KEYS: '{"a":"' + 'e'.repeat(44) + '"}',
  AUTH_MFA_KEYS: '{"m":"' + 'f'.repeat(44) + '"}', AUTH_EMAIL_API_KEY: 're_prod_' + 'x'.repeat(30), CAMPAIGN_RESEND_MANAGEMENT_KEY: 're_mgmt_' + 'y'.repeat(30),
  GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com', GOOGLE_OAUTH_CLIENT_SECRET: 'GOCSPX-' + 'z'.repeat(28), APP_ORIGIN: 'https://app.emailgenz.example', CORS_ORIGIN: 'https://app.emailgenz.example',
  SENDING_PUBLIC_BASE_URL: 'https://app.emailgenz.example', CAMPAIGN_SENDING_SUSPENDED: 'true', ENABLE_CAMPAIGN_SENDING: 'true', ENABLE_RESEND_CAMPAIGNS: 'true',
  ENABLE_MANAGED_SENDING_ONBOARDING: 'true', ENABLE_SMTP_VERIFICATION: 'true', AUTH_REGISTRATION_MODE: 'open', AUTH_EMAIL_DELIVERY_ENABLED: 'true', AUTH_EMAIL_MODE: 'resend',
};
const safeStaging = {
  RAILWAY_ENVIRONMENT_NAME: 'staging', NODE_ENV: 'production', DATABASE_URL: 'postgresql://postgres:stagingpass@postgres.railway.internal:5432/railway',
  JWT_SECRET: 's'.repeat(48), SMTP_CREDENTIAL_KEYS: '{"v1":"' + 'q'.repeat(44) + '"}', UNSUBSCRIBE_SIGNING_KEY: 'w'.repeat(44), AUTH_EMAIL_KEYS: '{"a":"' + 'r'.repeat(44) + '"}',
  AUTH_MFA_KEYS: '{"m":"' + 't'.repeat(44) + '"}', GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com', APP_ORIGIN: 'https://staging.emailgenz.example',
  CORS_ORIGIN: 'https://staging.emailgenz.example', SENDING_PUBLIC_BASE_URL: 'https://staging.emailgenz.example', CAMPAIGN_SENDING_SUSPENDED: 'true', ENABLE_CAMPAIGN_SENDING: 'false',
  AUTH_REGISTRATION_MODE: 'allowlist', AUTH_EMAIL_MODE: 'resend',
};
const fails = r => r.filter(x => x.status === 'FAIL').map(x => x.rule);

test('staging check: a correctly separated staging configuration passes', () => {
  assert.deepEqual(fails(evaluate(safeStaging, production)), []);
});

test('staging check: a duplicated production environment is reported unsafe on every dangerous point', () => {
  const duplicate = { ...production, RAILWAY_ENVIRONMENT_NAME: 'staging' };
  const f = fails(evaluate(duplicate, production)).join('\n');
  for (const expected of ['ENABLE_CAMPAIGN_SENDING', 'ENABLE_RESEND_CAMPAIGNS', 'ENABLE_MANAGED_SENDING_ONBOARDING', 'ENABLE_SMTP_VERIFICATION', 'AUTH_REGISTRATION_MODE', 'CAMPAIGN_RESEND_MANAGEMENT_KEY absent', 'DATABASE_URL differs', 'JWT_SECRET differs', 'SMTP_CREDENTIAL_KEYS differs', 'AUTH_EMAIL_API_KEY differs', 'APP_ORIGIN differs', 'GOOGLE_OAUTH_CLIENT_SECRET differs'])
    assert.match(f, new RegExp(expected), `expected failure for ${expected}`);
});

test('staging check: production target, lifted hold, copied unknown secret and output never contain values', () => {
  assert.match(fails(evaluate({ ...safeStaging, RAILWAY_ENVIRONMENT_NAME: 'production' }, production)).join(), /not the production environment/);
  assert.match(fails(evaluate({ ...safeStaging, CAMPAIGN_SENDING_SUSPENDED: 'false' }, production)).join(), /CAMPAIGN_SENDING_SUSPENDED/);
  assert.match(fails(evaluate({ ...safeStaging, GOOGLE_GMAIL_SENDING_ENABLED: 'true' }, production)).join(), /GOOGLE_GMAIL_SENDING_ENABLED/);
  const results = evaluate({ ...safeStaging, NEW_PROVIDER_TOKEN: 'n'.repeat(40) }, { ...production, NEW_PROVIDER_TOKEN: 'n'.repeat(40) });
  assert.match(fails(results).join(), /copied from production/);
  const printed = JSON.stringify(results);
  for (const v of Object.values(production)) if (String(v).length >= 16) assert.equal(printed.includes(v), false, 'a value was printed');
  assert.equal(printed.includes('n'.repeat(40)), false);
});

test('staging check: R-13 staff sender confirmation enabled in production is reported unsafe; enabled in staging is fine', () => {
  assert.match(fails(evaluate(safeStaging, { ...production, COMPANY_STAFF_SENDER_CONFIRMATION: 'true' })).join(), /production COMPANY_STAFF_SENDER_CONFIRMATION/);
  assert.deepEqual(fails(evaluate({ ...safeStaging, COMPANY_STAFF_SENDER_CONFIRMATION: 'true' }, production)), []);
});

test('staging check (D1): provider flags are allowed in staging only with the simulator; production never runs the simulator', () => {
  const flags = { ENABLE_RESEND_CAMPAIGNS: 'true', ENABLE_MANAGED_SENDING_ONBOARDING: 'true' };
  const without = fails(evaluate({ ...safeStaging, ...flags }, production)).join('\n');
  assert.match(without, /ENABLE_RESEND_CAMPAIGNS/); assert.match(without, /ENABLE_MANAGED_SENDING_ONBOARDING/);
  assert.deepEqual(fails(evaluate({ ...safeStaging, ...flags, STAGING_PROVIDER_SIMULATOR: 'true' }, production)), []);
  // The simulator never excuses a real provider key, the hold or production enabling it.
  assert.match(fails(evaluate({ ...safeStaging, ...flags, STAGING_PROVIDER_SIMULATOR: 'true', CAMPAIGN_RESEND_MANAGEMENT_KEY: 're_' + 'k'.repeat(30) }, production)).join(), /CAMPAIGN_RESEND_MANAGEMENT_KEY absent/);
  assert.match(fails(evaluate({ ...safeStaging, ...flags, STAGING_PROVIDER_SIMULATOR: 'true', CAMPAIGN_SENDING_SUSPENDED: 'false' }, production)).join(), /CAMPAIGN_SENDING_SUSPENDED/);
  assert.match(fails(evaluate({ ...safeStaging, ...flags, STAGING_PROVIDER_SIMULATOR: 'true', ENABLE_CAMPAIGN_SENDING: 'true' }, production)).join(), /ENABLE_CAMPAIGN_SENDING/);
  assert.match(fails(evaluate(safeStaging, { ...production, STAGING_PROVIDER_SIMULATOR: 'true' })).join(), /production STAGING_PROVIDER_SIMULATOR/);
});

test('staging check (billing): only Stripe test mode, no live mode, override or Managed Sending; no shared Stripe secrets; returns go to the staging frontend', () => {
  const billing = { BILLING_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_' + 'a'.repeat(30), STRIPE_WEBHOOK_SECRET: 'whsec_' + 'b'.repeat(32), APP_PUBLIC_URL: 'https://staging.emailgenz.example/', MANAGED_SENDING_ENABLED: 'false' };
  assert.deepEqual(fails(evaluate({ ...safeStaging, ...billing }, production)), []);
  assert.deepEqual(fails(evaluate({ ...safeStaging, ...billing, STRIPE_SECRET_KEY: 'rk_test_' + 'a'.repeat(30) }, production)), []);
  const failsWith = (extra, prod = production) => fails(evaluate({ ...safeStaging, ...billing, ...extra }, prod)).join('\n');
  assert.match(failsWith({ STRIPE_SECRET_KEY: 'sk_live_' + 'a'.repeat(30) }), /STRIPE_SECRET_KEY must be a test-mode key/);
  assert.match(failsWith({ STRIPE_SECRET_KEY: 'rk_live_' + 'a'.repeat(30) }), /STRIPE_SECRET_KEY must be a test-mode key/);
  assert.match(failsWith({ BILLING_LIVE_MODE: 'true' }), /BILLING_LIVE_MODE/);
  assert.match(failsWith({ BILLING_ENFORCEMENT: 'off' }), /BILLING_ENFORCEMENT/);
  assert.match(failsWith({ MANAGED_SENDING_ENABLED: 'true' }), /MANAGED_SENDING_ENABLED/);
  assert.match(failsWith({ APP_PUBLIC_URL: 'https://email-campaign-staging.up.railway.app' }), /APP_PUBLIC_URL is the staging frontend/);
  assert.match(failsWith({ APP_PUBLIC_URL: 'not a url' }), /APP_PUBLIC_URL is the staging frontend/);
  const shared = failsWith({}, { ...production, ...billing, APP_PUBLIC_URL: 'https://app.emailgenz.example' });
  assert.match(shared, /STRIPE_SECRET_KEY differs/); assert.match(shared, /STRIPE_WEBHOOK_SECRET differs/);
  // A live key is reported without its value.
  const printed = JSON.stringify(evaluate({ ...safeStaging, ...billing, STRIPE_SECRET_KEY: 'sk_live_' + 'z'.repeat(30) }, production));
  assert.equal(printed.includes('z'.repeat(30)), false, 'a key value was printed');
});

const run = (name, status, conclusion, started_at = '2026-11-29T10:00:00Z') => ({ name, status, conclusion, started_at });
test('deploy gate: allows only when every required job succeeded on the commit', () => {
  assert.equal(decide(REQUIRED.map(n => run(n, 'completed', 'success'))).ok, true);
  assert.equal(decide(REQUIRED.slice(1).map(n => run(n, 'completed', 'success'))).ok, false, 'missing job blocks');
  assert.equal(decide(REQUIRED.map((n, i) => run(n, i ? 'completed' : 'in_progress', i ? 'success' : null))).ok, false, 'pending blocks');
  for (const bad of ['failure', 'cancelled', 'skipped', 'timed_out']) assert.equal(decide(REQUIRED.map((n, i) => run(n, 'completed', i ? 'success' : bad))).ok, false, `${bad} blocks`);
  const rerun = [...REQUIRED.map(n => run(n, 'completed', 'success', '2026-11-29T11:00:00Z')), run(REQUIRED[0], 'completed', 'failure', '2026-11-29T10:00:00Z')];
  assert.equal(decide(rerun).ok, true, 'latest re-run decides');
  assert.equal(decide([...REQUIRED.map(n => run(n, 'completed', 'success')), run(REQUIRED[0], 'completed', 'failure', '2026-11-29T12:00:00Z')]).ok, false, 'a later failure blocks');
});

test('environment snapshot: secrets never recorded, config values kept, changes detected', () => {
  const { snapshot, compare } = require('../scripts/ops/env-snapshot.cjs');
  const vars = { ...production, REDIS_URL: 'redis://user:hunter2hunter2@cache:6379', AUTH_EMAIL_FROM: 'EmailGenZ <no-reply@example.test>' };
  const snap = snapshot(vars), text = JSON.stringify(snap);
  for (const [k, v] of Object.entries(vars)) if (snap[k].kind === 'secret') assert.equal(text.includes(v), false, `${k} value leaked`);
  for (const k of ['DATABASE_URL', 'JWT_SECRET', 'SMTP_CREDENTIAL_KEYS', 'AUTH_EMAIL_API_KEY', 'CAMPAIGN_RESEND_MANAGEMENT_KEY', 'GOOGLE_OAUTH_CLIENT_SECRET', 'REDIS_URL', 'AUTH_MFA_KEYS']) assert.equal(snap[k].kind, 'secret', k);
  assert.deepEqual([snap.CAMPAIGN_SENDING_SUSPENDED.value, snap.APP_ORIGIN.value, snap.AUTH_REGISTRATION_MODE.value], ['true', 'https://app.emailgenz.example', 'open']);
  const later = snapshot({ ...vars, CAMPAIGN_SENDING_SUSPENDED: 'false', JWT_SECRET: 'rotated'.repeat(8) });
  assert.deepEqual(compare(snap, later).sort(), ['changed CAMPAIGN_SENDING_SUSPENDED: true -> false', 'changed JWT_SECRET (secret value differs)']);
});

test('migration scan: rules catch destructive SQL, ignore comments, and current history has no blocking migration', () => {
  const hit = sql => RULES.filter(([, re]) => re.test(sql.replace(/--[^\n]*/g, ''))).map(([l]) => l);
  assert.deepEqual(hit('ALTER TABLE "User" DROP COLUMN "x";'), ['drops a table, column, schema or type']);
  assert.deepEqual(hit('ALTER TABLE "User" ALTER COLUMN "x" SET DATA TYPE INTEGER;'), ['changes a column type']);
  assert.deepEqual(hit('DELETE FROM "Contact";'), ['deletes or truncates rows']);
  assert.deepEqual(hit('UPDATE "Contact" SET "status"=\'X\';'), ['rewrites existing rows']);
  assert.deepEqual(hit('-- DROP TABLE "User";\nCREATE TABLE "A"(id int);'), []);
  assert.ok(MARKER.test('-- emailgenz: destructive-change-reviewed'));
  const { dirs, findings } = scan();
  assert.ok(dirs.length >= 19);
  assert.deepEqual(findings.filter(f => f.newSinceBaseline && !f.reviewed), []);
});

test('staging seed (D6): target decision refuses production look-alikes the drill does not reach', () => {
  const { checkTarget, parseAccounts } = require('../scripts/ops/staging-seed-accounts.cjs');
  const target = 'postgresql://postgres:staging-pass@staging.proxy.example:41000/railway';
  const base = { stagingName: 'staging', productionName: 'production', target, stagingVars: { RAILWAY_ENVIRONMENT_NAME: 'staging' } };
  assert.equal(checkTarget({ ...base, productionVars: [{ DATABASE_URL: 'postgresql://postgres:prod-pass@prod.proxy.example:42000/railway' }] }).url, target);
  // Same password on a different host is treated as a copied production credential.
  assert.match(checkTarget({ ...base, productionVars: [{ DATABASE_PUBLIC_URL: 'postgresql://postgres:staging-pass@other.example:5432/railway' }] }).error, /matches a production database/);
  assert.match(checkTarget({ ...base, stagingVars: { RAILWAY_ENVIRONMENT_NAME: 'production' } }).error, /different environment name|production/);
  assert.match(checkTarget({ ...base, productionName: 'staging' }).error, /different environments/);
  assert.match(checkTarget({ ...base, target: undefined }).error, /no usable public connection URL/);
  assert.match(checkTarget({ ...base, target: 'mysql://x@y/z' }).error, /no usable public connection URL/);
  const email = v => { if (typeof v !== 'string' || !v.includes('@')) throw Error('bad'); return v.toLowerCase(); };
  assert.throws(() => parseAccounts([], email), /non-empty/);
  assert.throws(() => parseAccounts(Array.from({ length: 21 }, (_, i) => ({ email: `u${i}@t.example` })), email), /at most 20/);
  assert.throws(() => parseAccounts([{ email: 'A@t.example' }, { email: 'a@t.example' }], email), /duplicate/);
  assert.throws(() => parseAccounts([{ email: 'a@t.example', name: 'x\ny' }], email), /name/);
});
