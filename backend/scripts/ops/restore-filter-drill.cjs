#!/usr/bin/env node
// Drill for the restore input filter (restore-filter.cjs) on a disposable local cluster.
//
// Whether a server accepts the column option pg_attver is PROBED, not assumed from the version
// (observed 2026-12-08: PostgreSQL 18.6 rejects it, the 18.7 pgdg build accepts it). Then:
//   1. the filter alone removes exactly the 2 eligible statements and never a combined setting;
//   2. the filtered script restores on every server;
//   3. the unfiltered script: rejected cleanly (nothing left behind) where pg_attver is unsupported,
//      restored where it is supported (the supplied pg_attver value is not asserted: an 18.7 server
//      was observed to set its own value); a combined setting keeps n_distinct=5;
//   4. an unrelated SQL error, an unknown column option and pg_attver on a table the script did not
//      create still fail on every server, leaving nothing behind;
//   5. restoreDump restores an ordinary pg_dump custom-format dump end to end (0 excluded).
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
const COMBINED = 'ALTER TABLE ONLY public."Drill" ALTER COLUMN id SET (pg_attver=1, n_distinct=5);';

async function main() {
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) console.error('FAIL ' + name + (detail ? ': ' + detail : '')); };
  const cluster = await createCluster({ label: 'restore-filter-drill' });
  let n = 0, accepts = null;
  const fresh = () => cluster.createDatabase(`drill_${++n}`);
  const write = lines => { const f = path.join(cluster.root, `script-${++n}.sql`); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
  const filtered = async lines => { const out = path.join(cluster.root, `filtered-${++n}.sql`); const r = await filterFile(write(lines), out); return { ...r, file: out, text: fs.readFileSync(out, 'utf8') }; };
  const fails = (db, file, pattern) => { try { applyScript(cluster, db, file); return 'unexpectedly succeeded'; } catch (e) { return pattern.test(e.message) ? '' : e.message.slice(-200); } };
  const succeeds = (db, file) => { try { applyScript(cluster, db, file); return ''; } catch (e) { return e.message.slice(-200); } };
  const tableCount = db => Number(cluster.sql(db, `SELECT count(*) FROM pg_tables WHERE schemaname='public';`).stdout);
  const options = (db, column) => cluster.sql(db, `SELECT coalesce(array_to_string(attoptions, ','), '') FROM pg_attribute WHERE attrelid = 'public."Drill"'::regclass AND attname = '${column}';`).stdout;
  try {
    // 0. Probe actual support on this server.
    const probe = fresh();
    const p = cluster.sql(probe, 'CREATE TABLE public.probe (a int); ALTER TABLE ONLY public.probe ALTER COLUMN a SET (pg_attver=1);', { allowError: true });
    // cluster.sql reports SQLSTATE only; 22023 (invalid_parameter_value) is "unrecognized parameter".
    if (p.status !== 0 && !/pg_attver|\b22023\b/.test(p.stderr)) throw Error('pg_attver probe failed for another reason: ' + p.stderr.slice(-200));
    accepts = p.status === 0;
    const version = cluster.sql(probe, 'SHOW server_version;').stdout;
    record(`probe: PostgreSQL ${version} ${accepts ? 'accepts' : 'rejects'} pg_attver`, true);

    // 1. The filter alone: exactly the 2 eligible statements; a combined setting is never removed.
    const f = await filtered(BASE);
    record('filter removes exactly the 2 eligible pg_attver statements', f.excluded === 2 && f.sample.join() === 'public."Drill".id,public."Drill"."createdAt"' && !f.text.includes('pg_attver'), JSON.stringify({ excluded: f.excluded, sample: f.sample }));
    const fc = await filtered([...BASE, COMBINED]);
    record('filter never removes a combined setting (pg_attver with another option)', fc.excluded === 2 && fc.text.includes(COMBINED), `excluded ${fc.excluded}`);

    // 2. Filtered restore on every server.
    const ok = fresh(), okErr = succeeds(ok, f.file);
    record('filtered script restores', !okErr && cluster.sql(ok, 'SELECT count(*) FROM public."Drill";').stdout === '1', okErr);
    // Where pg_attver is supported the server sets it itself (observed on 18.7), so absence is only checked where unsupported.
    if (!accepts) record('pg_attver unsupported: filtered restore carries no pg_attver option', !okErr && options(ok, 'id') === '');

    // 3. Unfiltered restore: outcome depends on the probed support.
    const raw = fresh(), rawFile = write(BASE);
    if (accepts) {
      const err = succeeds(raw, rawFile);
      // The supplied pg_attver value is deliberately not asserted: the server may replace it (observed on 18.7).
      record('pg_attver supported: unfiltered script restores', !err && cluster.sql(raw, 'SELECT count(*) FROM public."Drill";').stdout === '1', err);
    } else {
      const err = fails(raw, rawFile, /pg_attver/);
      record('pg_attver unsupported: unfiltered script is rejected', !err, err);
      record('pg_attver unsupported: the rejected restore left nothing behind (single transaction)', tableCount(raw) === 0);
    }

    // The combined setting reaches the server unchanged; its outcome follows the probed support.
    const comb = fresh();
    if (accepts) {
      const err = succeeds(comb, fc.file);
      record('combined setting reaches the server unchanged and restores where pg_attver is supported, keeping n_distinct=5', !err && options(comb, 'id').split(',').includes('n_distinct=5'), err || options(comb, 'id'));
    } else {
      const err = fails(comb, fc.file, /pg_attver/);
      record('combined setting reaches the server unchanged and fails where pg_attver is unsupported', !err, err);
      record('combined setting failure left nothing behind', tableCount(comb) === 0);
    }

    // 4. Unrelated failures still fail on every server.
    const cases = [
      ['an unrelated SQL error still fails the restore', [...BASE, 'SELECT * FROM public."Missing";'], /Missing|does not exist/],
      ['an unknown column option still fails the restore', [...BASE, 'ALTER TABLE ONLY public."Drill" ALTER COLUMN id SET (bogus_option=1);'], /bogus_option/],
      ['pg_attver on a table the script did not create is not removed and fails', ['ALTER TABLE ONLY public."Elsewhere" ALTER COLUMN id SET (pg_attver=1);', ...BASE], /Elsewhere|does not exist/],
    ];
    for (const [name, lines, pattern] of cases) {
      const db = fresh(), err = fails(db, (await filtered(lines)).file, pattern);
      record(name, !err, err);
      record(`${name}: nothing left behind`, tableCount(db) === 0);
    }

    // 5. End to end on an ordinary dump.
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
    console.log(JSON.stringify({ drill: 'restore-filter', passed: !failed, pgAttverSupported: accepts, checks: checks.length, ok: checks.filter(c => c.ok).length, failedChecks: checks.filter(c => !c.ok).map(c => c.name), clusterRemoved: s.removed }, null, 1));
    if (process.env.DRILL_VERBOSE) for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name);
    if (failed) process.exitCode = 1;
  }
}

main().catch(e => { console.error(JSON.stringify({ drill: 'restore-filter', passed: false, error: String(e.message || e) })); process.exitCode = 1; });
