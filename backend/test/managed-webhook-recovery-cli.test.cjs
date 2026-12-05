const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../scripts/recover-managed-webhook.cjs'),'utf8');
// The real compiled scope guard is exercised; only Prisma, the provider and recovery are mocked.
const scope=require('../dist/sending/managed-webhook-recovery-scope');
const WS='d8086ac7-c711-42c2-8688-ec34ac2e0c56',DOMAIN='marketing.rootsmultimedia.com',PROVIDER='1138d725-66ed-4d8e-94b4-ae38a625e4b7',SD='0f5e0c1e-2b8a-4c55-9d43-5b7f0e9c0a11',OTHER='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DB_URL='postgresql://synthetic:unused-secret@synthetic.railway.internal/railway';
const SCOPE_PATH='/approved/roots-recovery-scope.json';
const approved=(over={})=>({workspaceId:WS,workspaceName:'roots',domain:DOMAIN,providerDomainId:PROVIDER,approvedBy:'platform-owner',ticket:'OPS-7C-1',approvedAt:new Date(Date.now()-3600000).toISOString(),...over});
const healthy=()=>({workspace:{id:WS,name:'roots',slug:'ws-3f9a1c7e5b2d4a6c8e'},sendingDomain:{id:SD,workspaceId:WS},binding:{workspaceId:WS,sendingDomainId:SD,providerDomainId:PROVIDER}});
async function run({status='CONNECTED',check=false,argv,state=healthy(),env={},scopeFile=JSON.stringify(approved()),scopeArgs=['--scope-file',SCOPE_PATH]}={}){
 const logs=[],calls={tests:0,apply:0,previews:0,reads:[]},order=[],endpoint='https://email-campaign-os.vercel.app/api/webhooks/email-provider/resend-managed';
 let readOnly=false;
 const read=(model,value)=>async arg=>{assert.ok(readOnly,'Scope read before SET TRANSACTION READ ONLY');calls.reads.push({model,where:arg.where});return value};
 const tx={$executeRawUnsafe:async sql=>{assert.match(sql,/^(?:SET TRANSACTION READ ONLY|SET LOCAL statement_timeout=)/);if(sql==='SET TRANSACTION READ ONLY')readOnly=true},$queryRawUnsafe:async()=>[{matches:true,read_only:true}],
  workspace:{findUnique:async arg=>{const w=state.workspace;return read('workspace',w&&arg.where.id===w.id?{id:w.id,name:w.name}:null)(arg)}},
  sendingDomain:{findUnique:read('sendingDomain',state.sendingDomain)},managedSendingDomain:{findUnique:read('managedSendingDomain',state.binding)}};
 class PrismaClient{$transaction(fn){readOnly=false;return fn(tx)}async $disconnect(){}}
 class ManagedWebhookRecovery{async preview(id,domain){calls.previews++;order.push('preview');assert.equal(id,WS);assert.equal(domain,DOMAIN);return {x:{r:{id:'synthetic-relay'}},report:{alreadyApplied:true,changed:false,ready:true}}}async recover(){calls.apply++;throw Error('Unexpected apply')}}
 class SendingSetupService{async testRelay(){calls.tests++;return {status}}}
 const process={argv:['node','script',...(argv||['--workspace-id',WS,'--domain',DOMAIN]),...scopeArgs,...(check?['--test-connection']:[])],env:{DATABASE_URL:DB_URL,RAILWAY_GIT_COMMIT_SHA:'synthetic-reviewed-release',CAMPAIGN_SENDING_SUSPENDED:'true',...env}};
 const modules={'reflect-metadata':{},'@prisma/client':{PrismaClient},'../dist/sending/managed-provider':{ManagedProvider:class{}},'../dist/sending/managed-webhook-recovery':{ManagedWebhookRecovery,managedWebhookEndpoint:()=>endpoint},'../dist/sending/domain-dns':{inspectDomain:()=>{throw Error('Unexpected DNS')}},'../dist/sending/sending-setup.service':{SendingSetupService},'../dist/sending/managed-webhook-recovery-scope':scope,'node:fs':{readFileSync:(file,enc)=>{assert.equal(enc,'utf8');if(file!==SCOPE_PATH||scopeFile===null)throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return scopeFile}}};
 const raw=[];
 await vm.runInNewContext(source,{process,URL,require:name=>{assert.ok(Object.hasOwn(modules,name),'Unexpected module');return modules[name]},console:{log:s=>{raw.push(s);logs.push(JSON.parse(s))}},setTimeout:()=>{throw Error('Unexpected provider request')}});
 for(const s of raw)assert.ok(!s.includes('unused-secret')&&!s.includes('postgresql://'),'Output must never contain database credentials');
 return {exit:process.exitCode||0,logs,calls};
}
const refused=(r,code)=>{assert.equal(r.exit,1);assert.equal(r.logs.length,1);assert.equal(r.logs[0].passed,false);assert.equal(r.logs[0].errorCode,code);assert.equal(r.calls.previews,0,'No preview after a failed scope check');assert.equal(r.calls.apply,0);assert.equal(r.calls.tests,0)};

