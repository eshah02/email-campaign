// Phase 7C (K-S4) operator script: copy the shared managed-Resend webhook secret from the
// binding rows into its dedicated PlatformWebhookSecret record.
//
// Default: READ-ONLY preflight. It reports whether every binding agrees on one webhook id and
// secret (never printing either) and the digest of the plan.
// --apply --approved-plan <digest>: writes the record, only if the plan digest still matches.
// Running this against any shared or production database needs separate explicit approval.
// Prints no secrets, connection strings or tenant data.
const path=require('node:path'),{createHash}=require('node:crypto');
const dist=path.join(__dirname,'..','dist');
const {PrismaClient}=require('@prisma/client');
const {sharedWebhook,recordSharedWebhook,WebhookSecretError}=require(path.join(dist,'sending/managed-webhook-secret'));
(async()=>{
 const args=process.argv.slice(2),apply=args.includes('--apply'),approved=args[args.indexOf('--approved-plan')+1];
 if(args.some((x,i)=>!['--apply','--approved-plan'].includes(x)&&args[i-1]!=='--approved-plan'))throw {code:'INVALID_ARGUMENT'};
 if(process.env.CAMPAIGN_SENDING_SUSPENDED!=='true')throw {code:'SENDING_HOLD_REQUIRED'};
 const db=new PrismaClient({log:[]});
 try{
  const existing=await db.platformWebhookSecret.findUnique({where:{id:'resend-managed'},select:{webhookId:true,updatedAt:true}});
  // Ignore any configured environment secret here: this script migrates the database source only.
  let found;try{found=await sharedWebhook(db,{})}catch(e){throw {code:e instanceof WebhookSecretError?'SHARED_WEBHOOK_'+e.code:'READ_FAILED'}}
  const bindings=await db.managedSendingDomain.count({where:{providerWebhookId:{not:null}}});
  const plan=createHash('sha256').update(JSON.stringify({webhookId:found.webhookId,source:found.source,bindings,secretDigest:createHash('sha256').update(found.secrets[0]).digest('hex')})).digest('hex');
  if(!apply){console.log(JSON.stringify({passed:true,mode:'READ_ONLY',source:found.source,bindings,recordExists:!!existing,plan}));return;}
  if(found.source!=='consensus')return console.log(JSON.stringify({passed:true,mode:'APPLY',changed:false,reason:'RECORD_ALREADY_AUTHORITATIVE'}));
  if(approved!==plan)throw {code:'REVIEWED_PLAN_APPROVAL_REQUIRED'};
  await recordSharedWebhook(db,found.webhookId,found.secrets[0]);
  console.log(JSON.stringify({passed:true,mode:'APPLY',changed:true,plan}));
 }finally{await db.$disconnect()}
})().catch(e=>{console.log(JSON.stringify({passed:false,errorCode:/^[A-Z0-9_]+$/.test(e?.code||'')?e.code:'BACKFILL_SAFETY_CHECK_FAILED'}));process.exitCode=1});
