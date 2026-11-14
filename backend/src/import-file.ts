import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { inflateRawSync } from 'node:zlib';

const reject = (message: string): never => { throw new BadRequestException(message); };
export const MAX_ROWS = 10000;
export function importEmail(value: unknown): string {
  if (typeof value !== 'string') return reject('Email required');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reject('Invalid email');
  return email;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, closed = false;
  const endCell = () => { row.push(cell); cell = ''; closed = false; if (row.length > 100) reject('Maximum 100 columns'); };
  const endRow = () => { endCell(); if (row.some(v => v.trim())) rows.push(row); row = []; if (rows.length > MAX_ROWS + 1) reject('Maximum 10,000 rows'); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else cell += c;
    } else if (c === ',') endCell();
    else if (c === '\r' || c === '\n') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else if (c === '"' && !cell && !closed) quoted = true;
    else { if (closed || c === '"') reject('Malformed CSV quoting'); cell += c; }
    if (cell.length > 10000) reject('Cell exceeds 10,000 characters');
  }
  if (quoted) reject('Unterminated quoted field');
  if (cell || row.length || closed) endRow();
  return rows;
}

// Inspect the ZIP directory before inflating any worksheet. Reject ZIP64 and
// oversized/ambiguous archives, including compressed workbook bombs.
export function validateWorkbookZip(buffer: Buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--)
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) reject('Invalid XLSX archive');
  const count = buffer.readUInt16LE(end + 10), offset = buffer.readUInt32LE(end + 16);
  if (count > 1000 || offset >= end || buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0) reject('Unsupported workbook archive');
  let cursor = offset, expanded = 0;
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) reject('Invalid workbook directory');
    const size = buffer.readUInt32LE(cursor + 24), nameLength = buffer.readUInt16LE(cursor + 28);
    const next = cursor + 46 + nameLength + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
    if (next > end || buffer.readUInt16LE(cursor + 8) & 1) reject('Invalid or encrypted workbook');
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (names.has(name) || name.includes('..') || name.includes('\\')) reject('Invalid workbook entry');
    names.add(name); expanded += size;
    if (expanded > 20 * 1024 * 1024) reject('Expanded workbook exceeds 20 MB');
    const compressed=buffer.readUInt32LE(cursor+20),local=buffer.readUInt32LE(cursor+42),method=buffer.readUInt16LE(cursor+10);
    if(local+30>offset || buffer.readUInt32LE(local)!==0x04034b50 || ![0,8].includes(method) || buffer.readUInt16LE(local+8)!==method) reject('Invalid workbook local entry');
    const localNameLength=buffer.readUInt16LE(local+26),start=local+30+localNameLength+buffer.readUInt16LE(local+28);
    if(start+compressed>offset || buffer.toString('utf8',local+30,local+30+localNameLength)!==name || /vbaProject\.bin$/i.test(name)) reject('Invalid workbook content');
    // ZIP size metadata is untrusted: enforce a hard decompression limit and
    // compare the actual output before ExcelJS parses any XML.
    try {
      const actual=method===0 ? buffer.subarray(start,start+compressed) : inflateRawSync(buffer.subarray(start,start+compressed),{maxOutputLength:Math.max(1,size+1)});
      if(actual.length!==size) reject('Workbook entry size mismatch');
    } catch { reject('Invalid or oversized compressed workbook entry'); }
    cursor = next;
  }
  if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) reject('File is not an XLSX workbook');
}

export async function parseImportFile(filename: unknown, base64: unknown) {
  if (typeof filename !== 'string' || filename.length > 180 || !/\.(csv|xlsx)$/i.test(filename)) reject('Choose a CSV or XLSX file');
  if (typeof base64 !== 'string' || base64.length > 6990508 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) reject('Invalid file encoding or file over 5 MB');
  const buffer = Buffer.from(base64 as string, 'base64');
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) reject('File must be between 1 byte and 5 MB');
  let matrix: string[][];
  if (/\.csv$/i.test(filename as string)) {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, ''); }
    catch { return reject('CSV must be UTF-8 text'); }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) reject('CSV contains binary data');
    matrix = parseCsv(text);
  } else {
    validateWorkbookZip(buffer);
    const workbook = new ExcelJS.Workbook();
    try { await workbook.xlsx.load(buffer as any); } catch { return reject('Unable to read XLSX workbook'); }
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount > MAX_ROWS + 1 || sheet.columnCount > 100) reject('Workbook exceeds row or column limits');
    matrix = [];
    sheet.eachRow(row => {
      const cells: string[] = [];
      for (let i = 1; i <= sheet.columnCount; i++) {
        const cell = row.getCell(i);
        if (cell.type === ExcelJS.ValueType.Formula) reject('Formula cells are not accepted; upload values only');
        if (cell.text.length > 10000) reject('Cell exceeds 10,000 characters');
        cells.push(cell.text);
      }
      matrix.push(cells);
    });
  }
  if (matrix.length < 2 || matrix.length > MAX_ROWS + 1) reject('File requires a header and 1–10,000 rows');
  const headers = matrix[0].map(v => v.trim());
  if (headers.length > 100 || headers.some(v => !v || v.length > 120) || new Set(headers.map(v => v.toLowerCase())).size !== headers.length) reject('Use 1–100 unique, nonempty column headers');
  const rows = matrix.slice(1);
  if (rows.some(row => row.length > headers.length)) reject('A data row has more columns than the header');
  return { headers, rows: rows.map(row => headers.map((_, i) => row[i] || '')) };
}
