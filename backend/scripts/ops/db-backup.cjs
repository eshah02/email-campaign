#!/usr/bin/env node
// EmailGenZ logical database backup (read-only).
//
//   BACKUP_DATABASE_URL=...  BACKUP_ENCRYPTION_KEY=...  node scripts/ops/db-backup.cjs --out <dir> --label production
//
// - Connects with BACKUP_DATABASE_URL (never printed, never written). Use the read-only
//   `emailgenz_backup` role (see docs/operations/readonly-database-access.md).
// - Every statement runs in a READ ONLY transaction. Nothing is written to the source database.
// - Row counts, migration names and the pg_dump all use ONE exported snapshot, so the manifest
//   describes exactly what is inside the dump.
// - Output is AES-256-GCM encrypted. Plaintext output requires --allow-plaintext (drills only).
// - Refuses to write inside the git repository so a dump can never be committed.
'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const fmt = require('./backup-format.cjs');
const { exe, cleanEnv, makeRedactor } = require('./pg-local.cjs');

const repoRoot = path.resolve(__dirname, '../../..');
const FORMAT = 'emailgenz-backup/1';

function args(argv) {
  const out = { allowPlaintext: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--label') out.label = argv[++i];
    else if (a === '--allow-plaintext') out.allowPlaintext = true;
    else throw Error(`Unknown argument ${a}`);
  }
  if (!out.out) throw Error('--out <directory> is required');
  if (!/^[a-z0-9-]{2,40}$/.test(out.label || '')) throw Error('--label must be [a-z0-9-]{2,40}, e.g. production');
  return out;
}

function connection(raw) {
  let u;
  try { u = new URL(raw || ''); } catch { throw Error('BACKUP_DATABASE_URL is missing or not a URL'); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw Error('BACKUP_DATABASE_URL must be a postgres:// URL');
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
  const sslmode = u.searchParams.get('sslmode') || (loopback ? 'disable' : 'require');
  if (!loopback && !['require', 'verify-ca', 'verify-full'].includes(sslmode)) throw Error('Remote backups require sslmode=require or stronger');
  const password = decodeURIComponent(u.password || '');
  return {
    password,
    env: {
      PGHOST: u.hostname.replace(/^\[|\]$/g, ''), PGPORT: u.port || '5432', PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
      PGUSER: decodeURIComponent(u.username), PGPASSWORD: password, PGSSLMODE: sslmode, PGAPPNAME: 'emailgenz-backup',
      PGCONNECT_TIMEOUT: '15', PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=0',
    },
  };
}

/**
 * Hold one READ ONLY, REPEATABLE READ transaction open (via the repository's Prisma client)
 * for the whole backup, so the exported snapshot stays valid while pg_dump runs.
 * (A piped psql session is not used: psql buffers piped output on Windows.)
 */
async function inSnapshot(rawUrl, work) {
  const { PrismaClient } = require('@prisma/client');
  const u = new URL(rawUrl);
  u.searchParams.set('connection_limit', '1');
  u.searchParams.set('application_name', 'emailgenz-backup');
  const db = new PrismaClient({ datasources: { db: { url: u.href } }, log: [] });
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const one = async sql => Object.values((await tx.$queryRawUnsafe(sql))[0])[0];
      return work(one);
    }, { maxWait: 30000, timeout: 6 * 3600 * 1000 });
  } finally { await db.$disconnect(); }
}

function toolMajor(name) {
  const r = cp.spawnSync(exe(name), ['--version'], { encoding: 'utf8', windowsHide: true });
  const v = parseToolVersion(r.stdout);
  if (!v) throw Error(`${name} not found at ${exe(name)} (set PG_BIN)`);
  return v;
}

/** "pg_dump (PostgreSQL) 18.7 (Ubuntu 18.7-1.pgdg24.04+5)" -> { major: 18, minor: 7, version: '18.7' } */
function parseToolVersion(out) {
  const m = out && out.match(/\) (\d+)\.(\d+)/);
  return m ? { major: Number(m[1]), minor: Number(m[2]), version: `${m[1]}.${m[2]}` } : null;
}

/**
 * Strict client/server compatibility: refuse when pg_dump is older than the server, by major OR
 * minor version. A newer pg_dump is fine. There is deliberately no override. Observed 2026-12-08:
 * pg_dump 18.6 against an 18.7 server wrote pg_attver column options that 18.7's own pg_dump
 * omits, and the backup did not restore into 18.6 without filtering (likely cause, not confirmed).
 * serverVersionNum is server_version_num (e.g. 180007 for 18.7).
 */
