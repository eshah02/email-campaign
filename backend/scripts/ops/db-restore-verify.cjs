#!/usr/bin/env node
// Restore an EmailGenZ backup into a NEW disposable local cluster and prove it is complete.
//
//   BACKUP_ENCRYPTION_KEY=...  node scripts/ops/db-restore-verify.cjs --manifest <file.manifest.json> [--keep]
//     [--expect-tables N] [--expect-migrations N]
//
// Never connects to production or to port 5432. Checks, in order:
//   1. file sha256 matches the manifest (detects corruption in storage/transfer)
//   2. decryption authenticates (wrong key or any altered byte fails)
//   3. the dump converts to SQL (pg_restore -f) and that script runs in ONE transaction with
//      ON_ERROR_STOP into an empty database. Only Railway's pg_attver column-option statements are
//      removed first (restore-filter.cjs, exact pattern, count reported); any other error fails
//   4. applied migrations, table set and EVERY table's row count equal the manifest
//   5. all constraints restored and validated
//   6. reports which repository migrations the backup does not contain (app compatibility)
//   7. when the backup holds exactly the repository's migrations, the restored schema has no drift
//      from prisma/schema.prisma (prisma migrate diff --exit-code)
// The restored cluster contains real data when run on a production backup: it lives in a
// private directory and is deleted afterwards unless --keep is given.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const fmt = require('./backup-format.cjs');
const { createCluster } = require('./pg-local.cjs');
const { filterFile } = require('./restore-filter.cjs');

function count(v, name) { if (!/^\d{1,6}$/.test(String(v))) throw Error(`${name} needs a whole number`); return Number(v); }

/**
 * Restore a custom-format dump into db: pg_restore -f writes the SQL script, restore-filter removes
 * only pg_attver column-option statements, then psql runs it in one transaction and stops at the
 * first error. Both intermediate scripts hold backup data and are deleted before returning.
 */
async function restoreDump(cluster, db, dumpFile) {
  const script = path.join(cluster.root, 'restore.sql'), filtered = path.join(cluster.root, 'restore.filtered.sql');
  try {
    const conv = cluster.native('pg_restore', ['--no-owner', '--no-acl', '-f', script, dumpFile]);
    if (conv.status !== 0) throw Error('pg_restore could not read the dump: ' + cluster.redact(conv.stderr).trim().slice(-800));
    const filter = await filterFile(script, filtered);
    return { ...applyScript(cluster, db, filtered), ...filter };
  } finally {
    for (const f of [script, filtered]) fs.rmSync(f, { force: true });
  }
}

