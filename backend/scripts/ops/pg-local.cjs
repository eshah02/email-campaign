// Disposable local PostgreSQL clusters for Phase 5 operations drills (backup, restore,
// read-only roles, migration checks). Creates a NEW cluster in a fresh private directory,
// listens on loopback only, never uses port 5432, never reads backend/.env and never
// receives production credentials. Works on Windows (local operator) and Linux (CI).
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cp = require('node:child_process'), crypto = require('node:crypto'), net = require('node:net');

const isWin = process.platform === 'win32';
const BIN = process.env.PG_BIN || (isWin ? 'C:/Program Files/PostgreSQL/18/bin' : '/usr/lib/postgresql/18/bin');
const PARENT = process.env.OPS_DRILL_DIR || (isWin ? 'D:/campaign-os.tmp' : path.join(os.tmpdir(), 'campaign-os.tmp'));
// OPS_DRILL_PORT: for machines where Windows reserves 55433 (netsh "excluded port range"). Same checks apply.
const DEFAULT_PORT = process.env.OPS_DRILL_PORT ? Number(process.env.OPS_DRILL_PORT) : 55433;
if (!Number.isInteger(DEFAULT_PORT) || DEFAULT_PORT < 1024 || DEFAULT_PORT > 65535 || DEFAULT_PORT === 5432) throw Error('OPS_DRILL_PORT must be an unprivileged port other than 5432');
const backend = path.resolve(__dirname, '../..');

function exe(name) { return path.join(BIN, isWin ? name + '.exe' : name); }

function cleanEnv(extra = {}) {
  const keep = ['SystemRoot', 'PATH', 'Path', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'LANG', 'TEMP', 'TMP', 'TMPDIR'];
  const env = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return { ...env, ...extra };
}

function makeRedactor(secrets) {
  return s => {
    s = String(s || '');
    for (const x of secrets) if (x) s = s.split(x).join('[withheld]');
    return s.replace(/postgres(?:ql)?:\/\/[^\s"']+/g, '[connection withheld]');
  };
}

function freePort(port) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', () => reject(Error(`Drill port ${port} is in use; no fallback permitted`)));
    s.listen(port, '127.0.0.1', () => s.close(resolve));
  });
}

function protectDirectory(dir) {
  if (isWin) {
    const who = cp.spawnSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const sid = who.stdout && who.stdout.match(/S-1-5-[\d-]+/)?.[0];
    if (!sid) throw Error('Could not identify drill directory owner (run from PowerShell)');
    const acl = cp.spawnSync('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'], { encoding: 'utf8', windowsHide: true });
    if (acl.status !== 0) throw Error('Drill directory protection failed');
  } else {
    fs.chmodSync(dir, 0o700);
  }
}

/**
 * Create and start a fresh cluster. Returns helpers bound to it.
 * label: short [a-z0-9-] tag used in the directory name.
 */
