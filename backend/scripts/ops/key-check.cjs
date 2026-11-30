// Encryption key check. Proves that a set of keys (normally the copies held in the team
// password manager) can decrypt EVERY encrypted value in a database and re-create every
// stored unsubscribe token hash. It uses the application's own compiled decryption code
// (backend/dist), so it checks exactly what production does.
//
// Called by db-restore-verify.cjs --check-keys against the disposable restored copy only;
// it is never pointed at a live database. Decrypted values stay in memory and are never
// printed; the output is counts, key ids and fingerprints.
'use strict';
const path = require('node:path'), crypto = require('node:crypto');

const KEY_VARS = ['SMTP_CREDENTIAL_KEYS', 'AUTH_MFA_KEYS', 'AUTH_EMAIL_KEYS', 'UNSUBSCRIBE_SIGNING_KEY'];
const ACTIVE_VARS = { SMTP_CREDENTIAL_KEYS: 'SMTP_ACTIVE_KEY_ID', AUTH_MFA_KEYS: 'AUTH_MFA_ACTIVE_KEY_ID', AUTH_EMAIL_KEYS: 'AUTH_EMAIL_ACTIVE_KEY_ID' };

// Same formula as env-snapshot.cjs, so results can be compared with a Railway snapshot.
const fingerprint = (name, value) => crypto.createHash('sha256').update(`emailgenz-env:${name}:${value}`).digest('hex').slice(0, 12);

// [label, key variable, SQL returning (aadWorkspace, aadId, ciphertext), decrypt kind]
const CIPHERTEXTS = [
  ['SMTP relay credentials', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", id, credentials FROM "SmtpRelayConnection" WHERE credentials IS NOT NULL AND credentials <> ''`, 'smtp'],
  ['Google sender tokens', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'google:'||id, "encryptedTokens" FROM "GoogleEmailConnection" WHERE "encryptedTokens" IS NOT NULL`, 'smtp'],
  ['Google sign-in states', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'google-state:'||id, "encryptedVerifier" FROM "GoogleOAuthState"`, 'smtp'],
  ['Postmaster tokens', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'postmaster:'||id, "encryptedTokens" FROM "PostmasterConnection" WHERE "encryptedTokens" IS NOT NULL`, 'smtp'],
  ['Postmaster sign-in states', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'postmaster-state:'||id, "encryptedVerifier" FROM "PostmasterOAuthState"`, 'smtp'],
  ['Managed domain setup', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'managed-domain:'||domain, "encryptedSetup" FROM "ManagedSendingDomain" WHERE "encryptedSetup" IS NOT NULL AND "encryptedSetup" <> ''`, 'smtp'],
  ['Campaign API payloads', 'SMTP_CREDENTIAL_KEYS', `SELECT "workspaceId", 'campaign-api:'||"recipientId", "payloadCiphertext" FROM "CampaignApiSubmission"`, 'smtp'],
  ['MFA secrets', 'AUTH_MFA_KEYS', `SELECT '', id, "mfaSecret" FROM "User" WHERE "mfaSecret" IS NOT NULL`, 'mfa'],
  ['Pending MFA enrolments', 'AUTH_MFA_KEYS', `SELECT '', id, "mfaPendingSecret" FROM "User" WHERE "mfaPendingSecret" IS NOT NULL`, 'mfa'],
  ['Queued account emails', 'AUTH_EMAIL_KEYS', `SELECT '', "jobId", "payloadCiphertext" FROM "AuthMailEnvelope"`, 'mail'],
];

/**
 * query(sql) -> array of string arrays. keys: { SMTP_CREDENTIAL_KEYS, ..., *_ACTIVE_KEY_ID }.
 * Returns { passed, keys:{name:{fingerprint,keyIds}}, checks:[{label, key, total, ok, failed, keyIdsUsed, missingKeyIds}] }
 */
function checkKeys({ query, keys, distDir = path.resolve(__dirname, '../../dist') }) {
  const saved = {};
  const names = [...KEY_VARS, ...Object.values(ACTIVE_VARS)];
  for (const n of names) { saved[n] = process.env[n]; if (keys[n] === undefined) delete process.env[n]; else process.env[n] = keys[n]; }
  try {
    const { decryptCredentials, tokenFor, hash } = require(path.join(distDir, 'sending/security.js'));
    const { decryptMfa } = require(path.join(distDir, 'auth/crypto.js'));
    const { openMail } = require(path.join(distDir, 'auth/security-settings.js'));
    const result = { keys: {}, checks: [] };
    for (const n of KEY_VARS) {
      const v = keys[n];
      let keyIds = null;
      if (v && n !== 'UNSUBSCRIBE_SIGNING_KEY') { try { keyIds = Object.keys(JSON.parse(v)).sort(); } catch { keyIds = ['(invalid JSON)']; } }
      result.keys[n] = v ? { fingerprint: fingerprint(n, v), ...(keyIds ? { keyIds } : {}) } : { missing: true };
    }
    for (const [label, key, sql, kind] of CIPHERTEXTS) {
      const rows = query(sql);
      let ok = 0; const used = new Set();
      for (const [w, id, value] of rows) {
        used.add(String(value).split('.')[1] || '(malformed)');
        try {
          if (kind === 'smtp') decryptCredentials(w, id, value);
          else if (kind === 'mfa') { if (!decryptMfa(id, value)) throw Error(); }
          else openMail(id, value);
          ok++;
        } catch { /* counted as failed; never logged */ }
      }
      const ring = result.keys[key].keyIds || [];
      result.checks.push({ label, key, total: rows.length, ok, failed: rows.length - ok, keyIdsUsed: [...used].sort(), missingKeyIds: [...used].filter(k => !ring.includes(k)).sort() });
    }
    // Unsubscribe links: the DB stores sha256(token); a token is HMAC(UNSUBSCRIBE_SIGNING_KEY, id).
    const tokens = query(`SELECT id, "tokenHash" FROM "UnsubscribeToken"`);
    let matched = 0;
    if (keys.UNSUBSCRIBE_SIGNING_KEY) for (const [id, h] of tokens) { try { if (hash(tokenFor(id)) === h) matched++; } catch { /* invalid key */ } }
    result.checks.push({ label: 'Unsubscribe links already sent', key: 'UNSUBSCRIBE_SIGNING_KEY', total: tokens.length, ok: matched, failed: tokens.length - matched, keyIdsUsed: [], missingKeyIds: [] });
    result.passed = result.checks.every(c => c.failed === 0) && KEY_VARS.every(n => !result.keys[n].missing);
    return result;
  } finally {
    for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  }
}

/** Keys from the environment of the operator's shell (loaded from the password manager). */
function keysFromEnv(env = process.env) {
  const out = {};
  for (const n of [...KEY_VARS, ...Object.values(ACTIVE_VARS)]) if (env[`KEYCHECK_${n}`] !== undefined) out[n] = env[`KEYCHECK_${n}`];
  return out;
}

module.exports = { checkKeys, keysFromEnv, fingerprint, KEY_VARS, ACTIVE_VARS };