function checkDumpCompatibility(tool, serverVersionNum, serverVersion) {
  if (!Number.isInteger(serverVersionNum) || serverVersionNum < 100000) throw Error(`Unsupported server version ${serverVersion}`);
  const major = Math.floor(serverVersionNum / 10000), minor = serverVersionNum % 10000;
  if (tool.major < major || (tool.major === major && tool.minor < minor)) {
    throw Error(`pg_dump ${tool.version} is older than the server (PostgreSQL ${major}.${minor}). Use pg_dump ${major}.${minor} or newer (set PG_BIN). An older pg_dump can write settings the server's own pg_dump leaves out, and the backup may not restore. No backup was written.`);
  }
}

async function main() {
  const opt = args(process.argv.slice(2));
  const outDir = path.resolve(opt.out);
  const rel = path.relative(repoRoot, outDir);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw Error('Refusing to write a backup inside the git repository');
  fs.mkdirSync(outDir, { recursive: true });

  const key = process.env.BACKUP_ENCRYPTION_KEY ? fmt.parseKey(process.env.BACKUP_ENCRYPTION_KEY) : null;
  if (!key && !opt.allowPlaintext) throw Error('BACKUP_ENCRYPTION_KEY is required (plaintext only with --allow-plaintext for local drills)');

  const conn = connection(process.env.BACKUP_DATABASE_URL);
  const redact = makeRedactor([conn.password, process.env.BACKUP_ENCRYPTION_KEY]);
  const dumpTool = toolMajor('pg_dump');

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const base = `emailgenz-${opt.label}-${stamp}`;
  const fileName = base + (key ? '.dump.enc' : '.dump');
  const partial = path.join(outDir, fileName + '.partial');
  try {
   await inSnapshot(process.env.BACKUP_DATABASE_URL, async one => {
    const snapshot = await one('SELECT pg_export_snapshot()::text');
    const server = JSON.parse(await one("SELECT json_build_object('version',current_setting('server_version'),'versionNum',current_setting('server_version_num')::int,'database',current_database(),'snapshotTakenAt',now())::text"));
    checkDumpCompatibility(dumpTool, server.versionNum, server.version);
    const hasMigrations = await one(`SELECT to_regclass('public."_prisma_migrations"') IS NOT NULL`);
    const migrations = hasMigrations ? JSON.parse(await one(`SELECT coalesce(json_agg(migration_name ORDER BY migration_name),'[]')::text FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)) : [];
    const tables = JSON.parse(await one(`SELECT coalesce(json_object_agg(table_name, n ORDER BY table_name),'{}')::text FROM (SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') t`));

    const dump = cp.spawn(exe('pg_dump'), ['-Fc', '-Z', '6', `--snapshot=${snapshot}`, '--no-password'], { env: cleanEnv(conn.env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let dumpErr = '';
    dump.stderr.setEncoding('utf8'); dump.stderr.on('data', d => { dumpErr += d; });
    const exit = new Promise(r => dump.on('close', r));
    let sums;
    try {
      if (key) sums = await fmt.encryptStream(dump.stdout, partial, key);
      else { const h = fmt.hasher(); await pipeline(dump.stdout, h, fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 })); const r = h.result(); sums = { plaintext: r, file: r }; }
    } catch (e) { dump.kill(); throw e; }
    const code = await exit;
    if (code !== 0) throw Error('pg_dump failed: ' + redact(dumpErr).trim().slice(-600));
    if (sums.plaintext.bytes === 0) throw Error('pg_dump produced no output');

    const finalPath = path.join(outDir, fileName);
    fs.renameSync(partial, finalPath);
    const manifest = {
      format: FORMAT, label: opt.label, createdAt: new Date().toISOString(), snapshotTakenAt: server.snapshotTakenAt,
      file: fileName, bytes: sums.file.bytes, sha256: sums.file.sha256,
      dump: { format: 'pg_dump custom', bytes: sums.plaintext.bytes, sha256: sums.plaintext.sha256, pgDumpVersion: dumpTool.version },
      encryption: key ? { algorithm: 'aes-256-gcm', keyFingerprint: fmt.keyFingerprint(key) } : null,
      source: { serverVersion: server.version, database: server.database },
      migrations, tables,
      totals: { tables: Object.keys(tables).length, rows: Object.values(tables).reduce((a, b) => a + Number(b), 0), migrations: migrations.length },
    };
    const manifestPath = path.join(outDir, base + '.manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ ok: true, file: finalPath, manifest: manifestPath, bytes: manifest.bytes, sha256: manifest.sha256, encrypted: !!key, ...manifest.totals }));
   });
  } catch (e) {
    fs.rmSync(partial, { force: true });
    throw Error(redact(String(e.message || e)).replace(/\s+/g, ' ').slice(-700));
  }
}

if (require.main === module) main().catch(e => { console.error(JSON.stringify({ ok: false, error: String(e.message || e) })); process.exitCode = 1; });
module.exports = { checkDumpCompatibility, parseToolVersion };
