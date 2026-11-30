// Phase 5: encryption key check (scripts/ops/key-check.cjs). Uses the compiled application
// crypto in dist/ (npm test builds first). No database: rows come from an in-memory query.
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto'), path = require('node:path');
const { checkKeys, fingerprint } = require('../scripts/ops/key-check.cjs');
const dist = path.resolve(__dirname, '../dist');

const b64 = () => crypto.randomBytes(32).toString('base64');
function withEnv(vars, fn) {
  const saved = {}; for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}

// Production-like keys: two SMTP key generations (rotation), one key each for MFA and mail.
const keys = { SMTP_CREDENTIAL_KEYS: JSON.stringify({ prod_v1: b64(), prod_v2: b64() }), SMTP_ACTIVE_KEY_ID: 'prod_v2', AUTH_MFA_KEYS: JSON.stringify({ mfa_1: b64() }), AUTH_MFA_ACTIVE_KEY_ID: 'mfa_1', AUTH_EMAIL_KEYS: JSON.stringify({ mail_1: b64() }), AUTH_EMAIL_ACTIVE_KEY_ID: 'mail_1', UNSUBSCRIBE_SIGNING_KEY: b64() };
const SECRET_SMTP = 'smtp-password-should-never-appear', SECRET_MFA = 'JBSWY3DPEHPK3PXP';

function fixtureRows() {
  const { encryptCredentials, tokenFor, hash } = require(path.join(dist, 'sending/security.js'));
  const { encryptMfa } = require(path.join(dist, 'auth/crypto.js'));
  const { sealMail } = require(path.join(dist, 'auth/security-settings.js'));
  return withEnv(keys, () => {
    const old = withEnv({ SMTP_ACTIVE_KEY_ID: 'prod_v1' }, () => encryptCredentials('w1', 'r-old', { password: SECRET_SMTP }));
    return {
      SmtpRelayConnection: [['w1', 'r-old', old], ['w1', 'r-new', encryptCredentials('w1', 'r-new', { password: SECRET_SMTP })]],
      GoogleEmailConnection: [['w1', 'google:g1', encryptCredentials('w1', 'google:g1', { refreshToken: 'x' })]],
      ManagedSendingDomain: [['w1', 'managed-domain:news.example.test', encryptCredentials('w1', 'managed-domain:news.example.test', { webhookSecret: 'x' })]],
      CampaignApiSubmission: [['w1', 'campaign-api:rec1', encryptCredentials('w1', 'campaign-api:rec1', { body: 'x' })]],
      '"mfaSecret"': [['', 'u1', encryptMfa('u1', SECRET_MFA)]],
      AuthMailEnvelope: [['', 'job1', sealMail('job1', { to: 'a@example.test' })]],
      UnsubscribeToken: [['t1', hash(tokenFor('t1'))], ['t2', hash(tokenFor('t2'))]],
    };
  });
}
const queryFor = rows => sql => { for (const [k, v] of Object.entries(rows)) if (sql.includes(k)) return v; return []; };

test('key check: the right keys decrypt every value, across key rotations, and report counts only', () => {
  const rows = fixtureRows();
  const r = checkKeys({ query: queryFor(rows), keys, distDir: dist });
  assert.equal(r.passed, true);
  const by = l => r.checks.find(c => c.label === l);
  assert.deepEqual([by('SMTP relay credentials').ok, by('SMTP relay credentials').keyIdsUsed], [2, ['prod_v1', 'prod_v2']]);
  for (const l of ['Google sender tokens', 'Managed domain setup', 'Campaign API payloads', 'MFA secrets', 'Queued account emails']) assert.equal(by(l).ok, 1, l);
  assert.deepEqual([by('Unsubscribe links already sent').ok, by('Unsubscribe links already sent').failed], [2, 0]);
  assert.equal(r.keys.SMTP_CREDENTIAL_KEYS.fingerprint, fingerprint('SMTP_CREDENTIAL_KEYS', keys.SMTP_CREDENTIAL_KEYS));
  const printed = JSON.stringify(r);
  for (const s of [SECRET_SMTP, SECRET_MFA, ...Object.values(keys).filter(v => v.length > 20)]) assert.equal(printed.includes(s), false, 'secret or key value leaked');
  assert.equal(process.env.SMTP_CREDENTIAL_KEYS, undefined, 'environment restored');
});

test('key check: a wrong key, a missing old key generation or a missing key fails with the affected data named', () => {
  const rows = fixtureRows();
  const wrongMfa = checkKeys({ query: queryFor(rows), keys: { ...keys, AUTH_MFA_KEYS: JSON.stringify({ mfa_1: b64() }) }, distDir: dist });
  assert.equal(wrongMfa.passed, false);
  assert.equal(wrongMfa.checks.find(c => c.label === 'MFA secrets').failed, 1);
  const parsed = JSON.parse(keys.SMTP_CREDENTIAL_KEYS);
  const onlyNew = checkKeys({ query: queryFor(rows), keys: { ...keys, SMTP_CREDENTIAL_KEYS: JSON.stringify({ prod_v2: parsed.prod_v2 }) }, distDir: dist });
  const relay = onlyNew.checks.find(c => c.label === 'SMTP relay credentials');
  assert.deepEqual([onlyNew.passed, relay.ok, relay.failed, relay.missingKeyIds], [false, 1, 1, ['prod_v1']]);
  const wrongUnsub = checkKeys({ query: queryFor(rows), keys: { ...keys, UNSUBSCRIBE_SIGNING_KEY: b64() }, distDir: dist });
  assert.equal(wrongUnsub.checks.find(c => c.label === 'Unsubscribe links already sent').failed, 2);
  const missing = { ...keys }; delete missing.AUTH_EMAIL_KEYS;
  const noMail = checkKeys({ query: queryFor(rows), keys: missing, distDir: dist });
  assert.deepEqual([noMail.passed, noMail.keys.AUTH_EMAIL_KEYS.missing], [false, true]);
});
