// EmailGenZ backup envelope: AES-256-GCM, streaming.
// File layout: MAGIC (8 bytes "EGZBAK01") | IV (12 bytes) | ciphertext | GCM tag (16 bytes)
// The key is 32 random bytes, supplied base64-encoded in BACKUP_ENCRYPTION_KEY and kept in
// the team password manager, never next to the backup. Only a key fingerprint is recorded.
'use strict';
const fs = require('node:fs'), crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const MAGIC = Buffer.from('EGZBAK01');
const IV_BYTES = 12, TAG_BYTES = 16, HEADER = MAGIC.length + IV_BYTES;

function parseKey(b64) {
  if (typeof b64 !== 'string' || !b64.trim()) throw Error('BACKUP_ENCRYPTION_KEY is not set');
  const key = Buffer.from(b64.trim(), 'base64');
  if (key.length !== 32) throw Error('BACKUP_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return key;
}

/** Short, non-reversible identifier so operators can tell which key a backup needs. */
function keyFingerprint(key) {
  return crypto.createHash('sha256').update('emailgenz-backup-key:').update(key).digest('hex').slice(0, 16);
}

/** Passes data through while computing sha256 and byte count. */
function hasher() {
  const h = crypto.createHash('sha256');
  let bytes = 0;
  const t = new Transform({ transform(chunk, _e, cb) { h.update(chunk); bytes += chunk.length; cb(null, chunk); } });
  t.result = () => ({ sha256: h.digest('hex'), bytes });
  return t;
}

async function sha256File(file) {
  const h = hasher();
  await pipeline(fs.createReadStream(file), h, new (require('node:stream').Writable)({ write(_c, _e, cb) { cb(); } }));
  return h.result();
}

/**
 * Encrypt a readable stream into outFile. Returns {plaintext:{sha256,bytes}, file:{sha256,bytes}}.
 */
async function encryptStream(readable, outFile, key) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = hasher(), sealed = hasher();
  let headerSent = false;
  const framer = new Transform({
    transform(chunk, _e, cb) {
      if (!headerSent) { headerSent = true; this.push(Buffer.concat([MAGIC, iv])); }
      cb(null, chunk);
    },
    flush(cb) {
      if (!headerSent) this.push(Buffer.concat([MAGIC, iv]));
      this.push(cipher.getAuthTag());
      cb();
    },
  });
  await pipeline(readable, plain, cipher, framer, sealed, fs.createWriteStream(outFile, { flags: 'wx', mode: 0o600 }));
  return { plaintext: plain.result(), file: sealed.result() };
}

/**
 * Decrypt inFile into outFile. Throws if the key is wrong or any byte was altered; in that
 * case outFile is deleted so unverified plaintext is never left behind.
 */
async function decryptFile(inFile, outFile, key) {
  const { size } = fs.statSync(inFile);
  if (size < HEADER + TAG_BYTES) throw Error('Backup file is truncated');
  const fd = fs.openSync(inFile, 'r');
  const head = Buffer.alloc(HEADER), tag = Buffer.alloc(TAG_BYTES);
  try {
    fs.readSync(fd, head, 0, HEADER, 0);
    fs.readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally { fs.closeSync(fd); }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw Error('Not an EmailGenZ encrypted backup');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  const plain = hasher();
  try {
    await pipeline(fs.createReadStream(inFile, { start: HEADER, end: size - TAG_BYTES - 1 }), decipher, plain, fs.createWriteStream(outFile, { flags: 'wx', mode: 0o600 }));
  } catch (e) {
    fs.rmSync(outFile, { force: true });
    throw Error('Backup decryption failed: wrong key or the file was altered');
  }
  return plain.result();
}

module.exports = { MAGIC, parseKey, keyFingerprint, hasher, sha256File, encryptStream, decryptFile };
