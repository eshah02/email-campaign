#!/usr/bin/env node
// End-to-end backup and restore drill on synthetic data (no production access):
//   source cluster (full schema + synthetic rows) -> db-backup.cjs via emailgenz_backup role
//   -> more writes to the source -> db-restore-verify.cjs into a SECOND new cluster
//   -> negative cases: wrong key, corrupted file, corrupted file with forged manifest,
//      missing key, output inside the repository.
'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto');
const { createCluster, cleanEnv } = require('./pg-local.cjs');
const { verify } = require('./db-restore-verify.cjs');

const SOURCE_PORT = 55433, RESTORE_PORT = 55434;

function runBackup(env, outDir, extra = []) {
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, 'db-backup.cjs'), '--out', outDir, '--label', 'drill', ...extra], { env: cleanEnv({ ...env, PG_BIN: process.env.PG_BIN || '' }), encoding: 'utf8', windowsHide: true, timeout: 600000 });
  const line = (r.stdout || r.stderr || '').trim().split(/\r?\n/).pop() || '{}';
  let json; try { json = JSON.parse(line); } catch { json = { ok: false, error: line.slice(-300) }; }
  return { status: r.status, json, stderr: r.stderr };
}

async function expectFailure(name, fn, pattern, record) {
  try { await fn(); record(name, false, 'unexpectedly succeeded'); }
  catch (e) { const ok = pattern.test(String(e.message)); record(name, ok, ok ? '' : String(e.message).slice(0, 200)); }
}