/** Run a restore script atomically; any SQL error fails (ON_ERROR_STOP, single transaction). */
function applyScript(cluster, db, file) {
  const r = cluster.native('psql', ['-X', '-q', '-w', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', file], { env: cluster.pgEnv(db) });
  if (r.status !== 0) throw Error('restore failed: ' + cluster.redact(r.stderr).trim().slice(-800));
  return { restored: true };
}

function args(argv) {
  const out = { keep: false, port: undefined, checkKeys: false, expectTables: undefined, expectMigrations: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--manifest') out.manifest = argv[++i];
    else if (a === '--keep') out.keep = true;
    else if (a === '--check-keys') out.checkKeys = true;
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--expect-tables') out.expectTables = count(argv[++i], a);
    else if (a === '--expect-migrations') out.expectMigrations = count(argv[++i], a);
    else throw Error(`Unknown argument ${a}`);
  }
  if (!out.manifest) throw Error('--manifest <file> is required');
  return out;
}

async function verify({ manifestPath, keep = false, port, key = process.env.BACKUP_ENCRYPTION_KEY, log = () => {}, appKeys = null, expectTables, expectMigrations }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.format !== 'emailgenz-backup/1') throw Error('Unknown backup manifest format');
  const file = path.join(path.dirname(manifestPath), path.basename(manifest.file));
  const result = { manifest: path.basename(manifestPath), label: manifest.label, snapshotTakenAt: manifest.snapshotTakenAt, checks: {} };

  const stored = await fmt.sha256File(file);
  if (stored.sha256 !== manifest.sha256 || stored.bytes !== manifest.bytes) throw Error('Integrity check failed: backup file does not match its manifest checksum');
  result.checks.fileChecksum = 'pass';
  log('checksum ok');

  const cluster = await createCluster({ label: 'restore-verify', port });
  let failed = true;
  try {
    let dumpFile = file;
    if (manifest.encryption) {
      const k = fmt.parseKey(key);
      if (fmt.keyFingerprint(k) !== manifest.encryption.keyFingerprint) throw Error('BACKUP_ENCRYPTION_KEY is not the key this backup was encrypted with');
      dumpFile = path.join(cluster.root, 'restore.dump');
      const plain = await fmt.decryptFile(file, dumpFile, k);
      if (plain.sha256 !== manifest.dump.sha256) throw Error('Integrity check failed: decrypted dump does not match manifest');
      result.checks.decryption = 'pass';
    }
    log('decrypted ok');

    const db = cluster.createDatabase('restore_verify');
    const restore = await restoreDump(cluster, db, dumpFile);
    result.checks.pgRestore = 'pass (single transaction, stop on first error)';
    result.checks.excludedStatements = { rule: 'ALTER TABLE ONLY <table> ALTER COLUMN <column> SET (pg_attver=N); only', count: restore.excluded, sample: restore.sample };
    log(`restored (${restore.excluded} pg_attver column-option statements excluded)`);

    const hasMigrations = cluster.sql(db, `SELECT to_regclass('public."_prisma_migrations"') IS NOT NULL;`).stdout === 't';
    const migrations = hasMigrations ? JSON.parse(cluster.sql(db, `SELECT coalesce(json_agg(migration_name ORDER BY migration_name),'[]') FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`).stdout) : [];
    if (JSON.stringify(migrations) !== JSON.stringify(manifest.migrations)) throw Error('Restored migrations differ from the manifest');
    if (expectMigrations !== undefined && migrations.length !== expectMigrations) throw Error(`Expected ${expectMigrations} migrations, restored ${migrations.length}`);
    result.checks.migrations = `pass (${migrations.length})`;

    const tables = JSON.parse(cluster.sql(db, `SELECT coalesce(json_object_agg(table_name, n ORDER BY table_name),'{}') FROM (SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') t;`).stdout);
    const expected = manifest.tables, mismatches = [];
    for (const t of new Set([...Object.keys(expected), ...Object.keys(tables)])) if (String(expected[t]) !== String(tables[t])) mismatches.push(`${t}: expected ${expected[t] ?? 'missing'}, restored ${tables[t] ?? 'missing'}`);
    if (mismatches.length) throw Error('Row counts differ from manifest: ' + mismatches.slice(0, 10).join('; '));
    const rows = Object.values(tables).reduce((a, b) => a + Number(b), 0);
    if (expectTables !== undefined && Object.keys(tables).length !== expectTables) throw Error(`Expected ${expectTables} tables, restored ${Object.keys(tables).length}`);
    result.checks.tables = `pass (${Object.keys(tables).length} tables)`;
    result.checks.rowCounts = `pass (${rows} rows, every table matches)`;

    const invalid = Number(cluster.sql(db, `SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated;`).stdout);
    const constraints = Number(cluster.sql(db, `SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public';`).stdout);
    if (invalid !== 0) throw Error(`${invalid} constraints were not validated after restore`);
    result.checks.constraints = `pass (${constraints} constraints valid)`;

    const repoMigrations = fs.readdirSync(path.resolve(__dirname, '../../prisma/migrations'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    result.compatibility = {
      repositoryMigrationsNotInBackup: repoMigrations.filter(m => !migrations.includes(m)),
      backupMigrationsNotInRepository: migrations.filter(m => !repoMigrations.includes(m)),
    };
    if (!result.compatibility.repositoryMigrationsNotInBackup.length && !result.compatibility.backupMigrationsNotInRepository.length) {
      const diff = cluster.prisma(['migrate', 'diff', '--from-url', cluster.url(db), '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], db, { allowError: true });
      if (diff.status === 2) throw Error('Restored schema differs from prisma/schema.prisma');
      if (diff.status !== 0) throw Error('Schema comparison failed: ' + (diff.stderr || diff.stdout).slice(-400));
      result.checks.schema = 'pass (no drift from prisma/schema.prisma)';
    } else result.checks.schema = 'skipped (backup and repository migrations differ)';
    result.totals = { tables: Object.keys(tables).length, rows, migrations: migrations.length, constraints };

    // Optional: prove the supplied application keys decrypt every encrypted value in this copy.
    if (appKeys) {
      const { checkKeys } = require('./key-check.cjs');
      const query = sql => { const out = cluster.sql(db, sql).stdout; return out ? out.split(/\r?\n/).map(l => l.split('|')) : []; };
      result.keyCheck = checkKeys({ query, keys: appKeys });
      if (!result.keyCheck.passed) throw Object.assign(Error('Key check failed: some encrypted data cannot be decrypted with the supplied keys'), { keyCheck: result.keyCheck });
      log('key check ok');
    }
    result.passed = true;
    failed = false;
    return result;
  } finally {
    const stopped = cluster.stop({ remove: !keep || failed });
    result.restoredCopy = keep && !failed ? `kept at ${stopped.directory} (contains backup data; delete when done)` : (stopped.removed ? 'deleted' : `not removed: ${stopped.directory}`);
  }
}

if (require.main === module) {
  const opt = args(process.argv.slice(2));
  const manifestPath = path.resolve(opt.manifest);
  let appKeys = null;
  if (opt.checkKeys) {
    appKeys = require('./key-check.cjs').keysFromEnv();
    if (!Object.keys(appKeys).length) throw Error('--check-keys needs KEYCHECK_* variables (see docs/operations/production-approval-plan.md)');
  }
  verify({ manifestPath, keep: opt.keep, port: opt.port, log: m => console.error('  ' + m), appKeys, expectTables: opt.expectTables, expectMigrations: opt.expectMigrations })
    .then(r => {
      const out = manifestPath.replace(/\.manifest\.json$/, '') + `.restore-verify-${Date.now()}.json`;
      fs.writeFileSync(out, JSON.stringify({ ...r, verifiedAt: new Date().toISOString() }, null, 2));
      console.log(JSON.stringify({ ok: true, report: out, ...r }));
    })
    .catch(e => { console.error(JSON.stringify({ ok: false, error: String(e.message || e), ...(e.keyCheck ? { keyCheck: e.keyCheck } : {}) }, null, 1)); process.exitCode = 1; });
}

module.exports = { verify, restoreDump, applyScript };
