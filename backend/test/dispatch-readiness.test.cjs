const {test}=require('node:test'),assert=require('node:assert/strict');
const {SendingService}=require('../dist/sending/sending.service');
const {starterDocument,renderEmail}=require('../dist/campaigns/email-document');
function fixture(){
  const campaign={id:'campaign',version:8,status:'APPROVED',senderAddressId:'sender',senderName:'CampaignOS QA',replyTo:''};
  const snapshot={audienceFilter:{logic:'AND',conditions:[]},segmentId:'segment',senderVersion:1,document:starterDocument()};
  const revision={id:'revision-8',version:8,snapshot},approval={id:'approval',status:'APPROVED',revisionId:revision.id};
  const sender={id:'sender',version:1,email:'sender@example.test',postalAddress:'Isolated QA address',relay:{id:'relay',mode:'CAPTURE'}};
  const db={campaignRevision:{findUnique:async()=>revision},campaignApproval:{findFirst:async()=>approval},senderAddress:{findFirst:async()=>sender},campaignSendJob:{findUnique:async()=>({id:'old-job',campaignId:campaign.id,revisionId:'revision-7',dispatchScope:'CAMPAIGN'}),count:async()=>0},$queryRaw:async()=>[]};db.$transaction=async fn=>fn(db);
  const service=new SendingService(db,{get:async()=>campaign},undefined,undefined,undefined,undefined);service.problems=async()=>({errors:[],setting:{maxRecipients:10000}});
  return {campaign,snapshot,revision,approval,sender,db,service};
}
test('dispatch idempotency rejects a key already used for another revision rather than returning a stale job',async()=>{
  const f=fixture();await assert.rejects(f.service.start('workspace','campaign','actor',{version:8,idempotencyKey:'previous-revision-key'}),e=>e.getStatus?.()===409&&/revision/i.test(e.message));
});
test('dispatch idempotency replays the exact current revision job without queueing again',async()=>{
  const f=fixture();f.db.campaignSendJob.findUnique=async()=>({id:'same-job',campaignId:'campaign',revisionId:f.revision.id,dispatchScope:'CAMPAIGN'});assert.equal((await f.service.start('workspace','campaign','actor',{version:8,idempotencyKey:'same-request-key'})).id,'same-job');
});
test('delivery readiness catches absent unsubscribe content before presenting a dispatch action',async()=>{
  const f=fixture();f.snapshot.document.blocks=f.snapshot.document.blocks.filter(b=>b.type!=='unsubscribe');assert.equal(renderEmail(f.snapshot.document).unsubscribe,false);const result=await f.service.previewReadiness('workspace',f.campaign,'actor');assert.ok(result.errors.includes('UNSUBSCRIBE_CONTENT_REQUIRED'));
});
test('readiness returns actionable invalid content and reply-to blockers rather than a false start-ready result',async()=>{
  const f=fixture();f.snapshot.document={invalid:true};f.campaign.replyTo='invalid-reply';const r=await f.service.previewReadiness('workspace',f.campaign,'actor');assert.ok(r.errors.includes('CAMPAIGN_CONTENT_INVALID'));assert.ok(r.errors.includes('REPLY_TO_INVALID'));
});
test('dispatch failure preserves stable codes and returns safe operator guidance without provider internals',()=>{
  const {dispatchBlocked,dispatchIssues}=require('../dist/sending/dispatch-readiness');assert.throws(()=>dispatchBlocked(['EXTERNAL_SENDING_DISABLED','MAILBOX_CONFIRMATION_REQUIRED']),e=>{const body=e.getResponse();assert.equal(e.getStatus(),400);assert.equal(body.code,'DISPATCH_BLOCKED');assert.match(body.message,/Transactional signup emails do not enable campaign sending/);assert.equal(body.errors.length,2);return true;});assert.equal(dispatchIssues(['APPROVAL_REQUIRED','APPROVAL_REQUIRED']).length,1);
});
test('delivery reports separate non-secret configuration booleans while a draft has no sender or job',async()=>{
  const names=['ENABLE_CAMPAIGN_SENDING','SMTP_CREDENTIAL_KEYS','SMTP_ACTIVE_KEY_ID','UNSUBSCRIBE_SIGNING_KEY','SENDING_PUBLIC_BASE_URL'],before=Object.fromEntries(names.map(k=>[k,process.env[k]]));
  try{
    Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'false',SMTP_CREDENTIAL_KEYS:'{}',SMTP_ACTIVE_KEY_ID:'',UNSUBSCRIBE_SIGNING_KEY:'',SENDING_PUBLIC_BASE_URL:'http://localhost:3000'});
    const f=fixture();f.campaign.status='DRAFT';f.db.senderAddress.findFirst=async()=>null;f.db.campaignSendJob.findMany=async()=>[];f.db.campaignRecipient={findMany:async()=>[],count:async()=>0,groupBy:async()=>[]};f.db.deliveryEvent={findMany:async()=>[]};f.db.workspaceSendingSetting={findUnique:async()=>null};const r=await f.service.delivery('workspace','campaign',{},'OWNER','actor');assert.equal(r.job,null);assert.equal(r.actions.start,false);assert.equal(r.externalEnabled,false);assert.deepEqual(r.configuration,{campaignSendingEnabled:false,credentialEncryptionConfigured:false,unsubscribeSigningConfigured:false,publicOriginConfigured:false,workspaceSmtpEnabled:false});for(const code of ['APPROVAL_REQUIRED','SENDER_CONNECTION_REQUIRED','SENDER_IDENTIFICATION_REQUIRED'])assert.ok(r.blockers.includes(code));assert.equal(r.facts.accepted,0);assert.equal(r.facts.delivered,0);
  }finally{for(const k of names)if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];}
});
test('selecting SendGrid does not claim that an event bridge is already configured or that SMTP means delivery',async()=>{
  const f=fixture();f.sender.relay.mode='SMTP';f.sender.relay.webhookProvider='sendgrid';f.sender.relay.webhookPublicKey=null;f.db.campaignSendJob.findMany=async()=>[];f.db.campaignRecipient={findMany:async()=>[],count:async()=>0,groupBy:async()=>[]};f.db.deliveryEvent={findMany:async()=>[]};f.db.workspaceSendingSetting={findUnique:async()=>null};const r=await f.service.delivery('workspace','campaign',{},'OWNER','actor');assert.match(r.observability,/bridge selected/);assert.match(r.observability,/only verified signed events/);assert.doesNotMatch(r.observability,/events configured/);assert.equal(r.facts.delivered,0);
});
