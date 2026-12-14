'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { filterText, filterFile } = require('../scripts/ops/restore-filter.cjs');

const TABLE = 'CREATE TABLE public."AnalyticsEvent" (\n    id text NOT NULL,\n    provider text\n);';
const ATT = 'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=32129960);';
const run = body => filterText(`${TABLE}\n${body}\n`);

test('removes the exact pg_attver statement for a table created earlier', () => {
  const r = run([ATT, 'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN "createdAt" SET (pg_attver=1);', 'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN id SET (pg_attver=7);'].join('\n'));
  assert.equal(r.excluded, 3);
  assert.ok(!r.sql.includes('pg_attver'));
  assert.ok(r.sql.includes('CREATE TABLE public."AnalyticsEvent"'));
});

test('accepts unquoted and quoted-with-escaped-quote identifiers and CRLF line ends', () => {
  const r = filterText('CREATE TABLE app.plain (\n);\nCREATE TABLE public."we""ird" (\n);\nALTER TABLE ONLY app.plain ALTER COLUMN col_1 SET (pg_attver=5);\r\nALTER TABLE ONLY public."we""ird" ALTER COLUMN "a b" SET (pg_attver=6);\n');
  assert.equal(r.excluded, 2);
});

test('keeps every non-matching statement unchanged', () => {
  const keep = [
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (n_distinct=100);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1, n_distinct=5);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (n_distinct=5, pg_attver=1);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=abc);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=-1);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1); DROP TABLE public."User";',
    ' ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1) ;',
    'alter table only public."AnalyticsEvent" alter column provider set (pg_attver=1);',
    'ALTER TABLE public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1);',
    'ALTER TABLE ONLY "AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET DEFAULT 1;',
    '-- ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=1);',
    'ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=12345678901234567890);',
  ];
  const r = run(keep.join('\n'));
  assert.equal(r.excluded, 0);
  for (const line of keep) assert.ok(r.sql.includes(line), line);
});

test('never removes a statement for a table the script did not create first', () => {
  assert.equal(filterText(`${ATT}\n${TABLE}\n`).excluded, 0);
  assert.equal(run('ALTER TABLE ONLY public."Other" ALTER COLUMN provider SET (pg_attver=1);').excluded, 0);
});

test('never touches COPY data, even a row that looks like the statement', () => {
  const r = run(['COPY public."AnalyticsEvent" (id, provider) FROM stdin;', ATT, '\\.', ATT].join('\n'));
  assert.equal(r.excluded, 1);
  assert.equal(r.sql.split(ATT).length - 1, 1);
  assert.ok(r.sql.includes(`FROM stdin;\n${ATT}\n\\.`));
});

test('filterFile streams, counts, samples column names and writes a new owner-only file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-filter-'));
  try {
    const src = path.join(dir, 'in.sql'), out = path.join(dir, 'out.sql');
    fs.writeFileSync(src, `${TABLE}\n${ATT}\nSELECT 1;\n`);
    const r = await filterFile(src, out);
    assert.deepEqual(r, { excluded: 1, sample: ['public."AnalyticsEvent".provider'] });
    assert.equal(fs.readFileSync(out, 'utf8'), `${TABLE}\nSELECT 1;\n`);
    await assert.rejects(filterFile(src, out), /EEXIST/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
