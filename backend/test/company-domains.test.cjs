const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const C=require('../dist/company/domain-catalogue.js');
const engine=fs.readFileSync(path.join(__dirname,'../src/sending/domain-setup-readiness.ts'),'utf8');
const JARGON=/\b(DNS|DKIM|SPF|DMARC|TXT|CNAME|MX|API|workspace|relay|null|undefined|HTTP|JSON)\b/i;

test('every check code the domain engine can produce has a plain-language entry',()=>{
  const codes=[...new Set([...engine.matchAll(/code:'([A-Z_]+)'/g)].map(m=>m[1]))];
  const classified=[...new Set([...engine.matchAll(/'(SPF_MULTIPLE|SPF_MERGE_REQUIRED|PROVIDER_TEMPORARY_FAILURE|PROVIDER_PENDING)'/g)].map(m=>m[1]))];
  assert.ok(codes.length>=10,'engine codes were parsed');
  for(const code of [...codes,...classified])assert.ok(C.CHECK_TEXT[code],'missing check text for '+code);
});

test('every blocker code the domain engine can produce has a plain-language entry',()=>{
  const block=engine.slice(engine.indexOf('const msg={'),engine.indexOf('} as const;',engine.indexOf('const msg={')));
  const codes=[...block.matchAll(/^\s+([A-Z_]+):/gm)].map(m=>m[1]);
  const pushed=[...engine.matchAll(/blockers\.push\(b\('([A-Z_]+)'/g)].map(m=>m[1]);
  assert.ok(codes.length>=15&&pushed.length>=15);
  for(const code of new Set([...codes,...pushed]))assert.ok(C.BLOCKER_TEXT[code],'missing blocker text for '+code);
});

test('catalogue text is plain English: no technical record names, every problem says how to fix it',()=>{
  for(const [k,v] of [...Object.entries(C.CHECK_TEXT),...Object.entries(C.BLOCKER_TEXT),...Object.entries(C.STATUS_TEXT)]){
    for(const field of ['title','detail','fix'])if(v[field]!==undefined){assert.doesNotMatch(v[field],JARGON,k+'.'+field);assert.match(v[field],/^[A-Z“]/,k+'.'+field);}
  }
  for(const [k,v] of Object.entries(C.CHECK_TEXT))if(!/_FOUND$|_VERIFIED$/.test(k))assert.ok(v.fix,'needs a fix: '+k);
  for(const [k,v] of Object.entries(C.BLOCKER_TEXT))assert.ok(v.fix,'needs a fix: '+k);
  assert.equal(C.explainCheck('SOMETHING_NEW').title,'Status unknown');assert.equal(C.explainBlocker('OWNERSHIP_FOUND').title,'Ownership confirmed');
});

test('simplified status reduces every engine stage to an admin-friendly state',()=>{
  const s=(stage,o={})=>C.simpleStatus({disabled:false,stage,domainAuthenticated:false,lastCheckedAt:'2026-12-07T00:00:00Z',...o});
  assert.equal(s('READY_TO_SEND'),'CONNECTED');assert.equal(s('AUTHENTICATED_NEEDS_SENDER'),'CONNECTED');assert.equal(s('AUTHENTICATED_SENDING_PAUSED'),'CONNECTED');
  assert.equal(s('NEEDS_FRESH_CHECK'),'CHECK_DUE');assert.equal(s('WAITING_FOR_DNS'),'WAITING');assert.equal(s('NEEDS_ACTION'),'ACTION_NEEDED');assert.equal(s('NEEDS_ACTION',{lastCheckedAt:null}),'NOT_STARTED');
  assert.equal(s('NEEDS_SUPPORT'),'NEEDS_SUPPORT');assert.equal(s('SUSPENDED'),'DISCONNECTED');assert.equal(s('READY_TO_SEND',{disabled:true}),'DISCONNECTED');
  assert.equal(s('NEEDS_ACTION',{domainAuthenticated:true}),'CONNECTED');
  assert.equal(C.usableStatus('CONNECTED'),true);assert.equal(C.usableStatus('CHECK_DUE'),true);for(const x of ['WAITING','ACTION_NEEDED','NOT_STARTED','NEEDS_SUPPORT','DISCONNECTED'])assert.equal(C.usableStatus(x),false);
  for(const stage of ['SUSPENDED','NEEDS_SUPPORT','READY_TO_SEND','AUTHENTICATED_SENDING_PAUSED','AUTHENTICATED_NEEDS_SENDER','NEEDS_FRESH_CHECK','WAITING_FOR_DNS','NEEDS_ACTION'])assert.ok(engine.includes("'"+stage+"'"),'stage list matches engine: '+stage);
});

test('IT instructions list both host forms and warn against duplicate policy records',()=>{
  const text=C.itInstructions('acme.example',[{type:'TXT',host:'_campaignos.acme.example',relativeHost:'_campaignos',value:'campaignos-domain-verification=abc',priority:null,purposeText:'Proves your company owns this domain'},{type:'MX',host:'send.acme.example',relativeHost:'send',value:'feedback-smtp.example',priority:10,purposeText:'Allows EmailGenZ to send email for your domain'}],{name:'Cloudflare',url:'https://dash.cloudflare.com/'});
  assert.match(text,/Cloudflare \(https:\/\/dash\.cloudflare\.com\/\)/);assert.match(text,/Host \(full\): _campaignos\.acme\.example/);assert.match(text,/Host \(short\): _campaignos/);assert.match(text,/Priority: 10/);assert.match(text,/edit the existing record instead of adding a second one/);
  assert.match(C.itInstructions('acme.example',[],{name:'Your DNS provider',url:null}),/at our domain provider\./);
});
