'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkDumpCompatibility, parseToolVersion } = require('../scripts/ops/db-backup.cjs');

const tool = v => parseToolVersion(`pg_dump (PostgreSQL) ${v}`);

test('parses Windows and Debian pg_dump version strings', () => {
  assert.deepEqual(parseToolVersion('pg_dump (PostgreSQL) 18.6\n'), { major: 18, minor: 6, version: '18.6' });
  assert.deepEqual(parseToolVersion('pg_dump (PostgreSQL) 18.7 (Ubuntu 18.7-1.pgdg24.04+5)'), { major: 18, minor: 7, version: '18.7' });
  assert.equal(parseToolVersion('pg_dump (PostgreSQL) 19beta1'), null);
  assert.equal(parseToolVersion(''), null);
});

test('matching versions are allowed', () => {
  assert.doesNotThrow(() => checkDumpCompatibility(tool('18.7'), 180007, '18.7'));
  assert.doesNotThrow(() => checkDumpCompatibility(tool('18.6'), 180006, '18.6'));
});

test('newer clients are allowed (minor and major)', () => {
  assert.doesNotThrow(() => checkDumpCompatibility(tool('18.8'), 180007, '18.7'));
  assert.doesNotThrow(() => checkDumpCompatibility(tool('19.0'), 180007, '18.7'));
});

test('an older minor client is refused with a clear message', () => {
  assert.throws(() => checkDumpCompatibility(tool('18.6'), 180007, '18.7 (Debian 18.7-1.pgdg13+5)'),
    e => /^pg_dump 18\.6 is older than the server \(PostgreSQL 18\.7\)\. Use pg_dump 18\.7 or newer \(set PG_BIN\)\./.test(e.message) && /No backup was written\./.test(e.message));
});

test('an older major client is refused, even with a higher minor number', () => {
  assert.throws(() => checkDumpCompatibility(tool('17.9'), 180001, '18.1'), /pg_dump 17\.9 is older than the server \(PostgreSQL 18\.1\)/);
});

test('an unreadable server version is refused, never treated as compatible', () => {
  assert.throws(() => checkDumpCompatibility(tool('18.7'), Number.NaN, 'garbage'), /Unsupported server version/);
  assert.throws(() => checkDumpCompatibility(tool('18.7'), 90624, '9.6.24'), /Unsupported server version/);
});
