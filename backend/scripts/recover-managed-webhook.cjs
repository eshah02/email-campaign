// Administrative only. Default mode is READ ONLY. Never loads an .env file.
require('reflect-metadata');
const {PrismaClient}=require('@prisma/client');
const {ManagedProvider}=require('../dist/sending/managed-provider');
const {ManagedWebhookRecovery,managedWebhookEndpoint}=require('../dist/sending/managed-webhook-recovery');
const {inspectDomain}=require('../dist/sending/domain-dns');
const {SendingSetupService}=require('../dist/sending/sending-setup.service');
const {loadRecoveryApproval,assertReviewedRecoveryArguments,verifyReviewedRecoveryScope}=require('../dist/sending/managed-webhook-recovery-scope');
const {platformAdminIds}=require('../dist/sending/sending-policy');
const db=new PrismaClient({log:[]});
(async()=>{
 const args=process.argv.slice(2),flags=new Set(['--apply','--allow-one-webhook-create','--test-connection']),values=new Set(['--domain','--workspace-id','--approved-plan','--no-prior-create-evidence','--approval-id']),options={};
 for(let i=0;i<args.length;i++){const a=args[i];if(options[a]!==undefined)throw {code:'DUPLICATE_ARGUMENT'};if(flags.has(a))options[a]=true;else if(values.has(a)&&args[i+1]&&!args[i+1].startsWith('--'))options[a]=args[++i];else throw {code:'INVALID_ARGUMENT'}}
 const url=new URL(process.env.DATABASE_URL||'');
 if(!url.hostname.endsWith('.railway.internal')||url.pathname!=='/railway'||process.env.RAILWAY_GIT_COMMIT_SHA===undefined||process.env.CAMPAIGN_SENDING_SUSPENDED!=='true')throw {code:'ACTIVE_BACKEND_TARGET_OR_HOLD_UNCONFIRMED'};
 // The reviewed scope comes from a database-backed approval that a platform administrator created
 // through the authenticated platform API (--approval-id); no customer identifier is compiled in.
 if(!options['--approval-id'])throw {code:'RECOVERY_APPROVAL_REQUIRED'};
 if(managedWebhookEndpoint()!=='https://email-campaign-os.vercel.app/api/webhooks/email-provider/resend-managed')throw {code:'REVIEWED_PUBLIC_ENDPOINT_REQUIRED'};
 const identity=await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5000ms'");
  const [r]=await tx.$queryRawUnsafe("SELECT current_database()='railway' AS matches,current_setting('transaction_read_only')='on' AS read_only");
  if(!r.matches||!r.read_only)throw {code:'DATABASE_IDENTITY_MISMATCH'};
  // The approval (action, current platform administrator, age), then the exact reviewed UUID and
  // domain (slugs and display names are never accepted), then workspace name, domain and binding
  // ownership and the provider identity, all in this same READ ONLY transaction.
  const scope=await loadRecoveryApproval(tx,options['--approval-id'],platformAdminIds(process.env));
  assertReviewedRecoveryArguments(scope,options['--workspace-id'],options['--domain']);
  return {...await verifyReviewedRecoveryScope(tx,scope),domain:scope.domain,approvalId:options['--approval-id']};
 },{timeout:10000});
 const domain=identity.domain;
 const provider=new ManagedProvider(()=>new Promise(resolve=>setTimeout(resolve,1150))),recovery=new ManagedWebhookRecovery(db,provider,inspectDomain);
 if(options['--test-connection']){
  if(options['--apply']||options['--allow-one-webhook-create'])throw {code:'SEPARATE_TEST_COMMAND_REQUIRED'};
  const p=await recovery.preview(identity.id,domain);if(!p.report.alreadyApplied)throw {code:'RECOVERY_NOT_COMPLETED'};
  // Instantiating the setup service does not start workers. testRelay performs
  // provider GETs and records the test; it never sends or confirms a mailbox.
  const result=await new SendingSetupService(db).testRelay(identity.id,p.x.r.id,undefined);
  if(result.status!=='CONNECTED')process.exitCode=1;
  console.log(JSON.stringify({passed:result.status==='CONNECTED',mode:'NO_SEND_CONNECTION_TEST',status:result.status,sendingSuspended:true}));return;
 }
 const result=options['--apply']?await recovery.recover(identity.id,domain,options['--approved-plan'],{allowCreate:!!options['--allow-one-webhook-create'],noPriorCreateEvidence:options['--no-prior-create-evidence']}):(await recovery.preview(identity.id,domain)).report;
 console.log(JSON.stringify({passed:true,mode:options['--apply']?'APPLY':'READ_ONLY',release:process.env.RAILWAY_GIT_COMMIT_SHA,approvalId:identity.approvalId,sendingSuspended:true,...result}));
})().catch(e=>{console.log(JSON.stringify({passed:false,errorCode:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'WEBHOOK_RECOVERY_SAFETY_CHECK_FAILED'}));process.exitCode=1}).finally(()=>db.$disconnect());
