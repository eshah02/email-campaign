#!/usr/bin/env node
// Upgrade check (local or CI). Disposable cluster only; never reads backend/.env, never touches port 5432.
//   1. applies the migrations production already has (up to PRODUCTION_HEAD) to an empty database
//   2. seeds representative existing rows (individual workspaces, members incl. an Editor, contacts, a list,
//      a campaign, do-not-email entries, the platform and workspace sending suspensions)
//   3. applies every newer migration (the company migrations) on top, each file as it would run in production
//   4. verifies: no existing row changed or disappeared, no access was granted (contacts stay unowned, lists and
//      campaigns stay personal, roles unchanged), suspensions untouched, do-not-email entries untouched,
//      company tables empty, and the resulting schema matches schema.prisma exactly (no drift).
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { createCluster } = require('./pg-local.cjs');

const PRODUCTION_HEAD = process.env.UPGRADE_FROM || '20261206120000';
const migrationsDir = path.resolve(__dirname, '../../prisma/migrations');

async function main() {
  const dirs = fs.readdirSync(migrationsDir).filter(d => /^\d{14}_/.test(d)).sort();
  const old = dirs.filter(d => d.slice(0, 14) <= PRODUCTION_HEAD), next = dirs.filter(d => d.slice(0, 14) > PRODUCTION_HEAD);
  const report = { productionHead: PRODUCTION_HEAD, existing: old.length, applied: next, checks: {} };
  const cluster = await createCluster({ label: 'upgrade-check' });
  let failed = true;
  try {
    const db = cluster.createDatabase('upgrade_check');
    const q = s => cluster.sql(db, s).stdout;
    for (const d of old) cluster.psqlFile(db, path.join(migrationsDir, d, 'migration.sql'));
    // Generic insert: explicit values, every other NOT NULL column without a default gets a plain value of its type.
    const insert = (table, values) => {
      const cols = q(`SELECT column_name||'|'||data_type||'|'||udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' AND is_nullable='NO' AND column_default IS NULL;`).split('\n').filter(Boolean);
      const row = { ...values };
      for (const c of cols) {
        const [name, type, udt] = c.split('|');
        if (name in row) continue;
        row[name] = type === 'USER-DEFINED' ? `(SELECT enumlabel::"${udt}" FROM pg_enum WHERE enumtypid='"${udt}"'::regtype ORDER BY enumsortorder LIMIT 1)`
          : /timestamp/.test(type) ? 'now()' : /int|numeric|double|real/.test(type) ? '0' : type === 'boolean' ? 'false' : /json/.test(type) ? `'{}'` : type === 'ARRAY' ? `'{}'` : `'${crypto.randomUUID()}'`;
      }
      const keys = Object.keys(row);
      q(`INSERT INTO "${table}" (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map(k => row[k]).join(',')});`);
    };
    const s = v => `'${v}'`;
    const ids = { w1: crypto.randomUUID(), w2: crypto.randomUUID(), owner: crypto.randomUUID(), editor: crypto.randomUUID() };
    insert('User', { id: s(ids.owner), email: s('owner@upgrade.test') });
    insert('User', { id: s(ids.editor), email: s('editor@upgrade.test') });
    for (const w of [ids.w1, ids.w2]) insert('Workspace', { id: s(w), name: s('Personal ' + w.slice(0, 4)), slug: s('ws-' + w.slice(0, 8)) });
    insert('Membership', { id: s(crypto.randomUUID()), workspaceId: s(ids.w1), userId: s(ids.owner), role: `'OWNER'` });
    insert('Membership', { id: s(crypto.randomUUID()), workspaceId: s(ids.w1), userId: s(ids.editor), role: `'EDITOR'` });
    for (let i = 0; i < 25; i++) insert('Contact', { id: s(crypto.randomUUID()), workspaceId: s(i % 2 ? ids.w1 : ids.w2), email: s(`c${i}@upgrade.test`), normalizedEmail: s(`c${i}@upgrade.test`), status: i % 5 ? `'SUBSCRIBED'` : `'UNSUBSCRIBED'` });
    const seg = crypto.randomUUID();
    insert('Segment', { id: s(seg), workspaceId: s(ids.w1), name: s('Everyone'), filterJson: `'{"logic":"AND","conditions":[]}'` });
    insert('Campaign', { id: s(crypto.randomUUID()), workspaceId: s(ids.w1), name: s('Spring'), segmentId: s(seg), status: `'APPROVED'` });
    for (const [e, r] of [['c0@upgrade.test', 'unsubscribed'], ['x@upgrade.test', 'complaint'], ['m@upgrade.test', 'manual']]) insert('Suppression', { id: s(crypto.randomUUID()), workspaceId: s(ids.w1), normalizedEmail: s(e), email: s(e), reason: s(r) });
    const hasPlatform = q(`SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='PlatformSendingControl';`) === '1';
    if (hasPlatform) q(`INSERT INTO "PlatformSendingControl" ("id","suspended","updatedAt") VALUES ('global',true,now()) ON CONFLICT ("id") DO UPDATE SET "suspended"=true;`);
    insert('WorkspaceSendingSetting', { workspaceId: s(ids.w1), suspended: 'true' });

    const snapshot = () => ({
      contacts: q(`SELECT string_agg("id"||':'||"workspaceId"||':'||"normalizedEmail"||':'||"status", ',' ORDER BY "id") FROM "Contact";`),
      memberships: q(`SELECT string_agg("userId"||':'||"role"||':'||"status", ',' ORDER BY "userId") FROM "Membership";`),
      suppressions: q(`SELECT string_agg("normalizedEmail"||':'||"reason", ',' ORDER BY "normalizedEmail") FROM "Suppression";`),
      campaigns: q(`SELECT string_agg("id"||':'||"status"||':'||coalesce("segmentId",''), ',' ORDER BY "id") FROM "Campaign";`),
      segments: q(`SELECT string_agg("id"||':'||"name", ',' ORDER BY "id") FROM "Segment";`),
      platform: hasPlatform ? q(`SELECT string_agg("id"||':'||"suspended", ',') FROM "PlatformSendingControl";`) : '',
      workspaceSending: q(`SELECT string_agg("workspaceId"||':'||"suspended", ',') FROM "WorkspaceSendingSetting";`),
    });
    const before = snapshot();
    for (const d of next) cluster.psqlFile(db, path.join(migrationsDir, d, 'migration.sql'));
    report.checks.apply = `pass (${next.length} migrations on top of ${old.length})`;
    const after = snapshot();
    for (const k of Object.keys(before)) if (before[k] !== after[k]) throw Error(`existing ${k} changed by the upgrade`);
    report.checks.existingRows = 'pass (contacts, memberships incl. the Editor role, campaigns, lists, do-not-email entries unchanged)';
    if (hasPlatform) report.checks.suspension = 'pass (platform and workspace suspensions unchanged)';
    const expect = (label, sqlText, value) => { const got = q(sqlText); if (got !== value) throw Error(`${label}: expected ${value}, got ${got}`); };
    expect('workspaces stay individual', `SELECT count(*) FROM "Workspace" WHERE "kind"<>'INDIVIDUAL';`, '0');
    expect('contacts stay unowned', `SELECT count(*) FROM "Contact" WHERE "ownerKey"<>'';`, '0');
    // Existing rows get visibility 'COMPANY' by design (20261208 header): it only means something in a company
    // workspace and none exists before the upgrade; with no owner no company screen or rule ever shows them.
    expect('lists stay personal', `SELECT count(*) FROM "Segment" WHERE "ownerUserId" IS NOT NULL OR "ownerKey"<>'';`, '0');
    expect('campaigns stay personal', `SELECT count(*) FROM "Campaign" WHERE "ownerUserId" IS NOT NULL;`, '0');
    expect('do-not-email entries keep no author', `SELECT count(*) FROM "Suppression" WHERE "addedBy" IS NOT NULL;`, '0');
    for (const t of ['CompanyProfile', 'CompanySendingPolicy', 'CompanyMemberSettings', 'CompanyEntitlementGrant', 'CompanyContactLock', 'CompanyContactLockItem', 'CompanyContactUseGrant']) expect(t + ' empty', `SELECT count(*) FROM "${t}";`, '0');
    report.checks.access = 'pass (no company rows, no owners, nothing shared, roles unchanged)';
    const diff = cluster.prisma(['migrate', 'diff', '--from-url', cluster.url(db), '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], db, { allowError: true });
    if (diff.status !== 0) throw Error('upgraded schema differs from schema.prisma: ' + (diff.stdout || diff.stderr).slice(0, 1500));
    report.checks.drift = 'pass (upgraded database matches schema.prisma)';
    report.tables = Number(q(`SELECT count(*) FROM pg_tables WHERE schemaname='public';`));
    failed = false;
  } finally {
    cluster.stop({ remove: true });
    report.passed = !failed;
    console.log(JSON.stringify(report, null, 1));
    if (failed) process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(JSON.stringify({ passed: false, error: String(e.message || e) })); process.exitCode = 1; });
