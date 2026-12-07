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
test('module switch is off unless COMPANY_MODULE_ENABLED is exactly true',()=>{
  assert.equal(E.companyModuleEnabled({}),false);assert.equal(E.companyModuleEnabled({COMPANY_MODULE_ENABLED:'1'}),false);assert.equal(E.companyModuleEnabled({COMPANY_MODULE_ENABLED:'TRUE'}),false);assert.equal(E.companyModuleEnabled({COMPANY_MODULE_ENABLED:'true'}),true);
});

test('entitlement resolves only an unrevoked grant inside its window and drops unknown features',async()=>{
  let where;const now=new Date('2026-12-07T00:00:00Z');
  const db={companyEntitlementGrant:{findFirst:async q=>{where=q.where;return {id:'g',source:'INTERNAL_PREVIEW',features:['company.access','company.sending','billing.free'],maxEmployees:25,maxDomains:3,dailySendLimit:null,monthlySendLimit:500,expiresAt:new Date('2027-01-01')};}}};
  const e=await E.resolveEntitlement(db,'w',now);
  assert.deepEqual(where,{workspaceId:'w',revokedAt:null,startsAt:{lte:now},expiresAt:{gt:now}});
  assert.equal(e.active,true);assert.equal(e.source,'INTERNAL_PREVIEW');assert.deepEqual(e.features,['company.access','company.sending']);
  assert.equal(E.hasFeature(e,'company.sending'),true);assert.equal(E.hasFeature(e,'company.domains'),false);
  const none=await E.resolveEntitlement({companyEntitlementGrant:{findFirst:async()=>null}},'w');
  assert.equal(none.active,false);assert.equal(none.source,'NONE');
  const p=throwsWith(()=>E.requireFeature(none,'company.access'),'COMPANY_PLAN_REQUIRED',403);assert.equal(p.message,companyCopy.planRequired);
  assert.equal('reason' in E.entitlementSummary(e),false);assert.equal('grantId' in E.entitlementSummary(e),false);
});

test('preview limits follow the approved defaults (3 domains, 90 days)',()=>{assert.equal(E.PREVIEW_LIMITS.maxDomains,3);assert.equal(E.PREVIEW_LIMITS.maxDays,90);});

test('company roles map onto workspace roles and admin and owner checks are enforced',()=>{
  assert.equal(A.companyRole('OWNER'),'OWNER');assert.equal(A.companyRole('ADMIN'),'ADMIN');assert.equal(A.companyRole('EDITOR'),'EMPLOYEE');assert.equal(A.companyRole('ANALYST'),'EMPLOYEE');
  const emp={workspaceId:'w',userId:'u',isAdmin:false,isOwner:false},adm={workspaceId:'w',userId:'a',isAdmin:true,isOwner:false};
  throwsWith(()=>A.requireAdmin(emp),'COMPANY_ADMIN_REQUIRED',403);A.requireAdmin(adm);throwsWith(()=>A.requireOwner(adm),'COMPANY_OWNER_REQUIRED',403);
});

test('visibility helpers scope employees to their own or assigned rows and admins to the company',()=>{
  const emp={workspaceId:'w',userId:'u',isAdmin:false},adm={workspaceId:'w',userId:'a',isAdmin:true};
  assert.deepEqual(A.campaignVisibility(adm),{workspaceId:'w'});
  assert.deepEqual(A.campaignVisibility(emp),{workspaceId:'w',OR:[{ownerUserId:'u'},{assignments:{some:{userId:'u',removedAt:null}}}]});
  assert.deepEqual(A.listVisibility(emp),{workspaceId:'w',OR:[{ownerUserId:'u'},{visibility:'COMPANY',ownerUserId:{not:null}}]});
  assert.deepEqual(A.identityVisibility(emp),{workspaceId:'w',grants:{some:{userId:'u',revokedAt:null}}});
  for(const f of [A.campaignVisibility,A.listVisibility,A.identityVisibility])assert.equal(f(emp).workspaceId,'w');
});

test('company context hides non-members, inactive members and individual workspaces behind the same not-found answer',async()=>{
  const prev=process.env.COMPANY_MODULE_ENABLED;process.env.COMPANY_MODULE_ENABLED='true';
  try{
    const id='00000000-0000-4000-8000-000000000001',grants={findFirst:async()=>null};
    const rows=[null,{status:'SUSPENDED',role:'EDITOR',workspace:{kind:'COMPANY'}},{status:'ACTIVE',role:'OWNER',workspace:{kind:'INDIVIDUAL'}}];
    for(const row of rows){await assert.rejects(A.companyContext({membership:{findUnique:async()=>row},companyEntitlementGrant:grants},id,'u'),e=>status(e)===404&&payload(e).message===companyCopy.companyNotFound);}
    await assert.rejects(A.companyContext({},'not-a-uuid','u'),e=>status(e)===404);
    const c=await A.companyContext({membership:{findUnique:async()=>({status:'ACTIVE',role:'EDITOR',workspace:{kind:'COMPANY'}})},companyEntitlementGrant:grants},id,'u');
    assert.equal(c.role,'EMPLOYEE');assert.equal(c.isAdmin,false);assert.equal(c.entitlement.active,false);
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
  for(const [k,v] of Object.entries(companyCopy)){assert.match(v,/^[A-Z].*[.)]$/,k);assert.doesNotMatch(v,/\b(DNS|DKIM|SPF|DMARC|API|entitlement|workspace|null|undefined|HTTP|JSON|uuid)\b/i,k);}
});
