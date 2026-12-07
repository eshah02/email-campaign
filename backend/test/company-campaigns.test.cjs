const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {companyDocument,CAMPAIGN_STATUS_TEXT}=require('../dist/company/campaigns.service.js');
const {renderEmail}=require('../dist/campaigns/email-document.js');
const {dispatchText,DISPATCH_TEXT}=require('../dist/company/copy.js');
const JARGON=/\b(workspace|Owner, Admin|Campaign Manager|SMTP|Resend|DNS|DKIM|SPF|relay|revision|dispatch|backend|HTTPS|webhook)\b|[A-Z]{3,}_[A-Z_]+/i;

test('the simple company editor always produces a valid email with an unsubscribe link',()=>{
  for(const [h,m] of [['Hello {{first_name}}','Our offer.'],['',''],['A heading','Line one\nLine two']]){
    const r=renderEmail(companyDocument(h,m));
    assert.ok(r.unsubscribe,'unsubscribe block present');
    assert.ok(!r.html.includes('{{'),'tokens are rendered');
  }
  const ids=companyDocument('x','y').blocks.map(b=>b.id);assert.ok(!ids.includes('logo')&&!ids.includes('cta'));assert.equal(ids.at(-1),'unsubscribe');
});

test('every sending-engine safety check has a plain company explanation',()=>{
  const engine=fs.readFileSync(path.join(__dirname,'../src/sending/dispatch-readiness.ts'),'utf8')+fs.readFileSync(path.join(__dirname,'../src/sending/sending.service.ts'),'utf8')+fs.readFileSync(path.join(__dirname,'../src/sending/company-rules.ts'),'utf8');
  const codes=[...new Set([...engine.matchAll(/\b([A-Z][A-Z_]{6,}(?:REQUIRED|REVOKED|SUSPENDED|INVALIDATED|DUTIES|CHANGED|DISABLED|REACHED|OWNED|STOPPED))\b/g)].map(m=>m[1]))];
  assert.ok(codes.length>=25,'parsed '+codes.length);
  const generic=codes.filter(c=>dispatchText(c)===DISPATCH_TEXT.OTHER);
  assert.deepEqual(generic.filter(c=>!['APPROVAL_REQUIRED','SENDER_CONNECTION_REQUIRED','SENDER_IDENTIFICATION_REQUIRED','UNSUBSCRIBE_CONTENT_REQUIRED','SAVE_NEW_REVISION_WITH_AUDIENCE','SENDER_CHANGED_SAVE_AND_REAPPROVE','GOOGLE_CONNECTION_NOT_OWNED','AUTOMATION_NOT_ACTIVE','EXPERIMENT_APPROVER_REVOKED','EXPERIMENT_NOT_ACTIVE','DISPATCH_BLOCKED','NO_LONGER_ELIGIBLE','CAMPAIGN_CANCELLED','AUDIENCE_LIMIT_EXCEEDED','SENDING_SUSPENDED','CAMPAIGN_SENDING_SUSPENDED','DISPATCH_STATE_CHANGED'].includes(c)),[],'codes without a specific explanation');
  for(const text of Object.values(DISPATCH_TEXT)){assert.match(text,/^[A-Z].*\.$/);assert.doesNotMatch(text,JARGON,text);}
});

test('campaign statuses have plain labels',()=>{
  for(const s of ['DRAFT','IN_REVIEW','CHANGES_REQUESTED','APPROVED','SCHEDULED','SENDING','PAUSED','COMPLETED','CANCELLED'])assert.ok(CAMPAIGN_STATUS_TEXT[s],s);
  for(const v of Object.values(CAMPAIGN_STATUS_TEXT))assert.doesNotMatch(v,/_/);
});