async function main() {
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) console.error('FAIL ' + name + (detail ? ': ' + detail : '')); };
  const source = await createCluster({ label: 'backup-drill', port: SOURCE_PORT });
  let summary = {};
  try {
    const db = source.createDatabase('backup_source');
    source.prisma(['migrate', 'deploy'], db);
    source.sql(db, `
      INSERT INTO "User"(id,email,"passwordHash") SELECT 'u'||g, 'drill'||g||'@example.test', 'not-a-real-hash-'||g FROM generate_series(1,3) g;
      INSERT INTO "Workspace"(id,name,slug) VALUES ('w1','Drill workspace','drill');
      INSERT INTO "Membership"(id,"workspaceId","userId",role) VALUES ('m1','w1','u1','OWNER'),('m2','w1','u2','EDITOR');
      INSERT INTO "Contact"(id,"workspaceId",email,"normalizedEmail","firstName","customFields","updatedAt")
        SELECT 'c'||g,'w1','Contact'||g||'@example.test','contact'||g||'@example.test','Name '||g, jsonb_build_object('n',g,'unicode','Zoë ✓'), now() FROM generate_series(1,200) g;`);
    // Encrypted application data, made with the app's own code (dist/) and drill-only keys,
    // so the restore can prove the keys still decrypt it (two SMTP key generations).
    const rnd = () => crypto.randomBytes(32).toString('base64');
    const appKeys = { SMTP_CREDENTIAL_KEYS: JSON.stringify({ drill_v1: rnd(), drill_v2: rnd() }), SMTP_ACTIVE_KEY_ID: 'drill_v2', AUTH_MFA_KEYS: JSON.stringify({ drill_mfa: rnd() }), AUTH_MFA_ACTIVE_KEY_ID: 'drill_mfa', AUTH_EMAIL_KEYS: JSON.stringify({ drill_mail: rnd() }), AUTH_EMAIL_ACTIVE_KEY_ID: 'drill_mail', UNSUBSCRIBE_SIGNING_KEY: rnd() };
    const dist = path.resolve(__dirname, '../../dist');
    const sealed = (() => {
      const saved = { ...process.env }; Object.assign(process.env, appKeys);
      try {
        const { encryptCredentials } = require(path.join(dist, 'sending/security.js'));
        const { encryptMfa } = require(path.join(dist, 'auth/crypto.js'));
        const { sealMail } = require(path.join(dist, 'auth/security-settings.js'));
        process.env.SMTP_ACTIVE_KEY_ID = 'drill_v1'; const r1 = encryptCredentials('w1', 'relay1', { password: 'drill-only' });
        process.env.SMTP_ACTIVE_KEY_ID = 'drill_v2'; const r2 = encryptCredentials('w1', 'relay2', { password: 'drill-only' });
        return { r1, r2, mfa: encryptMfa('u1', 'JBSWY3DPEHPK3PXP'), mail: sealMail('mail1', { to: 'drill1@example.test' }) };
      } finally { for (const k of Object.keys(appKeys)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    })();
    source.sql(db, `
      INSERT INTO "SmtpRelayConnection"(id,"workspaceId",label,host,port,"tlsMode",credentials,"updatedAt") VALUES ('relay1','w1','old key','smtp.example.test',587,'STARTTLS','${sealed.r1}',now()),('relay2','w1','new key','smtp.example.test',587,'STARTTLS','${sealed.r2}',now());
      UPDATE "User" SET "mfaSecret"='${sealed.mfa}', "mfaEnabledAt"=now() WHERE id='u1';
      INSERT INTO "AuthMail"(id,"userId",kind) VALUES ('mail1','u1','VERIFY_EMAIL');
      INSERT INTO "AuthMailEnvelope"("jobId","payloadCiphertext","expiresAt") VALUES ('mail1','${sealed.mail}',now()+interval '1 day');`);

    // Backups run through the dedicated read-only role, exactly as in production.
    source.psqlFile(db, path.join(__dirname, 'sql/readonly-roles.sql'));
    const bkPass = crypto.randomBytes(24).toString('hex'); source.addSecret(bkPass);
    source.sql(db, `ALTER ROLE emailgenz_backup PASSWORD '${bkPass}';`);
    const backupUrl = source.url(db, 'emailgenz_backup', bkPass).replace(/\?.*$/, '');
    const key = crypto.randomBytes(32).toString('base64'), wrongKey = crypto.randomBytes(32).toString('base64');
    source.addSecret(key);
    const outDir = path.join(source.root, 'backups');

    // 1. Encrypted backup.
    const b = runBackup({ BACKUP_DATABASE_URL: backupUrl, BACKUP_ENCRYPTION_KEY: key }, outDir);
    record('backup completes through emailgenz_backup (read-only role)', b.status === 0 && b.json.ok, b.json.error || '');
    if (!b.json.ok) throw Error('backup failed; cannot continue');
    const manifestPath = b.json.manifest;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    record('backup is encrypted (no plaintext SQL markers in file)', manifest.encryption && !fs.readFileSync(path.join(outDir, manifest.file)).includes('PGDMP'));
    record('manifest records contacts=200 and every migration', manifest.tables.Contact === 200 && manifest.migrations.length === fs.readdirSync(path.resolve(__dirname, '../../prisma/migrations')).filter(n => /^\d{14}_/.test(n)).length);

    // 2. Writes after the backup must not appear in the restore.
    source.sql(db, `INSERT INTO "Contact"(id,"workspaceId",email,"normalizedEmail","updatedAt") SELECT 'late'||g,'w1','late'||g||'@example.test','late'||g||'@example.test',now() FROM generate_series(1,50) g; UPDATE "Workspace" SET name='changed after backup';`);

    // 3. Restore into a separate new cluster and verify.
    const result = await verify({ manifestPath, port: RESTORE_PORT, key, appKeys });
    record('restore into a new cluster passes every check', result.passed === true);
    const kc = result.keyCheck, ok = l => kc.checks.find(c => c.label === l).ok;
    record('restored encrypted data decrypts with the right keys (2 SMTP key generations, MFA, account mail)', kc.passed && ok('SMTP relay credentials') === 2 && ok('MFA secrets') === 1 && ok('Queued account emails') === 1);
    await expectFailure('a wrong MFA key is caught by the key check', () => verify({ manifestPath, port: RESTORE_PORT, key, appKeys: { ...appKeys, AUTH_MFA_KEYS: JSON.stringify({ drill_mfa: rnd() }) } }), /Key check failed/, record);
    record('restore reflects the backup moment, not later writes', manifest.tables.Contact === 200 && result.totals.rows === manifest.totals.rows);
    record('restored copy deleted after verification', result.restoredCopy === 'deleted');
    summary = { manifest: path.basename(manifestPath), bytes: manifest.bytes, tables: result.totals.tables, rows: result.totals.rows, migrations: result.totals.migrations, constraints: result.totals.constraints, checks: result.checks };

    // 4. Negative cases.
    await expectFailure('wrong key is rejected', () => verify({ manifestPath, port: RESTORE_PORT, key: wrongKey }), /not the key/, record);
    await expectFailure('missing key is rejected', () => verify({ manifestPath, port: RESTORE_PORT, key: '' }), /BACKUP_ENCRYPTION_KEY/, record);
    const tamperDir = path.join(source.root, 'tampered'); fs.mkdirSync(tamperDir);
    const tFile = path.join(tamperDir, manifest.file), tManifest = path.join(tamperDir, path.basename(manifestPath));
    fs.copyFileSync(path.join(outDir, manifest.file), tFile);
    const bytes = fs.readFileSync(tFile); bytes[Math.floor(bytes.length / 2)] ^= 0x01; fs.writeFileSync(tFile, bytes);
    fs.writeFileSync(tManifest, JSON.stringify(manifest));
    await expectFailure('one flipped bit is detected by checksum', () => verify({ manifestPath: tManifest, port: RESTORE_PORT, key }), /Integrity check failed/, record);
    const forged = { ...manifest, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    fs.writeFileSync(tManifest, JSON.stringify(forged));
    await expectFailure('flipped bit with forged manifest is detected by decryption', () => verify({ manifestPath: tManifest, port: RESTORE_PORT, key }), /decryption failed/, record);
    const noKey = runBackup({ BACKUP_DATABASE_URL: backupUrl }, outDir);
    record('backup without encryption key is refused', noKey.status !== 0 && /BACKUP_ENCRYPTION_KEY is required/.test(noKey.json.error || ''));
    const inRepo = runBackup({ BACKUP_DATABASE_URL: backupUrl, BACKUP_ENCRYPTION_KEY: key }, path.resolve(__dirname, '../../.backup-drill-should-not-exist'));
    record('backup inside the git repository is refused', inRepo.status !== 0 && /inside the git repository/.test(inRepo.json.error || '') && !fs.existsSync(path.resolve(__dirname, '../../.backup-drill-should-not-exist')));
    record('no plaintext dump left in backup folder', fs.readdirSync(outDir).every(n => !n.endsWith('.dump') && !n.endsWith('.partial')));
  } finally {
    const s = source.stop({ remove: true });
    const failed = !checks.length || checks.some(c => !c.ok);
    console.log(JSON.stringify({ drill: 'backup-restore', passed: !failed, checks: checks.length, ok: checks.filter(c => c.ok).length, failedChecks: checks.filter(c => !c.ok).map(c => c.name), restore: summary, clusterRemoved: s.removed }, null, 1));
    if (process.env.DRILL_VERBOSE) for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name);
    if (failed) process.exitCode = 1;
  }
}

main().catch(e => { console.error(JSON.stringify({ drill: 'backup-restore', passed: false, error: String(e.message || e) })); process.exitCode = 1; });
