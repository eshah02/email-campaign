const {test}=require('node:test');
const assert=require('node:assert/strict');
const ExcelJS=require('exceljs');
const {parseCsv,parseImportFile,validateWorkbookZip}=require('../dist/import-file');
const encode=text=>Buffer.from(text).toString('base64');
test('CSV handles quoted commas, escaped quotes, BOM, CRLF and embedded newlines',async()=>{
  const result=await parseImportFile('people.csv',encode('\uFEFFemail,company\r\na@example.test,"One, ""Two""\nThree"\r\n'));
  assert.deepEqual(result.rows,[['a@example.test','One, "Two"\nThree']]);
});
test('CSV rejects malformed quotes, binary, invalid UTF-8, duplicate headers and extra columns',async()=>{
  for(const text of ['email\na"b','email\n"unterminated','email\n\x00bad','email,EMAIL\na,b','email\na,b'])
    await assert.rejects(()=>parseImportFile('bad.csv',encode(text)));
  await assert.rejects(()=>parseImportFile('bad.csv',Buffer.from([255,254,0]).toString('base64')));
});
test('import limits reject oversized, empty, invalid type and misleading extension files',async()=>{
  for(const [name,data] of [['a.exe',encode('email\na@b.test')],['a.xlsx',encode('email\na@b.test')],['a.csv',''],['a.csv','A'.repeat(6990510)]])
    await assert.rejects(()=>parseImportFile(name,data));
  assert.throws(()=>parseCsv('email\n'+Array(10001).fill('a@b.test').join('\n')),/10,000/);
  assert.throws(()=>parseCsv(Array(101).fill('a').join(',')),/100 columns/);
});
test('XLSX parser reads a real workbook and rejects formula cells',async()=>{
  const workbook=new ExcelJS.Workbook();const sheet=workbook.addWorksheet('Contacts');
  sheet.addRow(['email','company']);sheet.addRow(['person@example.test','Studio']);
  const buffer=await workbook.xlsx.writeBuffer();
  assert.equal((await parseImportFile('contacts.xlsx',Buffer.from(buffer).toString('base64'))).rows[0][0],'person@example.test');
  sheet.getCell('B2').value={formula:'1+1',result:2};
  await assert.rejects(()=>workbook.xlsx.writeBuffer().then(data=>parseImportFile('contacts.xlsx',Buffer.from(data).toString('base64'))),/Formula/);
});
test('workbook directory prevents excessive expansion before decompression',()=>{
  const name=Buffer.from('xl/workbook.xml');
  const central=Buffer.alloc(46+name.length);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(21*1024*1024,24);central.writeUInt16LE(name.length,28);name.copy(central,46);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(0,16);
  assert.throws(()=>validateWorkbookZip(Buffer.concat([central,end])),/20 MB/);
});
