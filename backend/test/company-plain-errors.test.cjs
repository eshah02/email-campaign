const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {plainMessage}=require('../dist/company/plain-errors.js');
const {companyCopy}=require('../dist/company/copy.js');
const JARGON=/\b(workspace|revision|dispatch|relay|SMTP|Resend|segment|Owner, Admin)\b|[A-Z]{3,}_[A-Z_]{3,}/i;

test('engine refusals with workspace or technical wording are rewritten for company users',()=>{
  const dir=path.join(__dirname,'../src');
  const files=['sending/domain-onboarding.service.ts','sending/sending-setup.service.ts','sending/sender-authorization.ts','campaigns/campaign.service.ts','sending/sending.service.ts','audience/audience.service.ts'].map(f=>path.join(dir,f)).filter(f=>fs.existsSync(f));
  const messages=new Set();
  for(const f of files){const src=fs.readFileSync(f,'utf8');for(const m of src.matchAll(/(?:fail|conflict|invalid|bad)[(]'([^']+)'/g))messages.add(m[1]);for(const m of src.matchAll(/message: *'([^']+)'/g))messages.add(m[1]);}
  assert.ok(messages.size>=60,'parsed '+messages.size);
  const leaks=[...messages].filter(m=>JARGON.test(m)).filter(m=>{const p=plainMessage(m);return !p||JARGON.test(p.replace(/[{][{][a-z_]+[}][}]/g,''));});
  assert.deepEqual(leaks,[],'engine messages that would reach company users with technical wording');
});

test('company messages pass through unchanged and rewrites are plain sentences',()=>{
  for(const text of Object.values(companyCopy))assert.equal(plainMessage(text),null,text);
  for(const m of ['This domain is disabled. Ask your workspace administrator to review it.','Separation of duties requires a different reviewer','Use the active dispatch job controls before changing campaign state or schedule.'])assert.match(plainMessage(m),/^[A-Z].*\.$/);
  assert.equal(plainMessage('This domain is disabled. Ask your workspace administrator to review it.'),'This domain is disconnected. Reconnect it in Domains first.');
});
