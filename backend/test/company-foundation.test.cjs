const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const E=require('../dist/company/entitlement.js'),A=require('../dist/company/company-access.js'),V=require('../dist/company/validate.js'),G=require('../dist/company/legacy-guard.js'),{companyCopy}=require('../dist/company/copy.js');
const status=e=>e.getStatus(),payload=e=>e.getResponse();
const throwsWith=(fn,code,st)=>{try{fn();}catch(e){assert.equal(status(e),st);if(code)assert.equal(payload(e).code,code);return payload(e);}assert.fail('expected an error');};

test('R-13: staff sender confirmation is testing-only and refused in production even when the flag is set',()=>{
  const f=E.staffSenderConfirmation;
  assert.equal(f({}),'OFF');assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'1'}),'OFF');
  assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'true',RAILWAY_ENVIRONMENT_NAME:'staging',NODE_ENV:'production'}),'ALLOWED');
  assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'true',NODE_ENV:'test'}),'ALLOWED','local and test processes');
  assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'true',RAILWAY_ENVIRONMENT_NAME:'production',NODE_ENV:'production'}),'PRODUCTION');
  assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'true',RAILWAY_ENVIRONMENT_NAME:' Production '}),'PRODUCTION','case and spaces');
  assert.equal(f({COMPANY_STAFF_SENDER_CONFIRMATION:'true',NODE_ENV:'production'}),'PRODUCTION','a production process that cannot prove it is not production is refused');
});
test('Company & Team is on for every signed-in user; COMPANY_MODULE_ENABLED=false is the off switch',()=>{
  for(const v of [undefined,'','true','1','TRUE'])assert.equal(E.companyModuleEnabled(v===undefined?{}:{COMPANY_MODULE_ENABLED:v}),true,String(v));
  for(const v of ['false','FALSE',' false '])assert.equal(E.companyModuleEnabled({COMPANY_MODULE_ENABLED:v}),false,v);
});

test('entitlement resolves only an unrevoked grant inside its window and drops unknown features',async()=>{
  let where;const now=new Date('2026-12-07T00:00:00Z');
  const db={subscription:{findMany:async()=>[]},companyEntitlementGrant:{findFirst:async q=>{where=q.where;return {id:'g',source:'INTERNAL_PREVIEW',features:['company.access','company.sending','billing.free'],maxEmployees:25,maxDomains:3,dailySendLimit:null,monthlySendLimit:500,expiresAt:new Date('2027-01-01')};}}};
  const e=await E.resolveEntitlement(db,'w',now);
  assert.deepEqual(where,{workspaceId:'w',revokedAt:null,startsAt:{lte:now},expiresAt:{gt:now}});
  assert.equal(e.active,true);assert.equal(e.source,'INTERNAL_PREVIEW');assert.deepEqual(e.features,['company.access','company.sending']);
  assert.equal(E.hasFeature(e,'company.sending'),true);assert.equal(E.hasFeature(e,'company.domains'),false);
  const none=await E.resolveEntitlement({subscription:{findMany:async()=>[]},companyEntitlementGrant:{findFirst:async()=>null}},'w');
  assert.equal(none.active,false);assert.equal(none.source,'NONE');
  const p=throwsWith(()=>E.requireFeature(none,'company.access'),'COMPANY_PLAN_REQUIRED',403);assert.equal(p.message,companyCopy.planRequired);
  assert.equal('reason' in E.entitlementSummary(e),false);assert.equal('grantId' in E.entitlementSummary(e),false);
});

test('preview limits follow the approved defaults (3 domains, 90 days)',()=>{assert.equal(E.PREVIEW_LIMITS.maxDomains,3);assert.equal(E.PREVIEW_LIMITS.maxDays,90);});