async function createCluster({ label, port = DEFAULT_PORT } = {}) {
  if (!/^[a-z0-9-]{3,40}$/.test(label || '')) throw Error('Drill label must be [a-z0-9-]{3,40}');
  if (port === 5432 || port < 1024) throw Error('Unsafe drill port');
  await freePort(port);
  fs.mkdirSync(PARENT, { recursive: true });
  const root = path.join(PARENT, `ops-${label}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
  if (fs.existsSync(root)) throw Error('Drill directory collision');
  fs.mkdirSync(root);
  protectDirectory(root);
  const data = path.join(root, 'data');
  const owner = 'drill_owner';
  const adminSecret = crypto.randomBytes(32).toString('hex');
  const secrets = [adminSecret];
  const redact = makeRedactor(secrets);
  let started = false;

  function native(name, args, { input, env = {}, timeout = 600000, stdio } = {}) {
    // pg_ctl's server child can hold inherited pipes on Windows; send its output to a file.
    if (name === 'pg_ctl') {
      const log = path.join(root, `pg_ctl-${crypto.randomBytes(4).toString('hex')}.log`);
      const fd = fs.openSync(log, 'wx');
      let r;
      try { r = cp.spawnSync(exe(name), args, { env: cleanEnv(env), windowsHide: true, timeout, stdio: ['ignore', fd, fd] }); }
      finally { fs.closeSync(fd); }
      r.stdout = fs.readFileSync(log, 'utf8'); r.stderr = '';
      return r;
    }
    const r = cp.spawnSync(exe(name), args, { input, env: cleanEnv(env), encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 ** 2, ...(stdio ? { stdio } : {}) });
    if (r.error) throw Error(`${name} failed to run: ${r.error.code || 'unknown'}`);
    return r;
  }

  const pwFile = path.join(root, 'initdb-password.tmp');
  fs.writeFileSync(pwFile, adminSecret + '\n', { flag: 'wx', mode: 0o600 });
  let init;
  try {
    init = native('initdb', ['-D', data, `--username=${owner}`, '--auth-host=scram-sha-256', '--auth-local=scram-sha-256', `--pwfile=${pwFile}`, '--encoding=UTF8', '--locale=C', '--data-checksums']);
  } finally { fs.unlinkSync(pwFile); }
  if (init.status !== 0) throw Error('initdb failed: ' + redact(init.stderr).slice(-800));

  // Loopback TCP only; on POSIX also keep the Unix socket inside the private directory.
  const opts = [`-p ${port}`, '-h 127.0.0.1', '-c shared_buffers=64MB', '-c max_connections=40', '-c fsync=off', '-c log_min_messages=warning'];
  if (!isWin) opts.push(`-k ${root}`);
  const start = native('pg_ctl', ['-D', data, '-l', path.join(root, 'postgres.log'), '-o', opts.join(' '), '-w', '-t', '60', 'start']);
  started = true;
  if (start.status !== 0) throw Error('Drill cluster failed to start: ' + redact(start.stdout).slice(-800));
  const pid = Number(fs.readFileSync(path.join(data, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);

  function pgEnv(database, user = owner, password = adminSecret, extra = {}) {
    return { PGHOST: '127.0.0.1', PGPORT: String(port), PGDATABASE: database, PGUSER: user, PGPASSWORD: password, PGCONNECT_TIMEOUT: '10', PGPASSFILE: path.join(root, 'no-passfile'), PGSERVICEFILE: path.join(root, 'no-servicefile'), ...extra };
  }

  /** Run SQL with psql. Throws on error unless allowError. Returns {status, stdout, stderr}. */
  function sql(database, query, { user = owner, password = adminSecret, allowError = false, options = '' } = {}) {
    const r = native('psql', ['-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate'], { input: query, env: pgEnv(database, user, password, options ? { PGOPTIONS: options } : {}) });
    const out = { status: r.status, stdout: (r.stdout || '').trim(), stderr: redact(r.stderr || '').trim() };
    if (!allowError && r.status !== 0) throw Error(`SQL failed on ${database}: ${out.stderr.slice(-600)}`);
    return out;
  }

  function psqlFile(database, file, { user = owner, password = adminSecret } = {}) {
    const r = native('psql', ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-f', file], { env: pgEnv(database, user, password) });
    if (r.status !== 0) throw Error(`psql -f ${path.basename(file)} failed: ${redact(r.stderr).slice(-800)}`);
    return r;
  }

  function createDatabase(name) {
    if (!/^[a-z][a-z0-9_]{2,62}$/.test(name)) throw Error('Unsafe database name');
    sql('postgres', `CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8';`);
    return name;
  }

  function url(database, user = owner, password = adminSecret, schema = 'public') {
    const u = new URL(`postgresql://127.0.0.1:${port}/${database}`);
    u.username = user; u.password = password; u.searchParams.set('schema', schema);
    return u.href;
  }

  /** Run the repository's Prisma CLI against a database in this cluster. */
  function prisma(args, database, { allowError = false } = {}) {
    const cli = path.join(backend, 'node_modules/prisma/build/index.js');
    const shadow = args.includes('--shadow-database-url');
    const r = cp.spawnSync(process.execPath, [cli, ...args], {
      cwd: backend, encoding: 'utf8', windowsHide: true, timeout: 600000, maxBuffer: 64 * 1024 ** 2,
      env: cleanEnv({ DATABASE_URL: url(database), PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1', NO_COLOR: '1' }),
    });
    const out = { status: r.status, stdout: redact(r.stdout), stderr: redact(r.stderr) };
    if (!allowError && r.status !== 0 && !shadow) throw Error(`prisma ${args[0]} ${args[1] || ''} failed: ${(out.stderr || out.stdout).slice(-800)}`);
    return out;
  }

  function stop({ remove = true } = {}) {
    if (!started) return { stopped: false };
    let stopped = false;
    if (fs.existsSync(path.join(data, 'postmaster.pid'))) {
      const current = Number(fs.readFileSync(path.join(data, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);
      if (current !== pid) throw Error('Refusing to stop a server this drill did not start');
      const r = native('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '60', 'stop']);
      stopped = r.status === 0;
    }
    started = false;
    if (remove && stopped) fs.rmSync(root, { recursive: true, force: true });
    return { stopped, removed: remove && stopped && !fs.existsSync(root), directory: root };
  }

  return { root, data, port, owner, adminSecret, redact, addSecret: s => secrets.push(s), native, pgEnv, sql, psqlFile, createDatabase, url, prisma, stop };
}

module.exports = { createCluster, exe, BIN, PARENT, DEFAULT_PORT, cleanEnv, makeRedactor, isWin, backend };
