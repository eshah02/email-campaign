#!/usr/bin/env node
// Drill for the restore input filter (restore-filter.cjs) on a disposable local cluster:
//   1. stock PostgreSQL rejects Railway's pg_attver column option (the problem is real);
//   2. after filtering, the same script restores and the exact number of statements is reported;
//   3. an unrelated SQL error, an unknown column option, or pg_attver combined with another option
//      still fails the restore, and the single transaction leaves nothing behind;
//   4. restoreDump restores an ordinary pg_dump custom-format dump end to end (0 excluded).
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createCluster } = require('./pg-local.cjs');
const { filterFile } = require('./restore-filter.cjs');
const { applyScript, restoreDump } = require('./db-restore-verify.cjs');

const BASE = [
  'SET client_min_messages = warning;',
  'CREATE TABLE public."Drill" (',
  '    id text NOT NULL,',
  '    "createdAt" timestamp(3) without time zone',
  ');',
  'ALTER TABLE ONLY public."Drill" ALTER COLUMN id SET (pg_attver=29554368);',
  'ALTER TABLE ONLY public."Drill" ALTER COLUMN "createdAt" SET (pg_attver=29554368);',
  'COPY public."Drill" (id, "createdAt") FROM stdin;',
  'a\t2026-12-08 00:00:00',
  '\\.',
];

async function main() {
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) console.error('FAIL ' + name + (detail ? ': ' + detail : '')); };
  const cluster = await createCluster({ label: 'restore-filter-drill' });
  let n = 0;
  const fresh = () => cluster.createDatabase(`drill_${++n}`);
  const write = lines => { const f = path.join(cluster.root, `script-${++n}.sql`); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
  const filtered = async lines => { const out = path.join(cluster.root, `filtered-${++n}.sql`); const r = await filterFile(write(lines), out); return { ...r, file: out }; };
  const fails = (db, file, pattern) => { try { applyScript(cluster, db, file); return 'unexpectedly succeeded'; } catch (e) { return pattern.test(e.message) ? '' : e.message.slice(-200); } };
  const tableCount = db => Number(cluster.sql(db, `SELECT count(*) FROM pg_tables WHERE schemaname='public';`).stdout);
  try {
    const raw = fresh(), rawErr = fails(raw, write(BASE), /pg_attver/);
    record('stock PostgreSQL rejects the unfiltered pg_attver statements', !rawErr, rawErr);
    record('the failed raw restore left no table behind (single transaction)', tableCount(raw) === 0);

    const ok = fresh(), f = await filtered(BASE);
    applyScript(cluster, ok, f.file);
    record('filtered script restores', cluster.sql(ok, 'SELECT count(*) FROM public."Drill";').stdout === '1');
    record('exactly 2 pg_attver statements are excluded and reported', f.excluded === 2 && f.sample.join() === 'public."Drill".id,public."Drill"."createdAt"', JSON.stringify(f));

    const cases = [
      ['an unrelated SQL error still fails the restore', [...BASE, 'SELECT * FROM public."Missing";'], /Missing|does not exist/],
      ['an unknown column option still fails the restore', [...BASE, 'ALTER TABLE ONLY public."Drill" ALTER COLUMN id SET (bogus_option=1);'], /bogus_option/],
      ['pg_attver combined with another option is not removed and fails', [...BASE, 'ALTER TABLE ONLY public."Drill" ALTER COLUMN id SET (pg_attver=1, n_distinct=5);'], /pg_attver/],
      ['pg_attver on a table the script did not create is not removed and fails', ['ALTER TABLE ONLY public."Elsewhere" ALTER COLUMN id SET (pg_attver=1);', ...BASE], /Elsewhere|does not exist/],
    ];
    for (const [name, lines, pattern] of cases) {
      const db = fresh(), err = fails(db, (await filtered(lines)).file, pattern);
      record(name, !err, err);
      record(`${name}: nothing left behind`, tableCount(db) === 0);
    }

    const src = fresh();
    cluster.sql(src, `CREATE TABLE public."Dumped"(id int PRIMARY KEY, note text); INSERT INTO public."Dumped" SELECT g, 'row '||g FROM generate_series(1,50) g;`);
    const dump = path.join(cluster.root, 'drill.dump');
    const d = cluster.native('pg_dump', ['-Fc', '-f', dump], { env: cluster.pgEnv(src) });
    if (d.status !== 0) throw Error('pg_dump failed: ' + cluster.redact(d.stderr).slice(-300));
    const dst = fresh(), r = await restoreDump(cluster, dst, dump);
    record('restoreDump restores an ordinary dump end to end with 0 exclusions', r.excluded === 0 && cluster.sql(dst, 'SELECT count(*) FROM public."Dumped";').stdout === '50');
    record('restoreDump deletes its intermediate SQL scripts', !fs.existsSync(path.join(cluster.root, 'restore.sql')) && !fs.existsSync(path.join(cluster.root, 'restore.filtered.sql')));
  } finally {
    const s = cluster.stop({ remove: true });
    const failed = !checks.length || checks.some(c => !c.ok);
    console.log(JSON.stringify({ drill: 'restore-filter', passed: !failed, checks: checks.length, ok: checks.filter(c => c.ok).length, failedChecks: checks.filter(c => !c.ok).map(c => c.name), clusterRemoved: s.removed }, null, 1));
    if (process.env.DRILL_VERBOSE) for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name);
    if (failed) process.exitCode = 1;
  }
}

main().catch(e => { console.error(JSON.stringify({ drill: 'restore-filter', passed: false, error: String(e.message || e) })); process.exitCode = 1; });