test('Phase C: company roles are the five workspace roles; unknown values get the least access',()=>{
  for(const r of ['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR','ANALYST'])assert.equal(A.companyRole(r),r);
  assert.equal(A.companyRole('SOMETHING_ELSE'),'ANALYST');assert.equal(A.companyRole(''),'ANALYST');
  const ctx=(role,extra={})=>({workspaceId:'w',userId:'u',role,isAdmin:role==='OWNER'||role==='ADMIN',isOwner:role==='OWNER',...extra});
  throwsWith(()=>A.requireAdmin(ctx('CAMPAIGN_MANAGER')),'COMPANY_ADMIN_REQUIRED',403);A.requireAdmin(ctx('ADMIN'));throwsWith(()=>A.requireOwner(ctx('ADMIN')),'COMPANY_OWNER_REQUIRED',403);
  throwsWith(()=>A.requireCapability(ctx('EDITOR'),'campaigns.send'),'COMPANY_ROLE_NOT_ALLOWED',403);A.requireCapability(ctx('CAMPAIGN_MANAGER'),'campaigns.send');
});

test('Phase C permission matrix (final D-C2/D-C3/D-C5): Owner and Admin everything in the table; Campaign Manager the campaign lifecycle and own exports; Editor content; Analyst read and export',()=>{
  const can=(role,cap)=>A.roleCan(role,cap);
  const caps=Object.keys(A.CAPABILITIES);
  for(const cap of caps)assert.equal(can('OWNER',cap),true,'Owner must have '+cap);
  for(const cap of caps)assert.equal(can('ADMIN',cap),true,'Admin '+cap);
  // D-C2: no capability gives anyone, the Owner included, automatic access to another member's private contacts.
  assert.ok(!caps.some(cap=>/companyWide|allContacts|memberContacts/.test(cap)),'no company-wide contact capability exists');
  const expect={
    CAMPAIGN_MANAGER:['reports.own','reports.export','campaigns.create','campaigns.audience','campaigns.send','contacts.use'],
    EDITOR:['reports.own','campaigns.create'],
    ANALYST:['reports.company','reports.own','reports.export'],
  };
  for(const [role,allowed] of Object.entries(expect))for(const cap of caps)assert.equal(can(role,cap),allowed.includes(cap),`${role} ${cap}`);
  // Optional roles are never required: everything an Editor or Analyst can do, an Owner, Admin and (for campaign work) a Campaign Manager can do too.
  for(const cap of [...expect.EDITOR,...expect.ANALYST])assert.ok(can('OWNER',cap)&&can('ADMIN',cap));
  for(const cap of expect.EDITOR)assert.ok(can('CAMPAIGN_MANAGER',cap));
  assert.deepEqual([...A.ADMIN_MANAGED_ROLES],['CAMPAIGN_MANAGER','EDITOR','ANALYST'],'Admins never manage Owners or Admins');
  assert.deepEqual([...A.SETTINGS_ROLES],['CAMPAIGN_MANAGER']);
});

