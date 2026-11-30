const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluate, shippedMigrations, ReadinessService, ReadinessController, READY_CACHE_MS } = require('../dist/readiness.js');

const M = ['20260101000000_init', '20260201000000_more'];

function fakeDb(behaviour) {
  const db = { calls: 0, statements: [] };
  db.$transaction = async (fn) => {
    db.calls++;
    const tx = {
      $executeRawUnsafe: async (sql) => { db.statements.push(sql); },
      $queryRawUnsafe: async (sql) => { db.statements.push(sql); return behaviour(); },
    };
    return fn(tx);
  };
  return db;
}

function service(db, expected = M) {
  const s = new ReadinessService(db);
  s.expected = expected;
  let t = 1000;
  s.now = () => t;
  s.advance = (ms) => { t += ms; };
  return s;
}

test('evaluate: current, behind, newer database, unknown, unavailable', () => {
  assert.deepEqual(evaluate(M, M), { ok: true, database: 'ok', schema: 'current' });
  assert.deepEqual(evaluate(M, [M[0]]), { ok: false, database: 'ok', schema: 'behind' });
  assert.deepEqual(evaluate(M, [...M, '20260301000000_newer']), { ok: true, database: 'ok', schema: 'current' }, 'a newer schema (code rollback) stays ready');
  assert.deepEqual(evaluate([], M), { ok: false, database: 'ok', schema: 'unknown' });
  assert.deepEqual(evaluate(M, null), { ok: false, database: 'unavailable', schema: 'unknown' });
});

test('shippedMigrations reads migration folders only, and tolerates a missing folder', () => {
  const real = shippedMigrations(path.join(__dirname, '..', 'prisma', 'migrations'));
  assert.ok(real.length >= 19);
  assert.ok(real.every(n => /^\d{14}_/.test(n)));
  assert.deepEqual([...real].sort(), real);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
  fs.mkdirSync(path.join(dir, '20260101000000_a'));
  fs.writeFileSync(path.join(dir, 'migration_lock.toml'), '');
  fs.mkdirSync(path.join(dir, 'not_a_migration'));
  assert.deepEqual(shippedMigrations(dir), ['20260101000000_a']);
  assert.deepEqual(shippedMigrations(path.join(dir, 'missing')), []);
  fs.rmSync(dir, { recursive: true, force: true });
  // The default location resolves from dist/ to prisma/migrations, as deployed.
  assert.deepEqual(new ReadinessService(fakeDb(() => [])).expected, real);
});

test('ready when every shipped migration is applied; uses a 2s statement timeout in a transaction', async () => {
  const db = fakeDb(() => M.map(migration_name => ({ migration_name })));
  const r = await service(db).check();
  assert.deepEqual(r, { ok: true, database: 'ok', schema: 'current' });
  assert.match(db.statements[0], /SET LOCAL statement_timeout = '2000ms'/);
  assert.match(db.statements[1], /FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL/);
});

test('behind when a shipped migration is missing', async () => {
  const r = await service(fakeDb(() => [{ migration_name: M[0] }])).check();
  assert.deepEqual(r, { ok: false, database: 'ok', schema: 'behind' });
});

test('database errors become "unavailable" without exposing details', async () => {
  const r = await service(fakeDb(() => { throw new Error('connect ECONNREFUSED 10.0.0.1:5432 secret-host'); })).check();
  assert.deepEqual(r, { ok: false, database: 'unavailable', schema: 'unknown' });
  assert.ok(!JSON.stringify(r).includes('secret-host'));
});

test('a hung database is reported unavailable within the timeout', async () => {
  const db = { $transaction: () => new Promise(() => {}) };
  const started = Date.now();
  const r = await service(db).check();
  assert.equal(r.database, 'unavailable');
  assert.ok(Date.now() - started < 4000, 'returns within the 2.5 s guard');
});

test('results are cached for 5 seconds and concurrent probes share one query', async () => {
  const db = fakeDb(() => M.map(migration_name => ({ migration_name })));
  const s = service(db);
  await Promise.all([s.check(), s.check(), s.check()]);
  assert.equal(db.calls, 1, 'concurrent probes share one round trip');
  s.advance(READY_CACHE_MS - 1);
  await s.check();
  assert.equal(db.calls, 1, 'served from cache');
  s.advance(2);
  await s.check();
  assert.equal(db.calls, 2, 'refreshed after the cache window');
});

test('controller answers 200 when ready and 503 otherwise, with only the three fields', async () => {
  const reply = () => { const res = { code: 0, body: undefined, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } }; return res; };
  const ok = new ReadinessController({ check: async () => ({ ok: true, database: 'ok', schema: 'current' }) });
  const res1 = reply(); await ok.ready(res1);
  assert.equal(res1.code, 200); assert.deepEqual(Object.keys(res1.body), ['ok', 'database', 'schema']);
  const down = new ReadinessController({ check: async () => ({ ok: false, database: 'unavailable', schema: 'unknown' }) });
  const res2 = reply(); await down.ready(res2);
  assert.equal(res2.code, 503);
  const res3 = reply(); await down.readyHead(res3);
  assert.equal(res3.code, 503); assert.equal(res3.body, undefined);
});
