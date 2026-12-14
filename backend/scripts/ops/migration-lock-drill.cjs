#!/usr/bin/env node
// D7 drill: proves the 5-second migration lock timeout and its failure handling on a disposable
// cluster with the real migration files and the real pre-deploy wrapper (scripts/migrate-deploy.cjs).
//
//  1. Apply every migration before 20261209120000_company_contacts.
//  2. Hold a lock on "CompanySendingPolicy" (the table of that migration's SECOND statement), as a
//     long-running transaction in production would.
//  3. Run the wrapper: it must fail after ~5 s (not hang), print LOCK_TIMEOUT guidance, and the
//     migration's FIRST statement (ALTER "Contact") must be rolled back: nothing partial is left.
//  4. Re-run while the failure is recorded: refused with FAILED_MIGRATION_RECORDED guidance.
//  5. Release the lock, mark the attempt rolled back (the documented recovery), re-run: all migrations
//     apply, the schema matches, and lock_timeout did not leak into later sessions.
// No production or staging access. Exit code 0 only if every check passes.
'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { createCluster, cleanEnv, backend } = require('./pg-local.cjs');

const BLOCKED = '20261209120000_company_contacts';
const WRAPPER = path.join(__dirname, '..', 'migrate-deploy.cjs');

async function main() {
  const cluster = await createCluster({ label: 'migration-lock-drill' });
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ': ' + detail : ''}`); };
  let holder = null, release = null, failed = true;
  try {
    const db = cluster.createDatabase('migration_lock_drill');
    const one = q => cluster.sql(db, q).stdout.trim();
    const all = fs.readdirSync(path.join(backend, 'prisma/migrations')).filter(n => /^\d{14}_/.test(n)).sort();
    const before = all.filter(n => n < BLOCKED);

    // 1. A schema copy with only the earlier migrations.
    const partial = path.join(cluster.root, 'partial-prisma');
    fs.mkdirSync(path.join(partial, 'migrations'), { recursive: true });
    fs.copyFileSync(path.join(backend, 'prisma/schema.prisma'), path.join(partial, 'schema.prisma'));
    fs.copyFileSync(path.join(backend, 'prisma/migrations/migration_lock.toml'), path.join(partial, 'migrations/migration_lock.toml'));
    for (const n of before) fs.cpSync(path.join(backend, 'prisma/migrations', n), path.join(partial, 'migrations', n), { recursive: true });
    cluster.prisma(['migrate', 'deploy', '--schema', path.join(partial, 'schema.prisma')], db);
    record(`earlier migrations applied (${before.length})`, one(`SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`) === String(before.length));

    // Every company migration carries the D7 timeout, as one atomic statement (no explicit BEGIN/COMMIT).
    for (const n of all.filter(n => n >= '20261208120000')) {
      const sql = fs.readFileSync(path.join(backend, 'prisma/migrations', n, 'migration.sql'), 'utf8');
      record(`${n} is one atomic DO block with a transaction-local 5 s lock_timeout`, /^DO \$migration\$\nBEGIN\nPERFORM set_config\('lock_timeout', '5s', true\);$/m.test(sql) && /\nEND\n\$migration\$;\s*$/.test(sql) && !/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im.test(sql));
    }

    // 2. Hold a conflicting lock in another session (Prisma client: a piped psql never flushes on Windows).
    const { PrismaClient } = require(path.join(backend, 'node_modules/@prisma/client'));
    holder = new PrismaClient({ datasources: { db: { url: cluster.url(db) } } });
    let locked;
    const isLocked = new Promise(r => { locked = r; });
    const held = holder.$transaction(async tx => {
      await tx.$executeRawUnsafe('LOCK TABLE "CompanySendingPolicy" IN ACCESS SHARE MODE');
      locked();
      await new Promise(r => { release = r; });
    }, { timeout: 300000, maxWait: 10000 });
    await isLocked;

    const wrapper = () => {
      const began = Date.now();
      const r = cp.spawnSync(process.execPath, [WRAPPER], { cwd: backend, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 64 * 1024 ** 2, env: cleanEnv({ DATABASE_URL: cluster.url(db), PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1', NO_COLOR: '1' }) });
      return { status: r.status, ms: Date.now() - began, out: cluster.redact((r.stdout || '') + '\n' + (r.stderr || '')) };
    };

    // 3. Lock timeout: fails fast, whole migration rolled back.
    const first = wrapper();
    record('wrapper exits non-zero while the lock is held', first.status !== 0 && first.status !== null, `status ${first.status}`);
    record(`fails after the 5 s lock timeout, not by hanging (5–60 s; measured ${first.ms} ms including Prisma start-up)`, first.ms >= 4500 && first.ms < 60000, `${first.ms} ms`);
    record('PostgreSQL reported a lock timeout (55P03)', /55P03|lock timeout/i.test(first.out), first.out.slice(-600));
    record(`guidance names the failure and the migration`, first.out.includes(`FAILED (LOCK_TIMEOUT) migration=${BLOCKED}`), first.out.slice(-600));
    record('guidance says nothing was applied and not to retry blindly', /none of its changes were applied/.test(first.out) && /do NOT retry blindly/.test(first.out));
    record('first statement rolled back: "Contact"."ownerKey" absent', one(`SELECT count(*) FROM information_schema.columns WHERE table_name='Contact' AND column_name='ownerKey'`) === '0');
    record('blocked statement not applied: "CompanySendingPolicy"."personContactLimit" absent', one(`SELECT count(*) FROM information_schema.columns WHERE table_name='CompanySendingPolicy' AND column_name='personContactLimit'`) === '0');
    record('old unique index on "Contact" kept', one(`SELECT count(*) FROM pg_indexes WHERE indexname='Contact_workspaceId_normalizedEmail_key'`) === '1');
    const history = one(`SELECT count(*)||'|'||coalesce(bool_and(logs ~* '55P03|lock timeout'),false)::text FROM "_prisma_migrations" WHERE migration_name='${BLOCKED}' AND finished_at IS NULL AND rolled_back_at IS NULL`);
    record('Prisma recorded the attempt as failed, with the lock-timeout error in its log', history === '1|true', history);
    const rowEvidence = () => one(`SELECT string_agg('finished_at='||coalesce(finished_at::text,'NULL')||' rolled_back_at='||coalesce(rolled_back_at::text,'NULL')||' applied_steps='||applied_steps_count||' log="'||left(regexp_replace(coalesce(logs,''),'\\s+',' ','g'),220)||'"', E'\\n  ' ORDER BY started_at) FROM "_prisma_migrations" WHERE migration_name='${BLOCKED}'`);
    console.log('EVIDENCE history after the lock timeout:\n  ' + rowEvidence());
    record('no later migration ran', one(`SELECT count(*) FROM "_prisma_migrations" WHERE migration_name > '${BLOCKED}'`) === '0');

    // 4. A blind retry is refused.
    const second = wrapper();
    record('retry is refused while the failure is recorded', second.status !== 0 && second.out.includes('FAILED (FAILED_MIGRATION_RECORDED)'), second.out.slice(-600));

    // 5. Documented recovery.
    release(); await held; await holder.$disconnect(); holder = null;
    cluster.prisma(['migrate', 'resolve', '--rolled-back', BLOCKED], db);
    const third = wrapper();
    record('after the lock is released and the attempt is resolved, the deploy succeeds', third.status === 0, third.out.slice(-600));
    console.log('EVIDENCE history after resolve and redeploy:\n  ' + rowEvidence());
    record(`all ${all.length} migrations applied`, one(`SELECT count(DISTINCT migration_name) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`) === String(all.length));
    record('"Contact"."ownerKey" and the new unique index exist', one(`SELECT count(*) FROM information_schema.columns WHERE table_name='Contact' AND column_name='ownerKey'`) === '1' && one(`SELECT count(*) FROM pg_indexes WHERE indexname='Contact_workspaceId_normalizedEmail_ownerKey_key'`) === '1');
    const status = cluster.prisma(['migrate', 'status'], db, { allowError: true });
    record('prisma migrate status: up to date', status.status === 0 && /up to date/i.test(status.stdout), (status.stdout + status.stderr).slice(-400));
    record('lock_timeout did not leak into a new session', one('SHOW lock_timeout;') === '0');
    failed = checks.some(c => !c.ok);
  } finally {
    if (release) release();
    if (holder) await holder.$disconnect().catch(() => {});
    const s = cluster.stop({ remove: !failed });
    console.log(JSON.stringify({ drill: 'migration-lock', passed: !failed, checks: checks.length, failures: checks.filter(c => !c.ok).length, clusterStopped: s.stopped, ...(failed ? { retained: s.directory } : {}) }));
  }
  return failed ? 1 : 0;
}

main().then(c => { process.exitCode = c; }).catch(e => { console.error('DRILL ERROR ' + e.message); process.exitCode = 1; });