test('visibility helpers: Owner and Admin see every campaign; lists are own, company-shared, or (R-14) shared by their owner, for the Owner too',()=>{
  const ctx=(role,userId='u')=>({workspaceId:'w',userId,role,isAdmin:role==='OWNER'||role==='ADMIN',isOwner:role==='OWNER'});
  const emp=ctx('CAMPAIGN_MANAGER'),adm=ctx('ADMIN','a'),own=ctx('OWNER','o');
  assert.deepEqual(A.campaignVisibility(adm),{workspaceId:'w'});assert.deepEqual(A.campaignVisibility(own),{workspaceId:'w'});
  for(const r of ['CAMPAIGN_MANAGER','EDITOR','ANALYST'])assert.deepEqual(A.campaignVisibility(ctx(r)),{workspaceId:'w',OR:[{ownerUserId:'u'},{assignments:{some:{userId:'u',removedAt:null}}}]});
  assert.deepEqual(A.listVisibility(emp),{workspaceId:'w',OR:[{ownerUserId:'u'},{visibility:'COMPANY',ownerUserId:{not:null}}]});
  assert.deepEqual(A.listVisibility(adm,['x']),{workspaceId:'w',OR:[{ownerUserId:'a'},{visibility:'COMPANY',ownerUserId:{not:null}},{ownerUserId:{in:['x']}}]},'R-14 for admins');
  assert.deepEqual(A.listVisibility(own),{workspaceId:'w',OR:[{ownerUserId:'o'},{visibility:'COMPANY',ownerUserId:{not:null}}]},'D-C2: the Owner does not see members’ private lists');
  assert.deepEqual(A.listVisibility(own,['x']),{workspaceId:'w',OR:[{ownerUserId:'o'},{visibility:'COMPANY',ownerUserId:{not:null}},{ownerUserId:{in:['x']}}]},'R-14: only lists of members who share');
  for(const r of ['CAMPAIGN_MANAGER','EDITOR','ANALYST'])assert.deepEqual(A.listVisibility(ctx(r),['x']),{workspaceId:'w',OR:[{ownerUserId:'u'},{visibility:'COMPANY',ownerUserId:{not:null}}]},'sharing never widens what '+r+' sees');
  assert.deepEqual(A.identityVisibility(emp),{workspaceId:'w',grants:{some:{userId:'u',revokedAt:null}}});
  for(const f of [A.campaignVisibility,A.listVisibility,A.identityVisibility])assert.equal(f(emp).workspaceId,'w');
});

test('company context hides non-members, inactive members and individual workspaces behind the same not-found answer',async()=>{
  const prev=process.env.COMPANY_MODULE_ENABLED;process.env.COMPANY_MODULE_ENABLED='true';
  try{
    const id='00000000-0000-4000-8000-000000000001',grants={findFirst:async()=>null};
    const rows=[null,{status:'SUSPENDED',role:'CAMPAIGN_MANAGER',workspace:{kind:'COMPANY'}},{status:'ACTIVE',role:'OWNER',workspace:{kind:'INDIVIDUAL'}}];
    for(const row of rows){await assert.rejects(A.companyContext({membership:{findUnique:async()=>row},subscription:{findMany:async()=>[]},companyEntitlementGrant:grants},id,'u'),e=>status(e)===404&&payload(e).message===companyCopy.companyNotFound);}
    await assert.rejects(A.companyContext({},'not-a-uuid','u'),e=>status(e)===404);
    for(const role of ['CAMPAIGN_MANAGER','EDITOR','ANALYST']){
      const c=await A.companyContext({membership:{findUnique:async()=>({status:'ACTIVE',role,workspace:{kind:'COMPANY'}})},subscription:{findMany:async()=>[]},companyEntitlementGrant:grants},id,'u');
      assert.equal(c.role,role);assert.equal(c.isAdmin,false);assert.equal(c.isOwner,false);assert.equal(c.entitlement.active,false);
    }
    const o=await A.companyContext({membership:{findUnique:async()=>({status:'ACTIVE',role:'OWNER',workspace:{kind:'COMPANY'}})},subscription:{findMany:async()=>[]},companyEntitlementGrant:grants},id,'u');
    assert.equal(o.isAdmin,true);assert.equal(o.isOwner,true);
    process.env.COMPANY_MODULE_ENABLED='false';
    await assert.rejects(A.companyContext({},id,'u'),e=>status(e)===503&&payload(e).code==='COMPANY_MODULE_DISABLED');
  }finally{if(prev===undefined)delete process.env.COMPANY_MODULE_ENABLED;else process.env.COMPANY_MODULE_ENABLED=prev;}
});

