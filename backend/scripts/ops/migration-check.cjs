#!/usr/bin/env node
// Database migration check (CI and local). Disposable cluster only.
//   1. every migration applies to an empty database (prisma migrate deploy)
//   2. prisma migrate status reports the database up to date
//   3. applied migrations == migration folders
//   4. no drift: migrations produce exactly what schema.prisma describes
//   5. destructive SQL scan: statements that can lose or rewrite production data.
//      Migrations up to BASELINE (already deployed before Phase 5) are reported only.
//      A newer migration with such statements fails unless it contains the line
//        -- emailgenz: destructive-change-reviewed
//      which records that a backup + rollback plan was prepared (docs/operations/recovery-and-rollback.md).
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createCluster } = require('./pg-local.cjs');

const BASELINE = '20261127180000';
const MARKER = /^--\s*emailgenz:\s*destructive-change-reviewed\s*$/im;
const RULES = [
  ['drops a table, column, schema or type', /\bDROP\s+(TABLE|COLUMN|SCHEMA|TYPE)\b/i],
  ['changes a column type', /\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i],
  ['deletes or truncates rows', /\b(TRUNCATE|DELETE\s+FROM)\b/i],
  ['rewrites existing rows', /\bUPDATE\s+("?\w+"?\.)?"?\w+"?\s+SET\b/i],
  ['renames a table or column', /\bRENAME\s+(COLUMN\s+|TO\s+)/i],
];
const migrationsDir = path.resolve(__dirname, '../../prisma/migrations');

function scan() {
  const dirs = fs.readdirSync(migrationsDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  const findings = [];
  for (const d of dirs) {
    const sql = fs.readFileSync(path.join(migrationsDir, d, 'migration.sql'), 'utf8');
    const code = sql.replace(/--[^\n]*/g, '');
    const hits = RULES.filter(([, re]) => re.test(code)).map(([label]) => label);
    if (hits.length) findings.push({ migration: d, risks: hits, reviewed: MARKER.test(sql), newSinceBaseline: d.slice(0, 14) > BASELINE });
  }
  return { dirs, findings };
}

async function main() {
  const report = { checks: {} };
  const { dirs, findings } = scan();
  const blocking = findings.filter(f => f.newSinceBaseline && !f.reviewed);
  report.destructive = { baseline: BASELINE, findings, blocking: blocking.map(f => f.migration) };

  const cluster = await createCluster({ label: 'migration-check' });
  let failed = true;
  try {
    const db = cluster.createDatabase('migration_check');
    const shadow = cluster.createDatabase('migration_shadow');
    cluster.prisma(['migrate', 'deploy'], db);
    report.checks.deploy = 'pass';
    const status = cluster.prisma(['migrate', 'status'], db, { allowError: true });
    if (status.status !== 0) throw Error('migrate status not clean: ' + (status.stdout + status.stderr).slice(-600));
    report.checks.status = 'pass';
    const applied = Number(cluster.sql(db, `SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`).stdout);
    if (applied !== dirs.length) throw Error(`applied ${applied} migrations, repository has ${dirs.length}`);
    report.checks.count = `pass (${applied})`;
    report.tables = Number(cluster.sql(db, `SELECT count(*) FROM pg_tables WHERE schemaname='public';`).stdout);
    const diff = cluster.prisma(['migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema-datamodel', 'prisma/schema.prisma', '--shadow-database-url', cluster.url(shadow), '--script', '--exit-code'], db, { allowError: true });
    if (diff.status === 2) throw Error('schema.prisma and migrations disagree. Missing migration SQL:\n' + diff.stdout.slice(0, 2000));
    if (diff.status !== 0) throw Error('migrate diff failed: ' + (diff.stderr || diff.stdout).slice(-600));
    report.checks.drift = 'pass (schema.prisma matches migrations)';
    if (blocking.length) throw Error('Destructive migration without review marker: ' + blocking.map(f => `${f.migration} (${f.risks.join(', ')})`).join('; '));
    report.checks.destructive = `pass (${findings.length} historical findings reported, none blocking)`;
    failed = false;
  } finally {
    cluster.stop({ remove: true });
    report.passed = !failed;
    console.log(JSON.stringify(report, null, 1));
    if (failed) process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(JSON.stringify({ passed: false, error: String(e.message || e) })); process.exitCode = 1; });
module.exports = { scan, RULES, MARKER, BASELINE };
