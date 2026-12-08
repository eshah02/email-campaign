#!/usr/bin/env node
// D6 drill: proves scripts/ops/staging-seed-accounts.cjs on a disposable cluster (a stand-in staging
// database with the full schema, and a separate stand-in production database). Checks that every
// refusal works, that accounts are created verified with working passwords, that passwords are never
// printed, and that existing accounts are never changed. Needs `npm run build` (uses the app's crypto).
// No production or staging access. Exit code 0 only if every check passes.
'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto');
const { createCluster, cleanEnv, backend } = require('./pg-local.cjs');

const SCRIPT = path.join(__dirname, 'staging-seed-accounts.cjs');

async function main() {
  const cluster = await createCluster({ label: 'staging-seed-drill' });
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ': ' + detail : ''}`); };
  let failed = true;
  try {
    const staging = cluster.createDatabase('staging_lookalike');
    const production = cluster.createDatabase('production_lookalike');
    const empty = cluster.createDatabase('unmigrated_lookalike');
    const crowded = cluster.createDatabase('crowded_lookalike');
    for (const d of [staging, production, crowded]) cluster.prisma(['migrate', 'deploy'], d);
    cluster.sql(crowded, `INSERT INTO "User"(id,email,"passwordHash") SELECT 'u'||g, 'user'||g||'@example.test', 'x' FROM generate_series(1,51) g;`);
    // The stand-in production database uses its own login, as the real one does.
    const prodPass = crypto.randomBytes(24).toString('hex'); cluster.addSecret(prodPass);
    cluster.sql('postgres', `CREATE ROLE prod_owner LOGIN PASSWORD '${prodPass}';`);
    const one = (d, q) => cluster.sql(d, q).stdout.trim();

    const dir = path.join(cluster.root, 'inputs'); fs.mkdirSync(dir);
    const write = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
    const target = d => write(`target-${d}.json`, { DATABASE_PUBLIC_URL: cluster.url(d) });
    const stagingVars = write('staging-vars.json', { RAILWAY_ENVIRONMENT_NAME: 'staging' });
    const prodVars = write('production-vars.json', { DATABASE_URL: cluster.url(production, 'prod_owner', prodPass), DATABASE_PUBLIC_URL: cluster.url(production, 'prod_owner', prodPass) });
    const accounts = write('accounts.json', [{ email: 'Moderator1@Test-Domain.example', name: 'Moderator 1' }, { email: 'admin-p1@test-domain.example', name: 'Admin participant' }, { email: 'employee-p1@test-domain.example' }]);
    const outDir = path.join(cluster.root, 'out'); fs.mkdirSync(outDir);
    let n = 0;
    const run = (extra, { targetDb = staging, prod = prodVars, env = 'staging', out = path.join(outDir, `credentials-${++n}.json`) } = {}) => {
      const args = [SCRIPT, '--target-file', target(targetDb), '--staging-file', stagingVars, '--production-file', prod, '--staging', env, '--accounts', accounts, ...(out ? ['--out', out] : []), ...extra];
      const r = cp.spawnSync(process.execPath, args, { cwd: backend, encoding: 'utf8', windowsHide: true, timeout: 180000, env: cleanEnv({ PRISMA_HIDE_UPDATE_MESSAGE: '1' }) });
      return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), file: out };
    };
    const users = d => one(d, 'SELECT count(*) FROM "User";');

    // Refusals: nothing written anywhere.
    const sameAsProd = write('production-same.json', { DATABASE_URL: cluster.url(staging) });
    let r = run([], { prod: sameAsProd });
    record('refused when the target is a production database', r.status === 1 && /matches a production database/.test(r.out) && users(staging) === '0', r.out);
    r = run([], { env: 'production' });
    record('refused when the environment name looks like production', r.status === 1 && /looks like production/.test(r.out), r.out);
    r = run([], { targetDb: empty });
    record('refused when the target has no migration history', r.status === 1 && /no migration history/.test(r.out), r.out);
    r = run([], { targetDb: crowded });
    record('refused when the target already has many accounts', r.status === 1 && /does not look like the staging database/.test(r.out) && users(crowded) === '51', r.out);
    r = run([], { out: path.join(backend, 'seed-credentials.json') });
    record('refused when --out is inside the repository', r.status === 1 && /outside the repository/.test(r.out) && !fs.existsSync(path.join(backend, 'seed-credentials.json')), r.out);
    record('no account was created by any refused run', users(staging) === '0' && users(production) === '0');
    record('no output contained a connection string', !/postgres(ql)?:\/\//.test(r.out));

    r = run(['--dry-run'], { out: null });
    record('dry run reports the plan and writes nothing', r.status === 0 && (r.out.match(/would create/g) || []).length === 3 && users(staging) === '0', r.out);

    // Real run.
    r = run([]);
    const file = r.file, saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { accounts: [] };
    record('three accounts created', r.status === 0 && (r.out.match(/created \(verified\)/g) || []).length === 3 && users(staging) === '3', r.out);
    record('emails are normalized (lower case)', one(staging, `SELECT count(*) FROM "User" WHERE email='moderator1@test-domain.example'`) === '1');
    record('accounts are verified, non-legacy, without MFA', one(staging, `SELECT count(*) FROM "User" WHERE "emailVerifiedAt" IS NOT NULL AND "legacyAccount"=false AND "mfaEnabledAt" IS NULL`) === '3');
    record('passwords written to the --out file only', saved.accounts.length === 3 && saved.accounts.every(a => typeof a.password === 'string' && a.password.length >= 20 && !r.out.includes(a.password)));
    if (process.platform !== 'win32') record('--out file is owner-only (0600)', (fs.statSync(file).mode & 0o777) === 0o600);
    const { checkPassword } = require(path.join(backend, 'dist/auth/crypto.js'));
    let ok = true;
    for (const a of saved.accounts) ok = ok && await checkPassword(a.password, one(staging, `SELECT "passwordHash" FROM "User" WHERE email='${a.email}'`));
    record('each password matches its stored hash (the account can sign in)', ok && saved.accounts.length === 3);
    record('each creation is audited (security event and platform audit event)', one(staging, `SELECT count(*) FROM "AuthSecurityEvent" WHERE kind='STAGING_ACCOUNT_SEEDED'`) === '3' && one(staging, `SELECT count(*) FROM "PlatformAuditEvent" WHERE action='staging.account_seeded'`) === '3');
    record('nothing was written to the stand-in production database', users(production) === '0');

    // Re-run: existing accounts untouched.
    const hashes = one(staging, 'SELECT string_agg("passwordHash", \',\' ORDER BY email) FROM "User";');
    r = run([]);
    record('re-run leaves existing accounts unchanged and writes no file', r.status === 0 && (r.out.match(/exists \(unchanged\)/g) || []).length === 3 && !fs.existsSync(r.file) && one(staging, 'SELECT string_agg("passwordHash", \',\' ORDER BY email) FROM "User";') === hashes, r.out);
    r = run([], { out: file });
    record('refused to overwrite an existing --out file', r.status === 1 && /already exists/.test(r.out), r.out);
    failed = checks.some(c => !c.ok);
  } finally {
    const s = cluster.stop({ remove: !failed });
    console.log(JSON.stringify({ drill: 'staging-seed', passed: !failed, checks: checks.length, failures: checks.filter(c => !c.ok).length, clusterStopped: s.stopped, ...(failed ? { retained: s.directory } : {}) }));
  }
  return failed ? 1 : 0;
}

main().then(c => { process.exitCode = c; }).catch(e => { console.error('DRILL ERROR ' + e.message); process.exitCode = 1; });
