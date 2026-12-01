#!/usr/bin/env node
// Environment variable snapshot for recovery. Read-only.
//
//   node scripts/ops/env-snapshot.cjs --project <id> --environment production [--service email-campaign] [--compare previous.json]
//
// Records every variable NAME; the VALUE only for non-secret configuration (flags, modes,
// origins, limits); for secrets only "set" plus a 12-hex fingerprint, so after a recovery
// you can confirm a restored secret is the same one without the snapshot revealing it.
// Secret values themselves belong in the team password manager, never in this file.
'use strict';
const cp = require('node:child_process'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');

const PUBLIC = /^(NODE_ENV|PORT|Environment|RAILWAY_[A-Z_]+|[A-Z_]*_ENABLED|ENABLE_[A-Z_]+|[A-Z_]*_SUSPENDED|[A-Z_]*_SUSPENSION|[A-Z_]*_MODE|[A-Z_]*_ACTIVE_KEY_ID|[A-Z_]*_(LIMIT|PER_MINUTE|PER_DAY|MAX[A-Z_]*|WORKERS|TIMEOUT_MS|INTERVAL_MS|ATTEMPTS|CONCURRENCY|DAYS)|[A-Z_]*_ORIGIN|[A-Z_]*_URL|AUTH_EMAIL_FROM|AUTH_REGISTRATION_MODE|AUTH_SECURITY_REVIEW_APPROVED|AUTH_TRUST_PROXY_HOPS|GOOGLE_OAUTH_CLIENT_ID|GOOGLE_OAUTH_REDIRECT_URI|POSTMASTER_OAUTH_CLIENT_ID|POSTMASTER_OAUTH_REDIRECT_URI|SENDING_CUSTOM_FIELDS|PLATFORM_ADMIN_USER_IDS)$/;
// URLs that embed credentials are secrets even though they end in _URL.
const SECRET_OVERRIDE = /^(DATABASE_URL|.*_DATABASE_URL)$/;

function classify(name) { return PUBLIC.test(name) && !SECRET_OVERRIDE.test(name) ? 'config' : 'secret'; }
function fingerprint(name, value) { return crypto.createHash('sha256').update(`emailgenz-env:${name}:${value}`).digest('hex').slice(0, 12); }

function snapshot(vars) {
  const out = {};
  for (const name of Object.keys(vars).sort()) {
    const value = String(vars[name]);
    const embedsCredentials = /:\/\/[^/\s@]*:[^/\s@]*@/.test(value);
    out[name] = classify(name) === 'config' && !embedsCredentials ? { kind: 'config', value } : { kind: 'secret', set: value.length > 0, fingerprint: fingerprint(name, value) };
  }
  return out;
}

function compare(prev, cur) {
  const changes = [];
  for (const n of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
    const a = prev[n], b = cur[n];
    if (!a) changes.push(`added   ${n}`);
    else if (!b) changes.push(`removed ${n}`);
    else if (a.kind === 'config' && b.kind === 'config' && a.value !== b.value) changes.push(`changed ${n}: ${a.value} -> ${b.value}`);
    else if ((a.fingerprint || b.fingerprint) && a.fingerprint !== b.fingerprint) changes.push(`changed ${n} (secret value differs)`);
  }
  return changes;
}

function railway() {
  if (process.env.RAILWAY_CLI) return process.env.RAILWAY_CLI;
  const root = cp.execSync('npm root -g', { encoding: 'utf8', windowsHide: true }).trim();
  const exe = path.join(root, '@railway/cli/bin', process.platform === 'win32' ? 'railway.exe' : 'railway');
  return fs.existsSync(exe) ? exe : 'railway';
}

// Windows PowerShell 5.1 `>` writes UTF-8 with a byte-order mark; JSON.parse rejects it.
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }

function main(argv) {
  const o = { service: 'email-campaign' };
  for (let i = 0; i < argv.length; i++) { const a = argv[i], v = argv[++i]; if (a === '--project') o.project = v; else if (a === '--environment') o.environment = v; else if (a === '--service') o.service = v; else if (a === '--compare') o.compare = v; else if (a === '--from-file') o.file = v; else throw Error(`Unknown argument ${a}`); }
  let vars;
  if (o.file) vars = readJson(o.file);
  else {
    if (!o.project || !o.environment) throw Error('--project and --environment are required');
    const r = cp.spawnSync(railway(), ['variable', 'list', '-p', o.project, '-e', o.environment, '-s', o.service, '--json'], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 ** 2 });
    if (r.status !== 0) throw Error('Could not read variables; output withheld');
    vars = JSON.parse(r.stdout);
  }
  const snap = { takenAt: new Date().toISOString(), environment: o.environment || 'file', service: o.service, variables: snapshot(vars) };
  if (o.compare) snap.changesSincePrevious = compare(readJson(o.compare).variables, snap.variables);
  console.log(JSON.stringify(snap, null, 2));
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch (e) { console.error('ERROR ' + e.message); process.exitCode = 2; } }
module.exports = { classify, snapshot, compare, fingerprint, readJson };