test('validators reject unknown fields, control characters, bad websites and stale versions with plain messages',()=>{
  throwsWith(()=>V.body({name:'x',extra:1},['name']),null,400);throwsWith(()=>V.body([],['name']),null,400);
  assert.equal(V.text('  Acme  ','m',80),'Acme');throwsWith(()=>V.text('a\u0000b','m',80),null,400);throwsWith(()=>V.text('','m',80,{required:true}),null,400);throwsWith(()=>V.text('x'.repeat(81),'m',80),null,400);
  assert.equal(V.website('https://example.com/'),'https://example.com');assert.equal(V.website(''),'');
  for(const bad of ['javascript:alert(1)','ftp://example.com','example','http://localhost'])throwsWith(()=>V.website(bad),null,400);
  throwsWith(()=>V.version(undefined),'VERSION_REQUIRED',409);assert.equal(V.whole(undefined,'m',1,3,3),3);assert.equal(V.whole(null,'m',1,3,3),null);throwsWith(()=>V.whole(4,'m',1,3,3),null,400);throwsWith(()=>V.whole(1.5,'m',1,3,3),null,400);
  assert.equal(V.optionalEmail(' Hello@Example.com ','m'),'hello@example.com');throwsWith(()=>V.optionalEmail('nope','m'),null,400);
});

test('legacy-route guard identifies company workspaces and caches the immutable kind',async()=>{
  let calls=0;const db={workspace:{findUnique:async({where})=>{calls++;return where.id.endsWith('1')?{kind:'COMPANY'}:where.id.endsWith('2')?{kind:'INDIVIDUAL'}:null;}}};
  const c='00000000-0000-4000-8000-0000000000a1',i='00000000-0000-4000-8000-0000000000a2',missing='00000000-0000-4000-8000-0000000000a3';
  assert.equal(await G.isCompanyWorkspace(db,c),true);assert.equal(await G.isCompanyWorkspace(db,c),true);assert.equal(await G.isCompanyWorkspace(db,i),false);assert.equal(await G.isCompanyWorkspace(db,missing),false);assert.equal(await G.isCompanyWorkspace(db,'x'),false);
  assert.equal(calls,3);
  const guard=fs.readFileSync(path.join(__dirname,'../src/auth/auth.guard.ts'),'utf8');
  assert.match(guard,/isCompanyWorkspace\(this\.auth\.db,id!\)\)throw new HttpException\(\{message:COMPANY_LEGACY_ROUTE_MESSAGE,code:'COMPANY_WORKSPACE_ROUTE'\},404\)/);
});

test('company API copy is plain English without technical jargon',()=>{
  const texts=Object.entries(companyCopy).flatMap(([k,v])=>typeof v==='function'?[...Object.keys(A.CAPABILITIES),'unknown'].map(cap=>[k+':'+cap,v(cap)]):[[k,v]]);
  for(const [k,v] of texts){assert.match(v,/^[A-Z].*[.)]$/,k);assert.doesNotMatch(v,/(DNS|DKIM|SPF|DMARC|API|entitlement|workspace|null|undefined|HTTP|JSON|uuid|CAMPAIGN_MANAGER|EDITOR|ANALYST)/i,k);}
});

test('D-C5 CSV fields: quoted, quotes doubled, formulas neutralised, dates in UTC ISO, empty values empty',()=>{
  const {csvField,csvLine}=require('../dist/company/report-export');
  assert.equal(csvField('Plain'),'"Plain"');
  assert.equal(csvField('Say "hi", then\nleave'),'"Say ""hi"", then\nleave"');
  for(const bad of ['=HYPERLINK("x")','+1+1','-2+3','@SUM(A1)','\t=1','  =cmd'])assert.ok(csvField(bad).startsWith('"\''),'formula neutralised: '+bad);
  assert.equal(csvField(null),'""');assert.equal(csvField(undefined),'""');assert.equal(csvField(''),'""');
  assert.equal(csvField(0),'"0"');assert.equal(csvField(12.5),'"12.5"');
  assert.equal(csvField(new Date('2026-12-09T10:11:12.000Z')),'"2026-12-09T10:11:12.000Z"');
  assert.equal(csvField('Zoë – ü'),'"Zoë – ü"','UTF-8 text unchanged');
  assert.equal(csvLine(['a','b']),'"a","b"\r\n');
});
