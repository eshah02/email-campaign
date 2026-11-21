const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../scripts/recover-managed-webhook.cjs'),'utf8');
async function run(status,check){
 const logs=[],calls={tests:0,apply:0,previews:0},endpoint='https://email-campaign-os.vercel.app/api/webhooks/email-provider/resend-managed';
 const tx={$executeRawUnsafe:async sql=>assert.match(sql,/^(?:SET TRANSACTION READ ONLY|SET LOCAL statement_timeout=)/),$queryRawUnsafe:async()=>[{matches:true,read_only:true}],workspace:{findUnique:async()=>({id:'synthetic-workspace'})},managedSendingDomain:{findUnique:async()=>({workspaceId:'synthetic-workspace',providerDomainId:'1138d725-66ed-4d8e-94b4-ae38a625e4b7'})}};
 class PrismaClient{$transaction(fn){return fn(tx)}async $disconnect(){}}
 class ManagedWebhookRecovery{async preview(){calls.previews++;return {x:{r:{id:'synthetic-relay'}},report:{alreadyApplied:true,changed:false,ready:true}}}async recover(){calls.apply++;throw Error('Unexpected apply')}}
 class SendingSetupService{async testRelay(){calls.tests++;return {status}}}
 const process={argv:['node','script', '--workspace','roots','--domain','marketing.rootsmultimedia.com',...(check?['--test-connection']:[])],env:{DATABASE_URL:'postgresql://synthetic:unused@synthetic.railway.internal/railway',RAILWAY_GIT_COMMIT_SHA:'synthetic-reviewed-release',CAMPAIGN_SENDING_SUSPENDED:'true'}};
 const modules={'reflect-metadata':{},'@prisma/client':{PrismaClient},'../dist/sending/managed-provider':{ManagedProvider:class{}},'../dist/sending/managed-webhook-recovery':{ManagedWebhookRecovery,managedWebhookEndpoint:()=>endpoint},'../dist/sending/domain-dns':{inspectDomain:()=>{throw Error('Unexpected DNS')}},'../dist/sending/sending-setup.service':{SendingSetupService}};
 await vm.runInNewContext(source,{process,URL,require:name=>{assert.ok(Object.hasOwn(modules,name),'Unexpected module');return modules[name]},console:{log:s=>logs.push(JSON.parse(s))},setTimeout:()=>{throw Error('Unexpected provider request')}});
 return {exit:process.exitCode||0,logs,calls};
}
test('recovery CLI default is read-only and never tests or applies',async()=>{const r=await run('CONNECTED',false);assert.equal(r.exit,0);assert.equal(r.calls.tests,0);assert.equal(r.calls.apply,0);assert.equal(r.logs[0].mode,'READ_ONLY')});
test('recovery CLI successful no-send connection test exits successfully',async()=>{const r=await run('CONNECTED',true);assert.equal(r.exit,0);assert.equal(r.calls.tests,1);assert.equal(r.logs[0].passed,true)});
test('recovery CLI failed no-send connection test cannot report process success',async()=>{const r=await run('RESEND_CONNECTION_FAILED',true);assert.equal(r.exit,1);assert.equal(r.calls.tests,1);assert.equal(r.calls.apply,0);assert.equal(r.logs[0].passed,false)});
