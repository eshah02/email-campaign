#!/usr/bin/env node
// Proves sql/app-role.sql and scripts/migrate-deploy.cjs on a disposable cluster with the full
// EmailGenZ schema: the application role can do everything the app does (rows, sequences,
// triggers, locks, Prisma client) and nothing administrative (schema changes, roles, files).
// No production access. Exit code 0 only if every check passes.
'use strict';
const path = require('node:path'), crypto = require('node:crypto'), cp = require('node:child_process');
const { createCluster, cleanEnv } = require('./pg-local.cjs');

const SQL_FILE = path.join(__dirname, 'sql/app-role.sql');
const WRAPPER = path.join(__dirname, '..', 'migrate-deploy.cjs');
const APP = 'emailgenz_app';

async function main() {
  const cluster = await createCluster({ label: 'app-role-drill' });
  const checks = [];
  const record = (name, ok, detail = '') => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) console.error('FAIL ' + name + (detail ? ': ' + detail : '')); };
  let failed = true;
  try {
    const db = cluster.createDatabase('app_role_drill');
    cluster.prisma(['migrate', 'deploy'], db);
    const one = q => cluster.sql(db, q).stdout.trim();

    cluster.psqlFile(db, SQL_FILE);
    const r0 = cluster.sql(db, 'SELECT 1;', { user: APP, password: 'not-the-password', allowError: true });
    record('cannot log in before a password is set', r0.status !== 0);
    cluster.psqlFile(db, SQL_FILE);
    record('script is idempotent (second run succeeded)', true);
    const pass = crypto.randomBytes(24).toString('hex');
    cluster.addSecret(pass);
    cluster.sql(db, `ALTER ROLE ${APP} PASSWORD '${pass}';`);

    // --- Privilege inventory (as owner, about emailgenz_app) --------------------------------
    const tables = one(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`);
    const missingRw = one(`SELECT coalesce(string_agg(c.relname, ','), '') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname <> '_prisma_migrations'
        AND NOT (has_table_privilege('${APP}', c.oid, 'SELECT') AND has_table_privilege('${APP}', c.oid, 'INSERT') AND has_table_privilege('${APP}', c.oid, 'UPDATE') AND has_table_privilege('${APP}', c.oid, 'DELETE'))`);
    record(`read/write on every application table (${Number(tables) - 1})`, missingRw === '', missingRw);
    const extra = one(`SELECT coalesce(string_agg(c.relname||':'||p, ','), '') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace, unnest(ARRAY['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('${APP}', c.oid, p)`);
    record('no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on any table', extra === '', extra.slice(0, 300));
    record('_prisma_migrations: SELECT only', one(`SELECT has_table_privilege('${APP}','"_prisma_migrations"','SELECT')::text||','||has_table_privilege('${APP}','"_prisma_migrations"','INSERT')::text||','||has_table_privilege('${APP}','"_prisma_migrations"','UPDATE')::text||','||has_table_privilege('${APP}','"_prisma_migrations"','DELETE')::text`) === 'true,false,false,false');
    const seq = one(`SELECT count(*)||':'||count(*) FILTER (WHERE has_sequence_privilege('${APP}', c.oid, 'USAGE') AND NOT has_sequence_privilege('${APP}', c.oid, 'UPDATE')) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S'`);
    const [seqAll, seqOk] = seq.split(':');
    record(`USAGE (not UPDATE/setval) on every sequence (${seqAll})`, Number(seqAll) > 0 && seqAll === seqOk, seq);
    const fns = one(`SELECT count(*)||':'||count(*) FILTER (WHERE has_function_privilege('${APP}', p.oid, 'EXECUTE'))||':'||count(*) FILTER (WHERE p.prosecdef) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'`);
    const [fnAll, fnOk, fnDefiner] = fns.split(':');
    record(`EXECUTE on every schema function (${fnAll}); none is SECURITY DEFINER`, Number(fnAll) > 0 && fnAll === fnOk && fnDefiner === '0', fns);
    record('owns no objects', one(`SELECT count(*) FROM pg_class WHERE relowner=(SELECT oid FROM pg_roles WHERE rolname='${APP}')`) === '0');
    record('no CREATE on schema public or the database', one(`SELECT has_schema_privilege('${APP}','public','CREATE')::text||','||has_database_privilege('${APP}',current_database(),'CREATE')::text`) === 'false,false');
    record('role attributes: login, not superuser/createdb/createrole/replication/bypassrls',
      one(`SELECT rolcanlogin::text||rolsuper::text||rolcreatedb::text||rolcreaterole::text||rolreplication::text||rolbypassrls::text FROM pg_roles WHERE rolname='${APP}'`) === 'truefalsefalsefalsefalsefalse');

    // --- Behaviour as emailgenz_app -------------------------------------------------------
    const as = q => cluster.sql(db, q, { user: APP, password: pass, allowError: true });
    const code = r => (r.stderr.match(/ERROR:\s+([0-9A-Z]{5})/) || [])[1] || (r.status === 0 ? 'ok' : 'error');
    const expect = (name, q, want, check) => {
      const r = as(q), got = code(r);
      const ok = got === want && (!check || check(r.stdout.trim()));
      record(`${name} -> ${want === 'ok' ? 'allowed' : 'denied (' + want + ')'}`, ok, ok ? '' : `got ${got}${r.stdout ? ' / ' + r.stdout.trim().slice(0, 120) : ''}`);
    };
    expect('insert user and workspace', `INSERT INTO "User"(id,email,"passwordHash") VALUES ('u1','u1@example.test','x'); INSERT INTO "Workspace"(id,name,slug) VALUES ('w1','Drill','drill');`, 'ok');
    expect('insert contact (fires contact triggers)', `INSERT INTO "Contact"(id,"workspaceId",email,"normalizedEmail","updatedAt") VALUES ('c1','w1','A@example.test','a@example.test',now());`, 'ok');
    expect('update contact (fires automation trigger)', `UPDATE "Contact" SET "firstName"='A' WHERE id='c1';`, 'ok');
    expect('insert suppression (trigger syncs the contact)', `INSERT INTO "Suppression"(id,"workspaceId","normalizedEmail",reason) VALUES ('s1','w1','a@example.test','unsubscribed'); SELECT suppressed FROM "Contact" WHERE id='c1';`, 'ok', o => o.split('\n').pop() === 't');
    expect('delete suppression (trigger syncs the contact back)', `DELETE FROM "Suppression" WHERE id='s1'; SELECT suppressed FROM "Contact" WHERE id='c1';`, 'ok', o => o.split('\n').pop() === 'f');
    expect('sequence nextval (BIGSERIAL id)', `SELECT nextval(pg_get_serial_sequence('"AnalyticsOutbox"','id')) > 0;`, 'ok', o => o === 't');
    expect('row locks: FOR UPDATE and SKIP LOCKED', `BEGIN; SELECT id FROM "Contact" WHERE id='c1' FOR UPDATE; SELECT id FROM "Contact" LIMIT 5 FOR UPDATE SKIP LOCKED; COMMIT;`, 'ok');
    expect('advisory lock + SET LOCAL timeouts', `BEGIN; SET LOCAL statement_timeout = '2000ms'; SET LOCAL lock_timeout = '1s'; SELECT pg_advisory_xact_lock(42); COMMIT;`, 'ok');
    expect('LISTEN', `LISTEN emailgenz_drill;`, 'ok');
    expect('startup check: auth tables visible', `SELECT count(*) FROM pg_tables WHERE schemaname=current_schema() AND tablename IN ('AuthMailEnvelope','AuthPasswordHistory','WorkspaceAuthPolicy');`, 'ok', o => o === '3');
    expect('read migration history (readiness check)', `SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`, 'ok', o => Number(o) >= 19);
    expect('delete contact', `DELETE FROM "Contact" WHERE id='c1';`, 'ok');

    for (const [n, q, want = '42501'] of [
      ['CREATE TABLE', `CREATE TABLE public.drill_x(id int);`],
      ['ALTER TABLE', `ALTER TABLE "Workspace" ADD COLUMN drill_x int;`],
      ['DROP TABLE', `DROP TABLE "Workspace" CASCADE;`],
      ['TRUNCATE', `TRUNCATE "Workspace" CASCADE;`],
      ['CREATE INDEX', `CREATE INDEX drill_idx ON "Contact"(email);`],
      ['DROP TRIGGER', `DROP TRIGGER suppression_contact_sync ON "Suppression";`],
      ['CREATE FUNCTION', `CREATE FUNCTION public.drill_fn() RETURNS int LANGUAGE sql AS 'SELECT 1';`],
      ['setval on a sequence', `SELECT setval(pg_get_serial_sequence('"AnalyticsOutbox"','id'), 1);`],
      ['write migration history', `INSERT INTO "_prisma_migrations"(id,checksum,migration_name,started_at) VALUES ('x','x','x',now());`],
      ['delete migration history', `DELETE FROM "_prisma_migrations";`],
      ['CREATE SCHEMA', `CREATE SCHEMA drill_x;`],
      ['CREATE ROLE', `CREATE ROLE drill_x;`],
      ['make itself superuser', `ALTER ROLE ${APP} SUPERUSER;`],
      ['SET ROLE to owner', `SET ROLE ${cluster.owner};`],
      ['CREATE DATABASE', `CREATE DATABASE drill_x;`],
      ['COPY FROM PROGRAM', `COPY "Workspace" FROM PROGRAM 'echo';`],
      ['read server files', `SELECT pg_read_file('postgresql.conf');`],
    ]) expect(n, q, want);

    // --- Prisma client as emailgenz_app (the real application driver) ---------------------
    const prismaScript = `
      const { PrismaClient } = require('@prisma/client');
      (async () => { const db = new PrismaClient();
        const w = await db.workspace.create({ data: { name: 'Prisma drill', slug: 'prisma-drill' } });
        const c = await db.contact.create({ data: { workspaceId: w.id, email: 'p@example.test', normalizedEmail: 'p@example.test' } });
        await db.contact.update({ where: { id: c.id }, data: { firstName: 'P' } });
        await db.$transaction(async tx => { await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '2000ms'"); await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(7)'); await tx.contact.findMany({ where: { workspaceId: w.id } }); });
        await db.contact.delete({ where: { id: c.id } }); await db.workspace.delete({ where: { id: w.id } });
        await db.$disconnect(); console.log('PRISMA_OK'); })().catch(e => { console.error('PRISMA_ERR ' + (e.code || '') + ' ' + String(e.message).split('\\n').slice(-1)[0]); process.exit(1); });`;
    const pr = cp.spawnSync(process.execPath, ['-e', prismaScript], { cwd: path.join(__dirname, '..', '..'), env: cleanEnv({ DATABASE_URL: cluster.url(db, APP, pass) }), encoding: 'utf8', windowsHide: true, timeout: 120000 });
    record('Prisma client as emailgenz_app: create, update, transaction, delete', pr.status === 0 && /PRISMA_OK/.test(pr.stdout), cluster.redact(pr.stderr).slice(-300));

    // --- Migrations on a separate administrative connection ---------------------------------
    const wrapper = env => cp.spawnSync(process.execPath, [WRAPPER], { cwd: path.join(__dirname, '..', '..'), env: cleanEnv({ PG_BIN: process.env.PG_BIN || '', ...env }), encoding: 'utf8', windowsHide: true, timeout: 180000 });
    const w1 = wrapper({ DATABASE_URL: cluster.url(db, APP, pass), MIGRATION_DATABASE_URL: cluster.url(db) });
    record('migrate-deploy uses MIGRATION_DATABASE_URL (owner) while the app uses emailgenz_app', w1.status === 0 && /using MIGRATION_DATABASE_URL \(role /.test(w1.stdout) && /No pending migrations|migrations have been applied|already in sync/i.test(w1.stdout), cluster.redact(w1.stdout + w1.stderr).slice(-300));
    record('migrate-deploy output contains no connection string or password', !(w1.stdout + w1.stderr).includes(pass) && !/postgres(ql)?:\/\//.test(w1.stdout + w1.stderr));
    const w2 = wrapper({ DATABASE_URL: cluster.url(db, APP, pass) });
    record('migrate-deploy refuses to migrate as emailgenz_app', w2.status === 1 && /cannot run as emailgenz_app/.test(w2.stderr));
    const w3 = wrapper({ DATABASE_URL: cluster.url(db) });
    record('migrate-deploy without MIGRATION_DATABASE_URL behaves as before (DATABASE_URL)', w3.status === 0 && /using DATABASE_URL/.test(w3.stdout));

    // A table added by a future migration (created by the owner) is usable without re-running the script.
    cluster.sql(db, `CREATE TABLE "DrillFutureTable"(id bigserial PRIMARY KEY, note text);`);
    expect('future table (default privileges): insert with its sequence', `INSERT INTO "DrillFutureTable"(note) VALUES ('ok') RETURNING id;`, 'ok');
    expect('future table: still cannot be dropped', `DROP TABLE "DrillFutureTable";`, '42501');

    record('schema unchanged by every denied attempt', one(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`) === String(Number(tables) + 1)
      && one(`SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname='suppression_contact_sync'`) === '1');
    failed = checks.some(c => !c.ok);
  } finally {
    const s = cluster.stop({ remove: true });
    console.log(JSON.stringify({ drill: 'app-role', passed: !failed, checks: checks.length, ok: checks.filter(c => c.ok).length, failedChecks: checks.filter(c => !c.ok).map(c => c.name), clusterRemoved: s.removed }, null, 1));
    if (process.env.DRILL_VERBOSE) for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name);
    if (failed) process.exitCode = 1;
  }
}

main().catch(e => { console.error(JSON.stringify({ drill: 'app-role', passed: false, error: String(e.message || e) })); process.exitCode = 1; });