test('recovery CLI default is read-only, verifies scope by UUID and never tests or applies',async()=>{const r=await run();assert.equal(r.exit,0);assert.equal(r.calls.tests,0);assert.equal(r.calls.apply,0);assert.equal(r.calls.previews,1);assert.equal(r.logs[0].mode,'READ_ONLY');assert.deepEqual(r.calls.reads[0],{model:'workspace',where:{id:WS}});assert.ok(r.calls.reads.every(x=>!('slug' in x.where)),'Workspace slug must never be used for lookup')});
test('recovery CLI successful no-send connection test exits successfully',async()=>{const r=await run({check:true});assert.equal(r.exit,0);assert.equal(r.calls.tests,1);assert.equal(r.logs[0].passed,true)});
test('recovery CLI failed no-send connection test cannot report process success',async()=>{const r=await run({status:'RESEND_CONNECTION_FAILED',check:true});assert.equal(r.exit,1);assert.equal(r.calls.tests,1);assert.equal(r.calls.apply,0);assert.equal(r.logs[0].passed,false)});

test('wrong, partial or differently-cased workspace ID is refused before any database read',async()=>{
 for(const id of [OTHER,WS.toUpperCase(),WS.slice(0,-1),' '+WS,'ws-3f9a1c7e5b2d4a6c8e','roots']){const r=await run({argv:['--workspace-id',id,'--domain',DOMAIN]});refused(r,'REVIEWED_RECOVERY_SCOPE_REQUIRED');assert.equal(r.calls.reads.length,0)}
});
test('legacy --workspace slug/name argument and missing workspace ID are refused',async()=>{
 refused(await run({argv:['--workspace','roots','--domain',DOMAIN]}),'INVALID_ARGUMENT');
 refused(await run({argv:['--domain',DOMAIN]}),'REVIEWED_RECOVERY_SCOPE_REQUIRED');
 refused(await run({argv:['--workspace-id',WS,'--workspace-id',WS,'--domain',DOMAIN]}),'DUPLICATE_ARGUMENT');
});
test('wrong domain argument is refused',async()=>{for(const d of ['rootsmultimedia.com','MARKETING.rootsmultimedia.com','marketing.rootsmultimedia.com.evil.test'])refused(await run({argv:['--workspace-id',WS,'--domain',d]}),'REVIEWED_RECOVERY_SCOPE_REQUIRED')});
test('reviewed workspace UUID absent from the database is refused',async()=>{refused(await run({state:{...healthy(),workspace:null}}),'WORKSPACE_NOT_FOUND')});
test('wrong workspace name is refused',async()=>{for(const name of ['Roots','roots ','roots-2','']){const s=healthy();s.workspace.name=name;refused(await run({state:s}),'REVIEWED_WORKSPACE_NAME_REQUIRED')}});
test('wrong or missing provider identity is refused',async()=>{for(const p of ['00000000-0000-4000-8000-000000000000',null,PROVIDER.toUpperCase()]){const s=healthy();s.binding.providerDomainId=p;refused(await run({state:s}),'REVIEWED_PROVIDER_IDENTITY_REQUIRED')}});
test('cross-tenant domain or binding is refused',async()=>{
 const cases=[s=>{s.sendingDomain.workspaceId=OTHER},s=>{s.binding.workspaceId=OTHER},s=>{s.binding.sendingDomainId=OTHER},s=>{s.sendingDomain=null},s=>{s.binding=null},s=>{s.sendingDomain.workspaceId=OTHER;s.binding.workspaceId=OTHER}];
 for(const mutate of cases){const s=healthy();mutate(s);refused(await run({state:s}),'REVIEWED_DOMAIN_OWNERSHIP_REQUIRED')}
});
test('existing production target and sending-suspension guards are unchanged',async()=>{
 for(const env of [{CAMPAIGN_SENDING_SUSPENDED:'false'},{CAMPAIGN_SENDING_SUSPENDED:undefined},{RAILWAY_GIT_COMMIT_SHA:undefined},{DATABASE_URL:'postgresql://u:p@db.example.com/railway'},{DATABASE_URL:'postgresql://u:p@x.railway.internal/other'}]){const r=await run({env});refused(r,'ACTIVE_BACKEND_TARGET_OR_HOLD_UNCONFIRMED');assert.equal(r.calls.reads.length,0)}
});
test('no customer identifier is compiled into the scope module',()=>{assert.equal(scope.REVIEWED_RECOVERY_SCOPE,undefined);const compiled=fs.readFileSync(path.join(__dirname,'../dist/sending/managed-webhook-recovery-scope.js'),'utf8');for(const v of [WS,DOMAIN,PROVIDER,'rootsmultimedia'])assert.ok(!compiled.includes(v),'Compiled scope must not contain '+v)});
test('missing --scope-file is refused before any database read',async()=>{const r=await run({scopeArgs:[]});refused(r,'RECOVERY_SCOPE_FILE_REQUIRED');assert.equal(r.calls.reads.length,0)});
test('unreadable or non-JSON scope file is refused',async()=>{for(const scopeFile of [null,'not json','']){const r=await run({scopeFile});refused(r,'RECOVERY_SCOPE_FILE_INVALID');assert.equal(r.calls.reads.length,0)}});
test('malformed scope file contents are refused',async()=>{
 const bad=[[],null,'x',approved({workspaceId:WS.toUpperCase()}),approved({workspaceId:'roots'}),approved({providerDomainId:'p'}),approved({domain:'Marketing.RootsMultimedia.com'}),approved({domain:''}),approved({workspaceName:''}),approved({approvedBy:''}),approved({ticket:'a b'}),{...approved(),extra:true},(({ticket,...rest})=>rest)(approved())];
 for(const b of bad){const r=await run({scopeFile:JSON.stringify(b)});refused(r,'RECOVERY_SCOPE_FILE_INVALID');assert.equal(r.calls.reads.length,0)}
});
test('expired, future or undated approvals are refused',async()=>{for(const approvedAt of [new Date(Date.now()-8*86400000).toISOString(),new Date(Date.now()+3600000).toISOString(),'yesterday']){const r=await run({scopeFile:JSON.stringify(approved({approvedAt}))});refused(r,'RECOVERY_SCOPE_APPROVAL_EXPIRED');assert.equal(r.calls.reads.length,0)}});
test('arguments must match the approval file exactly',async()=>{const r=await run({scopeFile:JSON.stringify(approved({workspaceId:OTHER}))});refused(r,'REVIEWED_RECOVERY_SCOPE_REQUIRED');assert.equal(r.calls.reads.length,0)});
test('database identity is checked against the approval file, not a compiled value',async()=>{const s=healthy();s.workspace={...s.workspace,id:OTHER};s.sendingDomain.workspaceId=OTHER;s.binding.workspaceId=OTHER;const r=await run({argv:['--workspace-id',OTHER,'--domain',DOMAIN],state:s,scopeFile:JSON.stringify(approved({workspaceId:OTHER}))});assert.equal(r.exit,1,'Preview mock only accepts WS, so a different approved scope reaches preview with that ID');assert.equal(r.calls.previews,1);assert.deepEqual(r.calls.reads[0],{model:'workspace',where:{id:OTHER}})});
test('parseRecoveryScope returns a frozen copy',()=>{const v=scope.parseRecoveryScope(approved());assert.ok(Object.isFrozen(v));assert.equal(v.workspaceId,WS)});
