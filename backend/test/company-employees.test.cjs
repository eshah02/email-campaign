const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {quota}=require('../dist/company/employees.service.js');
const {ACTIVITY_TEXT,describe}=require('../dist/company/activity.js');
const {companyCopy}=require('../dist/company/copy.js');
const JARGON=/\b(workspace|EDITOR|OWNER|ADMIN|null|undefined|metadata|API|HTTP|JSON|uuid|grant)\b|company\.[a-z]/;

test('personal quotas: unchanged, cleared, or a whole number within the company ceiling',()=>{
  assert.equal(quota(undefined,40,100),40);
  assert.equal(quota(null,40,100),null);
  assert.equal(quota('',40,100),null);
  assert.equal(quota(100,null,100),100);
  for(const bad of [0,-1,1.5,'10',10_000_001])assert.throws(()=>quota(bad,null,null),e=>e.getResponse().message===companyCopy.quotaInvalid,String(bad));
  assert.throws(()=>quota(101,null,100),e=>e.getResponse().message===companyCopy.quotaAboveCompany);
  assert.equal(quota(5_000_000,null,null),5_000_000,'no ceiling when neither the company nor the plan sets one');
});

test('every company audit action written in the code has a plain activity sentence',()=>{
  const dir=path.join(__dirname,'../src/company'),src=fs.readdirSync(dir).filter(f=>f.endsWith('.ts')).map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n');
  const written=new Set([...src.matchAll(/audit\([^,]+,[^,]+,[^,]+,\s*'([a-z_]+(?:\.[a-z_]+)+)'/g)].map(m=>'company.'+m[1]).concat([...src.matchAll(/action:\s*'(company\.[a-z._]+)'/g)].map(m=>m[1])));
  assert.ok(written.size>=15,'parsed '+written.size);
  for(const a of written)assert.ok(ACTIVITY_TEXT[a],'missing activity text for '+a);
  // Campaign actions are audited as 'campaign.' + action (campaigns.service.ts).
  for(const a of ['request_approval','approve','reject','schedule','unschedule','send','pause','resume','cancel'])assert.ok(ACTIVITY_TEXT['company.campaign.'+a],a);
});

test('activity sentences are complete, plain English with sensible fallbacks',()=>{
  const names={person:id=>id==='u1'?'Jane':'A former member',address:id=>id==='s1'?'news@acme.example':'a removed address'};
  const meta={userId:'u1',senderId:'s1',reassignedTo:'u2',role:'EDITOR',to:'ADMIN',domain:'acme.example',email:'news@acme.example',granted:1,skipped:0,expiresAt:'2027-01-31T00:00:00.000Z'};
  for(const action of Object.keys(ACTIVITY_TEXT)){
    for(const m of [meta,{}]){
      const text=describe({action,actorUserId:'u1',metadata:m},names);
      assert.match(text,/^[A-Z].*\.$/,action+': '+text);
      assert.doesNotMatch(text,JARGON,action+': '+text);
      assert.doesNotMatch(text,/\s\.|\s{2}/,action+': '+text);
    }
  }
  assert.equal(describe({action:'company.employee.role_changed',actorUserId:'u1',metadata:{userId:'u1',to:'ADMIN'}},names),'Jane made Jane an admin.');
  assert.equal(describe({action:'company.preview.granted',actorUserId:'x',metadata:{platformAdministrator:true,expiresAt:'2027-01-31T00:00:00.000Z'}},names),'EmailGenZ gave the company early access until 31 January 2027.');
  assert.equal(describe({action:'workspace.member.removed',actorUserId:'u1',metadata:{}},names),null,'technical engine events are not shown');
});
