// Restore input filter for db-restore-verify.cjs.
//
// Every column of the Railway staging database carries the column option pg_attver=N (971 columns,
// 2026-12-08). Its origin is NOT confirmed: our migrations do not create it, and a fresh PostgreSQL
// 18.7 cluster in CI did not set it. pg_dump writes it back out as one statement per column:
//
//   ALTER TABLE ONLY public."AnalyticsEvent" ALTER COLUMN provider SET (pg_attver=32129960);
//
// Support for the option differs by server build (observed: PostgreSQL 18.6 rejects it as an
// unrecognized parameter; the 18.7 pgdg build used by Railway and CI accepts it). Restoring a
// backup from an 18.7 server into an older local server therefore fails. This filter, which the
// restore verification applies to every restore, removes exactly those statements from the
// plain-SQL restore script and nothing else:
// - the whole line must be that statement, with pg_attver as the ONLY option and an integer value;
// - the table must have been created earlier in the same script (CREATE TABLE <same name>);
// - lines inside COPY ... FROM stdin data blocks are never touched.
// Every other line, including any other ALTER COLUMN ... SET (...), passes through unchanged, so
// any other error still stops the restore. The encrypted backup itself is never modified.
'use strict';
const fs = require('node:fs'), readline = require('node:readline');

const IDENT = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
const ATTVER = new RegExp(`^ALTER TABLE ONLY (${IDENT}\\.${IDENT}) ALTER COLUMN (${IDENT}) SET \\(pg_attver=\\d{1,19}\\);$`);
const CREATE_TABLE = new RegExp(`^CREATE (?:UNLOGGED )?TABLE (${IDENT}\\.${IDENT}) \\($`);
const COPY_START = /^COPY .* FROM stdin;$/;
const COPY_END = '\\.';

/** Line-by-line state machine. Returns true when the line must be excluded. */
function createFilter() {
  const tables = new Set();
  let inCopy = false;
  return function exclude(rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (inCopy) { if (line === COPY_END) inCopy = false; return false; }
    if (COPY_START.test(line)) { inCopy = true; return false; }
    const created = CREATE_TABLE.exec(line);
    if (created) { tables.add(created[1]); return false; }
    const m = ATTVER.exec(line);
    return Boolean(m && tables.has(m[1]));
  };
}

/** Pure: filter a whole script held in memory (tests). */
function filterText(text) {
  const exclude = createFilter(), kept = [], excluded = [];
  for (const line of text.split('\n')) (exclude(line) ? excluded : kept).push(line);
  return { sql: kept.join('\n'), excluded: excluded.length, excludedLines: excluded };
}

/** Stream inFile -> outFile. Returns the number of excluded statements and up to 3 column names. */
async function filterFile(inFile, outFile) {
  const exclude = createFilter();
  const input = fs.createReadStream(inFile);
  await new Promise((resolve, reject) => { input.once('open', resolve); input.once('error', reject); });
  const out = fs.createWriteStream(null, { fd: fs.openSync(outFile, 'wx', 0o600) });
  let writeError = null; out.on('error', e => { writeError = writeError || e; });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let excluded = 0; const sample = [];
  try {
    for await (const line of rl) {
      if (writeError) throw writeError;
      if (exclude(line)) { excluded++; if (sample.length < 3) { const m = ATTVER.exec(line); sample.push(`${m[1]}.${m[2]}`); } continue; }
      if (!out.write(line + '\n')) await new Promise(r => out.once('drain', r));
    }
  } finally {
    await new Promise(resolve => out.end(resolve));
  }
  if (writeError) throw writeError;
  return { excluded, sample };
}

module.exports = { createFilter, filterText, filterFile, ATTVER, CREATE_TABLE };
