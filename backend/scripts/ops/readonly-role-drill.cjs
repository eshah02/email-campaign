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

    // Auto-grant event trigger (readonly-autogrant.sql): future migrations keep the role in step
    // without table-wide default privileges, and a failure inside it never blocks a migration.
    const AUTO = path.join(__dirname, 'sql/readonly-autogrant.sql');
    cluster.psqlFile(db, AUTO);
    cluster.psqlFile(db, AUTO); // idempotent re-run
    record('auto-grant: script is idempotent', Number(cluster.sql(db, `SELECT count(*) FROM pg_event_trigger WHERE evtname='emailgenz_readonly_autogrant';`).stdout) === 1);
    cluster.sql(db, `CREATE TABLE "DrillAutoTable"(id text PRIMARY KEY, label text, "refreshTokenHash" text); INSERT INTO "DrillAutoTable" VALUES ('a1','auto','hidden');`);
    expect(RO, 'auto-grant: new table readable without a re-run', `SELECT label FROM "DrillAutoTable";`, 'ok', o => o === 'auto');
    expect(RO, 'auto-grant: new secret column stays hidden', `SELECT "refreshTokenHash" FROM "DrillAutoTable";`, '42501');
    cluster.sql(db, `ALTER TABLE "Workspace" ADD COLUMN "drillNote" text, ADD COLUMN "drillApiSecret" text;`);
    expect(RO, 'auto-grant: new column on an existing table readable', `SELECT "drillNote" FROM "Workspace";`, 'ok');
    expect(RO, 'auto-grant: new secret column on an existing table hidden', `SELECT "drillApiSecret" FROM "Workspace";`, '42501');
    cluster.sql(db, `ALTER TABLE "Workspace" RENAME COLUMN "drillNote" TO "drillNoteToken";`);
    expect(RO, 'auto-grant: column renamed to a sensitive name loses access', `SELECT "drillNoteToken" FROM "Workspace";`, '42501');
    expect(RO, 'auto-grant: grants nothing outside schema public', `SELECT has_schema_privilege('emailgenz_ops', 'USAGE');`, 'ok', o => o === 'f');
    // Warning-only path, exercised for real: drill_ddl creates (so owns) a table, then ONE ALTER adds a
    // column and hands the table to drill_other. drill_ddl may SET ROLE drill_other (needed for OWNER TO)
    // but does not inherit its privileges, so at ddl_command_end it can no longer grant on the table:
    // the trigger's GRANT is refused, and the DDL must still succeed with only a WARNING.
    cluster.addSecret('drill-ddl-not-real');
    cluster.sql(db, `CREATE ROLE drill_ddl LOGIN PASSWORD 'drill-ddl-not-real'; CREATE ROLE drill_other NOLOGIN;
                     GRANT CREATE ON SCHEMA public TO drill_ddl, drill_other; GRANT drill_other TO drill_ddl WITH INHERIT FALSE, SET TRUE;`);
    const asDdl = (q) => cluster.sql(db, q, { user: 'drill_ddl', password: 'drill-ddl-not-real', allowError: true });
    const created = asDdl(`CREATE TABLE public."DrillForeignOwner"(id int, note text);`);
    record('auto-grant: table created by a non-owner-of-schema role is auto-granted', created.status === 0 && as(RO, `SELECT note FROM "DrillForeignOwner";`).status === 0);
    const handed = asDdl(`ALTER TABLE public."DrillForeignOwner" ADD COLUMN extra text, OWNER TO drill_other;`);
    record('auto-grant: DDL whose runner can no longer grant still succeeds', handed.status === 0, handed.status ? cluster.redact(handed.stderr).slice(-200) : '');
    record('auto-grant: the refused grant is reported as a WARNING', /WARNING/.test(handed.stderr), handed.stderr.slice(-120));
    record('auto-grant: ownership really moved (grant was genuinely impossible)', cluster.sql(db, `SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname='DrillForeignOwner';`).stdout === 'drill_other');
    expect(RO, 'auto-grant: column added while the grant was refused stays unreadable', `SELECT extra FROM "DrillForeignOwner";`, '42501');
    cluster.psqlFile(db, SQL_FILE);
    expect(RO, 'readonly-roles.sql re-run repairs the refused grant', `SELECT extra FROM "DrillForeignOwner";`, 'ok');

    // Sensitive-name rule: targeted secret names hidden, ordinary business names readable.
    cluster.sql(db, `CREATE TABLE "DrillNames"(id text PRIMARY KEY, "apiKey" text, "dkimPrivateKey" text, "signingKey" text, "otpCode" text, totp text, "userPin" text, "ownerKey" text, "idempotencyKey" text, "webhookPublicKey" text, mapping text, pinned boolean, footprint text);`);
    for (const c of ['apiKey', 'dkimPrivateKey', 'signingKey', 'otpCode', 'totp', 'userPin']) expect(RO, `sensitive name hidden: ${c}`, `SELECT "${c}" FROM "DrillNames";`, '42501');
    expect(RO, 'ordinary names readable: ownerKey, idempotencyKey, webhookPublicKey, mapping, pinned, footprint', `SELECT "ownerKey", "idempotencyKey", "webhookPublicKey", mapping, pinned, footprint FROM "DrillNames";`, 'ok');
    const ruleOf = (f) => (fs.readFileSync(path.join(__dirname, f), 'utf8').match(/'(\(hash\|secret[^']*)'/) || [])[1];
    const rules = ['sql/readonly-roles.sql', 'sql/readonly-autogrant.sql', 'readonly-verify.cjs', 'readonly-role-drill.cjs'].map(ruleOf);
    record('sensitive-name rule identical in all four files', rules.every(r => r && r === rules[0]), rules.map(r => (r || 'missing').length).join(','));

    // Full migration chain on a second database with only the trigger installed: every migration
    // must apply, and the role must end up with exactly the column rule of readonly-roles.sql.
    const chain = cluster.createDatabase('readonly_drill_chain');
    cluster.psqlFile(chain, AUTO);
    const migrate = cluster.prisma(['migrate', 'deploy'], chain, { allowError: true });
    record('auto-grant: full prisma migrate deploy succeeds with the trigger installed', migrate.status === 0, migrate.status ? (migrate.stderr || migrate.stdout).slice(-300) : '');
    const SENS = `'(hash|secret|token|password|ciphertext|encrypted|credential|verifier|private_?key|api_?key|signing_?key|access_?key|^otp|otp$|otp_?code|^pin($|_)|pin$|pin_?code)'`;
    const cover = cluster.sql(chain, `SELECT count(*) FILTER (WHERE a.attname !~* ${SENS} AND NOT has_column_privilege('emailgenz_readonly', c.oid, a.attnum, 'SELECT')) || ',' || count(*) FILTER (WHERE a.attname ~* ${SENS} AND has_column_privilege('emailgenz_readonly', c.oid, a.attnum, 'SELECT')) || ',' || count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND a.attnum > 0 AND NOT a.attisdropped;`).stdout.split(',');
    record('auto-grant: after the full chain every non-sensitive column is readable', cover[0] === '0' && Number(cover[2]) > 900, `missing ${cover[0]} of ${cover[2]}`);
    record('auto-grant: after the full chain no sensitive column is readable', cover[1] === '0', `exposed ${cover[1]}`);
    cluster.sql(db, `DROP TABLE "DrillAutoTable"; DROP TABLE public."DrillForeignOwner"; DROP TABLE "DrillNames"; ALTER TABLE "Workspace" DROP COLUMN "drillNoteToken", DROP COLUMN "drillApiSecret";`);

    // The live-database verifier (used on staging/production) must pass here too.
    const verifier = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, 'readonly-verify.cjs')], { env: { ...require('./pg-local.cjs').cleanEnv(), PG_BIN: process.env.PG_BIN || '', READONLY_DATABASE_URL: cluster.url(db, RO, roPass).replace(/\?.*$/, '') }, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    record('readonly-verify.cjs (live-database verifier) passes', verifier.status === 0 && /VERIFIED: 33\/33/.test(verifier.stdout), verifier.status === 0 ? '' : cluster.redact(verifier.stdout + verifier.stderr).split('\n').filter(l => /FAIL|ERROR/.test(l)).join('; '));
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
