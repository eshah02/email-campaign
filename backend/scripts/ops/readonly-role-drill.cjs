#!/usr/bin/env node
// Proves readonly-roles.sql on a disposable cluster with the full EmailGenZ schema.
// No production access. Exit code 0 only if every check passes.
'use strict';
const path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto');
const { createCluster } = require('./pg-local.cjs');

const SQL_FILE = path.join(__dirname, 'sql/readonly-roles.sql');

async function main() {
  const cluster = await createCluster({ label: 'readonly-drill' });
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) console.error('FAIL ' + name + (detail ? ': ' + detail : '')); };
  let failed = true;
  try {
    const db = cluster.createDatabase('readonly_drill');
    cluster.prisma(['migrate', 'deploy'], db);
    const tableCount = Number(cluster.sql(db, `SELECT count(*) FROM pg_tables WHERE schemaname='public';`).stdout);
    cluster.sql(db, `INSERT INTO "User"(id,email,"passwordHash","mfaSecret") VALUES ('u-drill','drill@example.test','drill-hash-not-real','drill-mfa-not-real');
                     INSERT INTO "Workspace"(id,name,slug) VALUES ('w-drill','Drill workspace','drill');`);

    // Before passwords exist, neither role can log in.
    cluster.psqlFile(db, SQL_FILE);
    for (const role of ['emailgenz_readonly', 'emailgenz_backup']) {
      const r = cluster.sql(db, 'SELECT 1;', { user: role, password: 'not-the-password', allowError: true });
      record(`${role}: cannot log in before a password is set`, r.status !== 0);
    }
    cluster.psqlFile(db, SQL_FILE); // idempotent re-run
    record('script is idempotent (second run succeeded)', true);

    const roPass = crypto.randomBytes(24).toString('hex'), bkPass = crypto.randomBytes(24).toString('hex');
    cluster.addSecret(roPass); cluster.addSecret(bkPass);
    cluster.sql(db, `ALTER ROLE emailgenz_readonly PASSWORD '${roPass}'; ALTER ROLE emailgenz_backup PASSWORD '${bkPass}';`);

    const as = (role, q) => cluster.sql(db, q, { user: role, password: role === 'emailgenz_readonly' ? roPass : bkPass, allowError: true });
    const code = r => (r.stderr.match(/ERROR:\s+([0-9A-Z]{5})/) || [])[1] || (r.status === 0 ? 'ok' : 'error');
    const expect = (role, name, q, want, check) => {
      const r = as(role, q), got = code(r);
      const ok = got === want && (!check || check(r.stdout));
      record(`${role}: ${name} -> ${want === 'ok' ? 'allowed' : 'denied (' + want + ')'}`, ok, ok ? '' : `got ${got}`);
    };
    const RO = 'emailgenz_readonly', RW = 'SET default_transaction_read_only = off; ';

    // Allowed: inspection.
    expect(RO, 'select safe columns', `SELECT id, email FROM "User";`, 'ok', o => o === 'u-drill|drill@example.test');
    expect(RO, 'count rows', `SELECT count(*) FROM "Workspace";`, 'ok', o => o === '1');
    expect(RO, 'list tables (schema inspection)', `SELECT count(*) FROM pg_tables WHERE schemaname='public';`, 'ok', o => Number(o) === tableCount);
    expect(RO, 'describe columns (schema inspection)', `SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relname='User' AND a.attnum>0;`, 'ok', o => Number(o) > 5);
    expect(RO, 'read migration history', `SELECT count(*) FROM "_prisma_migrations";`, 'ok', o => Number(o) > 0);
    expect(RO, 'session is read-only by default', `SHOW default_transaction_read_only;`, 'ok', o => o === 'on');

    // Denied: secrets.
    for (const [t, c] of [['User', 'passwordHash'], ['User', 'mfaSecret'], ['AuthSession', 'tokenHash'], ['SmtpRelayConnection', 'credentials'], ['GoogleEmailConnection', 'encryptedTokens'], ['AuthMailEnvelope', 'payloadCiphertext'], ['Invitation', 'tokenHash'], ['GoogleOAuthState', 'encryptedVerifier']])
      expect(RO, `read secret column ${t}.${c}`, `SELECT "${c}" FROM "${t}" LIMIT 1;`, '42501');
    expect(RO, 'SELECT * on a table with secrets', `SELECT * FROM "User";`, '42501');

    // Denied: writes, layer 1 (read-only transaction).
    const writes = [
      ['INSERT', `INSERT INTO "Workspace"(id,name,slug) VALUES ('w2','x','x2');`],
      ['UPDATE', `UPDATE "Workspace" SET name='changed';`],
      ['DELETE', `DELETE FROM "Workspace";`],
      ['TRUNCATE', `TRUNCATE "Workspace" CASCADE;`],
      ['CREATE TABLE', `CREATE TABLE public.drill_x(id int);`],
      ['ALTER TABLE', `ALTER TABLE "Workspace" ADD COLUMN drill_x int;`],
      ['DROP TABLE', `DROP TABLE "Workspace" CASCADE;`],
    ];
    for (const [n, q] of writes) expect(RO, `${n} (read-only transaction)`, q, '25006');
    // Denied: writes, layer 2 (privileges), with the read-only default switched off.
    for (const [n, q] of writes) expect(RO, `${n} (read-only switched off)`, RW + q, '42501');
    for (const [n, q] of [
      ['CREATE SCHEMA', `CREATE SCHEMA drill_x;`],
      ['CREATE ROLE', `CREATE ROLE drill_x;`],
      ['SET ROLE to owner', `SET ROLE ${cluster.owner};`],
      ['COPY FROM PROGRAM', `COPY "Workspace" FROM PROGRAM 'echo';`],
      ['read server files', `SELECT pg_read_file('postgresql.conf');`],
    ]) expect(RO, n, RW + q, '42501');

    // Backup role: full read for pg_dump, no writes.
    const BK = 'emailgenz_backup';
    expect(BK, 'read all columns (needed for complete backups)', `SELECT "passwordHash" FROM "User";`, 'ok', o => o === 'drill-hash-not-real');
    expect(BK, 'INSERT (read-only transaction)', writes[0][1], '25006');
    expect(BK, 'INSERT (read-only switched off)', RW + writes[0][1], '42501');
    expect(BK, 'DROP TABLE (read-only switched off)', RW + writes[6][1], '42501');
    const dumpFile = path.join(cluster.root, 'backup-role.dump');
    const dump = cluster.native('pg_dump', ['-Fc', '-f', dumpFile], { env: cluster.pgEnv(db, BK, bkPass) });
    record(`${BK}: pg_dump of the whole database succeeds`, dump.status === 0 && fs.statSync(dumpFile).size > 0, dump.status ? cluster.redact(dump.stderr).slice(-300) : '');

    // A new table (future migration) stays invisible until the script is re-run, and a new
    // secret column stays hidden after it.
    cluster.sql(db, `CREATE TABLE "DrillNewTable"(id text PRIMARY KEY, note text, "apiTokenHash" text); INSERT INTO "DrillNewTable" VALUES ('n1','visible','hidden');`);
    expect(RO, 'new table before re-run', `SELECT note FROM "DrillNewTable";`, '42501');
    cluster.psqlFile(db, SQL_FILE);
    expect(RO, 'new table after re-run', `SELECT note FROM "DrillNewTable";`, 'ok', o => o === 'visible');
    expect(RO, 'new secret column after re-run', `SELECT "apiTokenHash" FROM "DrillNewTable";`, '42501');

    // The live-database verifier (used on staging/production) must pass here too.
    const verifier = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, 'readonly-verify.cjs')], { env: { ...require('./pg-local.cjs').cleanEnv(), PG_BIN: process.env.PG_BIN || '', READONLY_DATABASE_URL: cluster.url(db, RO, roPass).replace(/\?.*$/, '') }, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    record('readonly-verify.cjs (live-database verifier) passes', verifier.status === 0 && /VERIFIED: 21\/21/.test(verifier.stdout), verifier.status === 0 ? '' : cluster.redact(verifier.stdout + verifier.stderr).split('\n').filter(l => /FAIL|ERROR/.test(l)).join('; '));
    const wrongUser = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, 'readonly-verify.cjs')], { env: { ...require('./pg-local.cjs').cleanEnv(), READONLY_DATABASE_URL: cluster.url(db, 'emailgenz_backup', bkPass).replace(/\?.*$/, '') }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    record('readonly-verify.cjs refuses non-readonly credentials', wrongUser.status === 2);

    // Application data unchanged by every attempt above.
    record('application data unchanged', cluster.sql(db, `SELECT (SELECT count(*) FROM "Workspace")||','||(SELECT name FROM "Workspace")||','||(SELECT count(*) FROM pg_tables WHERE schemaname='public');`).stdout === `1,Drill workspace,${tableCount + 1}`);
    failed = checks.some(c => !c.ok);
  } finally {
    const s = cluster.stop({ remove: true });
    const passed = checks.filter(c => c.ok).length;
    console.log(JSON.stringify({ drill: 'readonly-roles', passed: !failed, checks: checks.length, ok: passed, failedChecks: checks.filter(c => !c.ok).map(c => c.name), clusterRemoved: s.removed }, null, 1));
    if (process.env.DRILL_VERBOSE) for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name);
    if (failed) process.exitCode = 1;
  }
}

main().catch(e => { console.error(JSON.stringify({ drill: 'readonly-roles', passed: false, error: String(e.message || e) })); process.exitCode = 1; });
