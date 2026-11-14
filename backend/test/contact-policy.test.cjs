const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizedEmail, buildSegmentWhere, csvCell } = require('../dist/saas.controller.js');

test('contact email normalization trims and lowercases for tenant uniqueness', () => {
  assert.equal(normalizedEmail('  Person+promo@Example.COM  '), 'person+promo@example.com');
});

test('contact email normalization rejects malformed addresses', () => {
  assert.throws(() => normalizedEmail('not-an-email'), /Invalid email/);
});

test('segment filters become workspace-scoped Prisma conditions', () => {
  assert.deepEqual(buildSegmentWhere({
    logic: 'OR',
    conditions: [
      { field: 'status', operator: 'equals', value: 'SUBSCRIBED' },
      { field: 'company', operator: 'contains', value: 'Studio' },
    ],
  }, 'workspace-a'), {
    workspaceId: 'workspace-a',
    OR: [
      { status: 'SUBSCRIBED' },
      { company: { contains: 'Studio', mode: 'insensitive' } },
    ],
  });
});

test('segment filters reject unsupported query-like fields', () => {
  assert.throws(() => buildSegmentWhere({
    logic: 'AND',
    conditions: [{ field: 'passwordHash', operator: 'equals', value: 'anything' }],
  }, 'workspace-a'), /Unsupported field or operator/);
});

test('CSV export neutralizes formula-leading values', () => {
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.equal(csvCell('safe value'), '"safe value"');
});
