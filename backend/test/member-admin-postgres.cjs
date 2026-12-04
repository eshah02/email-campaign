require('./local-qa-only.cjs');
require('reflect-metadata');
// Company member administration (Phase 3B) against a disposable PostgreSQL schema only: mock DNS,
// mock SMTP adapter, captured confirmations and development invitation tokens. Nothing leaves the process.
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process'),{randomUUID,createHash,randomBytes}=require('node:crypto'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('member administration, removal effects and admin-only sender data in an isolated database',{timeout:300000},async t=>{
  const u=new URL(process.env.DATABASE_URL);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(u.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
  const schema='member_admin_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();u.searchParams.set('schema',schema);process.env.DATABASE_URL=u.href;
  const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migrated.status,0,'Isolated member-admin migration failed');
  process.env.SENDER_GRANTS_ENFORCED='false'; // Phase 7C: shadow is now an explicit non-production opt-out; enforced sections set 'true'.
  Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'false',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000'});
  const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{starterDocument}=require('../dist/campaigns/email-document');
  const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
  const cookies={},ids={};let confirmation,submissions=0,ws,wsOut,prefix,sp,relay,domain,shared;
  setup.adapter={test:async()=>({status:'CONNECTED',duration:0}),deliver:async(_r,message,gate)=>{await gate();submissions++;if(/^Confirm your .* sender identity$/.test(message.subject))confirmation=new URL(message.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');return{state:'ACCEPTED_BY_RELAY',code:250};}};
  setup.inspect=async()=>({owned:true,spfStatus:'PUBLISHED_NOT_EVALUATED',dkimStatus:'KEY_PUBLISHED',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
  async function req(actor,route,method='GET',body,extra={}){const r=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...extra},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookies[actor]=r.headers.get('set-cookie').split(';')[0];return{status:r.status,data:(r.headers.get('content-type')||'').includes('json')?await r.json():await r.text()};}
  async function good(...args){const r=await req(...args);assert.ok(r.status<300,JSON.stringify(r.data));return r.data;}
  async function status(expected,...args){const r=await req(...args);assert.equal(r.status,expected,JSON.stringify(r.data));return r.data;}
  const resetLimits=()=>Promise.all([db.authRateBucket.deleteMany({}),db.sendRateBucket.deleteMany({})]);
  const mid=async actor=>(await db.membership.findUnique({where:{workspaceId_userId:{workspaceId:ws,userId:ids[actor]}}})).id;
  const membership=actor=>db.membership.findUnique({where:{workspaceId_userId:{workspaceId:ws,userId:ids[actor]}}});
  const json={Accept:'application/json'};
  async function confirmedIdentity(email){let identity=await good('owner',sp+'/identities','POST',{email,sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Isolated QA Street'});confirmation=undefined;await good('owner',sp+`/identities/${identity.id}/verify`,'POST');await good('','/public/sender-confirmation','POST',{token:confirmation});return identity;}
  async function requestToken(senderId){await db.sendRateBucket.deleteMany({where:{key:'sender-confirm:'+senderId}});confirmation=undefined;await good('owner',sp+`/identities/${senderId}/verify`,'POST');assert.ok(confirmation);return confirmation;}
  async function personalFor(email,actor){const s=await confirmedIdentity(email);await status(201,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids[actor]});const token=await requestToken(s.id);const r=await req(actor,'/sending/personal-mailbox-confirmation','POST',{token},json);assert.ok(r.status<300,JSON.stringify(r.data));return s;}
  async function approvedCampaign(name,sender){const company='Member '+name+' '+randomUUID().slice(0,8),email=randomUUID()+'@example.test';await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated member opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated member opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Member QA',senderName:'EmailGenZ QA',senderAddressId:sender.id,segmentId:segment.id,document:starterDocument()});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});return c;}
  const dispatch=(actor,c)=>req(actor,prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
  async function drain(job){for(let i=0;i<400;i++){await sending.tick();await Promise.all([...sending.active.values()]);await sending.finalize();const current=await db.campaignSendJob.findUnique({where:{id:job.id}});if(['COMPLETED','PAUSED'].includes(current.state))return current;await new Promise(r=>setTimeout(r,50));}throw Error('Mock queue did not settle');}
  const audits=async action=>db.auditEvent.findMany({where:{workspaceId:ws,action},orderBy:{createdAt:'asc'}});
  const SHARED_NOTE='Shared company inbox approved in writing by the CEO.';
  try{
    await register(app,good,'owner',{email:'owner@example.test',password:'IsolatedMembers!123',name:'QA owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated members'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';ids.owner=(await db.user.findUnique({where:{email:'owner@example.test'}})).id;
    domain=await good('owner',sp+'/domains','POST',{domain:'news.example.test',dkimSelector:'qa'});await good('owner',sp+`/domains/${domain.id}/verify`,'POST');
    relay=await good('owner',sp+'/relays','POST',{label:'Mock SMTP only',mode:'SMTP',host:'smtp.example.test',port:587,tlsMode:'STARTTLS',username:'synthetic',password:'synthetic-only',allowedDomains:[domain.domain],providerReference:'Isolated mock provider authorization',dkimAttested:true,webhookSecret:'isolated-member-bridge-'.repeat(3),perMinute:120,perDay:10000});await good('owner',sp+`/relays/${relay.id}/test`,'POST');
    await good('owner',sp+'/settings','PATCH',{smtpEnabled:true,authorized:true,perMinute:120,perDay:10000});process.env.ENABLE_CAMPAIGN_SENDING='true';
    for(const [actor,role] of [['owner2','OWNER'],['admin','ADMIN'],['manager','CAMPAIGN_MANAGER'],['editor','EDITOR'],['analyst','ANALYST'],['leaver','CAMPAIGN_MANAGER'],['outsider',null],['newhire',null]]){await register(app,good,actor,{email:actor+'@example.test',password:'IsolatedMembers!123',name:'QA '+actor});ids[actor]=(await db.user.findUnique({where:{email:actor+'@example.test'}})).id;if(role)await db.membership.create({data:{workspaceId:ws,userId:ids[actor],role}});}
    wsOut=(await good('outsider','/workspaces','POST',{name:'Other tenant'})).workspace.id;
    shared=await confirmedIdentity('sales@news.example.test');await status(201,'owner',sp+`/identities/${shared.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});await good('','/public/sender-confirmation','POST',{token:await requestToken(shared.id)});
    for(const actor of ['manager','leaver'])await good('owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids[actor],kind:'SHARED',confirmShared:true});
    await resetLimits();submissions=0;

    await t.test('only active Owners and Admins administer members; no cross-workspace access',async()=>{
      const editor=await mid('editor');
      for(const actor of ['manager','editor','analyst']){await status(403,actor,prefix+'/member-admin');await status(403,actor,prefix+`/members/${editor}/role`,'POST',{role:'ANALYST'});await status(403,actor,prefix+`/members/${editor}/suspend`,'POST');await status(403,actor,prefix+`/members/${editor}/remove`,'POST',{confirm:true});}
      await status(403,'manager',prefix+`/members/${await mid('manager')}/role`,'POST',{role:'ADMIN'});assert.equal((await membership('manager')).role,'CAMPAIGN_MANAGER','an ordinary member cannot promote themselves');
      await status(403,'outsider',prefix+'/member-admin');
      for(const action of ['role','suspend','reactivate','remove'])await status(404,'outsider',`/workspaces/${wsOut}/members/${editor}/${action}`,'POST',{role:'ANALYST',confirm:true});
      assert.equal((await membership('editor')).role,'EDITOR');assert.equal((await membership('editor')).status,'ACTIVE');
      const o=await good('owner',prefix+'/member-admin');assert.deepEqual(o.assignableRoles,['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR','ANALYST']);assert.equal(o.members.find(m=>m.userId===ids.owner).self,true);assert.equal(o.members.find(m=>m.userId===ids.owner).manageable,false);assert.equal(o.members.find(m=>m.userId===ids.manager).activeSenderGrants,1);
      const a=await good('admin',prefix+'/member-admin');assert.deepEqual(a.assignableRoles,['CAMPAIGN_MANAGER','EDITOR','ANALYST']);for(const actor of ['owner','owner2','admin'])assert.equal(a.members.find(m=>m.userId===ids[actor]).manageable,false,actor);assert.equal(a.members.find(m=>m.userId===ids.editor).manageable,true);
      assert.equal((await good('outsider',`/workspaces/${wsOut}/member-admin`)).members.length,1,'another tenant sees only its own members');
    });

    await t.test('role changes respect the actor level; nobody escalates themselves; leaving a sending role ends sender access',async()=>{
      await resetLimits();const editor=await mid('editor'),admin=await mid('admin'),owner2=await mid('owner2');
      assert.equal((await status(201,'admin',prefix+`/members/${editor}/role`,'POST',{role:'ANALYST'})).role,'ANALYST');
      for(const role of ['ADMIN','OWNER'])await status(403,'admin',prefix+`/members/${editor}/role`,'POST',{role});
      await status(403,'admin',prefix+`/members/${owner2}/role`,'POST',{role:'EDITOR'});await status(403,'admin',prefix+`/members/${admin}/role`,'POST',{role:'OWNER'});
      await status(403,'owner',prefix+`/members/${await mid('owner')}/role`,'POST',{role:'ADMIN'});
      await status(400,'owner',prefix+`/members/${editor}/role`,'POST',{role:'ROOT'});await status(409,'owner',prefix+`/members/${editor}/role`,'POST',{role:'ANALYST'});
      await status(201,'owner',prefix+`/members/${editor}/role`,'POST',{role:'ADMIN'});await status(201,'owner',prefix+`/members/${editor}/role`,'POST',{role:'EDITOR'});
      const manager=await mid('manager');const demoted=await status(201,'owner',prefix+`/members/${manager}/role`,'POST',{role:'EDITOR'});assert.equal(demoted.revokedSenderGrants,1);
      assert.equal((await db.senderGrant.findFirst({where:{senderAddressId:shared.id,userId:ids.manager}})).revokeReason,'MEMBER_ROLE_CHANGED');
      await status(201,'owner',prefix+`/members/${manager}/role`,'POST',{role:'CAMPAIGN_MANAGER'});assert.equal(await db.senderGrant.count({where:{userId:ids.manager,revokedAt:null}}),0,'promotion never restores sender access');
      await good('owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      const events=await audits('workspace.member.role_changed');assert.equal(events.length,5);assert.ok(events.some(e=>e.actorUserId===ids.admin&&e.metadata.from==='EDITOR'&&e.metadata.to==='ANALYST'));assert.doesNotMatch(JSON.stringify(events.map(e=>e.metadata)),/@/);
    });

    await t.test('at least one active Owner always remains, including under concurrent changes',async()=>{
      await resetLimits();const owner=await mid('owner'),owner2=await mid('owner2');
      const ownerCount=()=>db.membership.count({where:{workspaceId:ws,role:'OWNER',status:'ACTIVE'}});
      const demote=await Promise.all([req('owner',prefix+`/members/${owner2}/role`,'POST',{role:'ADMIN'}),req('owner2',prefix+`/members/${owner}/role`,'POST',{role:'ADMIN'})]);
      assert.deepEqual(demote.map(r=>r.status).sort(),[201,403],JSON.stringify(demote.map(r=>r.data)));assert.equal(await ownerCount(),1);
      const [winner,loser]=demote[0].status===201?['owner','owner2']:['owner2','owner'];await status(201,winner,prefix+`/members/${await mid(loser)}/role`,'POST',{role:'OWNER'});
      const suspend=await Promise.all([req('owner',prefix+`/members/${owner2}/suspend`,'POST'),req('owner2',prefix+`/members/${owner}/suspend`,'POST')]);
      assert.deepEqual(suspend.map(r=>r.status).sort(),[201,403]);assert.equal(await ownerCount(),1);
      const [w2,l2]=suspend[0].status===201?['owner','owner2']:['owner2','owner'];await status(201,w2,prefix+`/members/${await mid(l2)}/reactivate`,'POST');assert.equal(await ownerCount(),2);
      await status(403,'owner',prefix+`/members/${owner}/remove`,'POST',{confirm:true});await status(403,'owner',prefix+`/members/${owner}/suspend`,'POST');
    });

    await t.test('suspension pauses the member’s jobs at the next gate even in shadow mode; grants are kept; reactivation does not auto-resume',async()=>{
      await resetLimits();const c=await approvedCampaign('Suspended dispatcher',shared),r=await dispatch('manager',c);assert.ok(r.status<300,JSON.stringify(r.data));
      const manager=await mid('manager');await status(201,'admin',prefix+`/members/${manager}/suspend`,'POST');await status(409,'admin',prefix+`/members/${manager}/suspend`,'POST');
      await status(403,'manager',prefix);assert.equal(await db.senderGrant.count({where:{userId:ids.manager,revokedAt:null}}),1,'grants are kept but unusable while suspended');
      const sent=submissions,paused=await drain(r.data);assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'DISPATCH_AUTHORIZATION_REVOKED');assert.equal(submissions,sent,'nothing submitted for a suspended dispatcher');
      const resume=await req('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(resume.status,400);assert.ok(resume.data.errors.some(e=>e.code==='DISPATCH_AUTHORIZATION_REVOKED'),JSON.stringify(resume.data));
      await status(201,'admin',prefix+`/members/${manager}/reactivate`,'POST');await status(409,'admin',prefix+`/members/${manager}/reactivate`,'POST');await good('manager',prefix);
      assert.equal((await db.campaignSendJob.findUnique({where:{id:r.data.id}})).state,'PAUSED','reactivation does not resume paused work');
      await good('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal((await drain(r.data)).state,'COMPLETED');assert.equal(submissions,sent+1);
      assert.deepEqual((await audits('workspace.member.suspended')).concat(await audits('workspace.member.reactivated')).filter(e=>e.metadata.userId===ids.manager).map(e=>e.action).sort(),['workspace.member.reactivated','workspace.member.suspended']);
    });

    await t.test('removal ends access and grants, keeps personal mailboxes assigned, cancels confirmations, disconnects Gmail, expires invitations and pauses jobs',async()=>{
      await resetLimits();
      const p1=await personalFor('leaver.sales@news.example.test','leaver');await good('owner',sp+`/identities/${p1.id}/grants`,'POST',{userId:ids.leaver,kind:'PERSONAL'});
      const p2=await confirmedIdentity('leaver.two@news.example.test');await status(201,'owner',sp+`/identities/${p2.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.leaver});const pendingToken=await requestToken(p2.id);
      const gRelay=await db.smtpRelayConnection.create({data:{workspaceId:ws,label:'Leaver Gmail',host:'gmail.googleapis.com',port:443,tlsMode:'HTTPS',mode:'GMAIL',status:'CONNECTED',enabled:true}});
      const gConn=await db.googleEmailConnection.create({data:{workspaceId:ws,connectedByUserId:ids.leaver,relayId:gRelay.id,googleSubject:'leaver-subject',accountKey:'leaver-account',email:'leaver.gmail@example.test',displayName:'Leaver Gmail',status:'CONNECTED'}});
      await db.senderAddress.create({data:{workspaceId:ws,email:'leaver.gmail@example.test',relayId:gRelay.id,verificationStatus:'GOOGLE_AUTHORIZED',verifiedAt:new Date(),displayName:'Leaver Gmail',postalAddress:'123 Isolated QA Street'}});
      const staleInvite=randomBytes(32).toString('hex');await db.invitation.create({data:{workspaceId:ws,email:'leaver@example.test',role:'ANALYST',tokenHash:createHash('sha256').update(staleInvite).digest('hex'),expiresAt:new Date(Date.now()+86400000)}});
      const c=await approvedCampaign('Leaver queued',shared),r=await dispatch('leaver',c);assert.ok(r.status<300,JSON.stringify(r.data));
      const leaver=await mid('leaver');
      await status(400,'owner',prefix+`/members/${leaver}/remove`,'POST',{});await status(403,'admin',prefix+`/members/${await mid('owner')}/remove`,'POST',{confirm:true});
      const result=await status(201,'admin',prefix+`/members/${leaver}/remove`,'POST',{confirm:true});
      assert.deepEqual({grants:result.endedSenderGrants,confirmations:result.cancelledConfirmations,personal:result.personalSendersAwaitingReassignment,invitations:result.expiredInvitations,google:result.googleDisconnected,failures:result.googleDisconnectFailures},{grants:2,confirmations:1,personal:2,invitations:1,google:1,failures:0});
      assert.equal(await membership('leaver'),null);await status(403,'leaver',prefix);assert.equal(await db.senderGrant.count({where:{workspaceId:ws,userId:ids.leaver}}),0);
      for(const s of [p1,p2]){const row=await db.senderAddress.findUnique({where:{id:s.id}});assert.equal(row.mailboxType,'PERSONAL');assert.equal(row.assignedUserId,ids.leaver,'never transferred to someone else');assert.equal(row.ownerConfirmedByUserId,null);}
      assert.equal((await db.senderAddress.findUnique({where:{id:p2.id}})).confirmationHash,null);assert.equal((await req('leaver','/sending/personal-mailbox-confirmation','POST',{token:pendingToken},json)).status,400);
      assert.equal((await db.googleEmailConnection.findUnique({where:{id:gConn.id}})).status,'DISCONNECTED');assert.equal((await db.smtpRelayConnection.findUnique({where:{id:gRelay.id}})).enabled,false);
      assert.equal((await req('leaver','/invitations/accept','POST',{token:staleInvite})).status,400,'a pending invitation cannot bring a removed member back');
      const sent=submissions,paused=await drain(r.data);assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'DISPATCH_AUTHORIZATION_REVOKED');assert.equal(submissions,sent);
      const removed=(await audits('workspace.member.removed')).at(-1);assert.equal(removed.actorUserId,ids.admin);assert.equal(removed.metadata.userId,ids.leaver);assert.equal(removed.metadata.googleConnections,1);assert.doesNotMatch(JSON.stringify(removed.metadata),/@/);
      // Re-invited later: a fresh membership with no grants, no owner confirmation and no automatic access.
      const invite=await good('owner',prefix+'/invitations','POST',{email:'leaver@example.test',role:'CAMPAIGN_MANAGER'});await good('leaver','/invitations/accept','POST',{token:invite.developmentInviteToken});
      assert.equal(await db.senderGrant.count({where:{userId:ids.leaver,revokedAt:null}}),0);await status(409,'owner',sp+`/identities/${p1.id}/grants`,'POST',{userId:ids.leaver,kind:'PERSONAL'});
      assert.equal((await req('leaver','/invitations/accept','POST',{token:invite.developmentInviteToken})).status,400,'an invitation is single use');
    });

    await t.test('invitations: listed for administrators, revoked in place, refused afterwards, role limits kept',async()=>{
      await resetLimits();
      const editorInvite=await good('owner',prefix+'/invitations','POST',{email:'newhire@example.test',role:'EDITOR'}),adminInvite=await good('owner',prefix+'/invitations','POST',{email:'admin2@example.test',role:'ADMIN'}),analystInvite=await good('admin',prefix+'/invitations','POST',{email:'analyst2@example.test',role:'ANALYST'});
      const list=(await good('admin',prefix+'/member-admin')).invitations;for(const i of [editorInvite,adminInvite,analystInvite])assert.ok(list.some(x=>x.id===i.id));assert.equal(list.find(x=>x.id===adminInvite.id).revocable,false);
      await status(403,'admin',prefix+`/invitations/${adminInvite.id}/revoke`,'POST');await status(403,'manager',prefix+`/invitations/${editorInvite.id}/revoke`,'POST');await status(404,'outsider',`/workspaces/${wsOut}/invitations/${editorInvite.id}/revoke`,'POST');
      await status(201,'admin',prefix+`/invitations/${editorInvite.id}/revoke`,'POST');await status(409,'admin',prefix+`/invitations/${editorInvite.id}/revoke`,'POST');
      assert.equal((await req('newhire','/invitations/accept','POST',{token:editorInvite.developmentInviteToken})).status,400,'a revoked invitation cannot be accepted');assert.equal(await membership('newhire'),null);
      assert.ok(!(await good('owner',prefix+'/member-admin')).invitations.some(x=>x.id===editorInvite.id));
      await status(201,'owner',prefix+`/invitations/${adminInvite.id}/revoke`,'POST');
      const actions=(await db.auditEvent.findMany({where:{workspaceId:ws,action:{startsWith:'workspace.invitation.'}}})).map(e=>e.action);for(const a of ['workspace.invitation.created','workspace.invitation.revoked','workspace.invitation.accepted'])assert.ok(actions.includes(a),a);
      // An existing (suspended) membership is never replaced by accepting another invitation.
      await status(201,'owner',prefix+`/members/${await mid('analyst')}/suspend`,'POST');const raw=randomBytes(32).toString('hex');await db.invitation.create({data:{workspaceId:ws,email:'analyst@example.test',role:'ADMIN',tokenHash:createHash('sha256').update(raw).digest('hex'),expiresAt:new Date(Date.now()+86400000)}});
      assert.equal((await req('analyst','/invitations/accept','POST',{token:raw})).status,409);const m=await membership('analyst');assert.deepEqual({role:m.role,status:m.status},{role:'ANALYST',status:'SUSPENDED'});
      await status(201,'owner',prefix+`/members/${m.id}/reactivate`,'POST');
    });

    await t.test('company authorization notes and sender administration data are admin-only',async()=>{
      await resetLimits();
      const asOwner=(await good('owner',sp+'/identities')).items.find(s=>s.id===shared.id);assert.equal(asOwner.classificationNote,SHARED_NOTE);
      for(const actor of ['manager','editor','analyst']){const item=(await good(actor,sp+'/identities')).items.find(s=>s.id===shared.id);assert.ok(item,actor);assert.ok(!('classificationNote' in item),actor);assert.doesNotMatch(JSON.stringify((await good(actor,sp+'/identities')).items),/approved in writing/);}
      const senders=await good('manager',prefix+'/campaigns/senders');assert.doesNotMatch(JSON.stringify(senders),/approved in writing|confirmationUserId|confirmationHash/);
      for(const route of [sp+'/sender-grants',sp+'/sender-grants/diagnostics',prefix+'/member-admin'])await status(403,'manager',route);
      const diag=await good('admin',sp+'/sender-grants/diagnostics');assert.equal(diag.enforced,false);assert.doesNotMatch(JSON.stringify(diag),/@/);
    });

    await t.test('signed-in personal confirmation: signed out, wrong user, wrong workspace, suspended, expired, used and valid',async()=>{
      await resetLimits();const s=await confirmedIdentity('manager.sales@news.example.test');await status(201,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.manager});
      let token=await requestToken(s.id);
      const out=await req('','/public/personal-mailbox-confirmation?token='+token);assert.match(out.data,/You are not signed in/);assert.match(out.data,/Sign in to EmailGenZ/);assert.match(out.data,/ disabled>Confirm my mailbox/);
      const inn=await req('editor','/public/personal-mailbox-confirmation?token='+token);assert.match(inn.data,/You are signed in as <strong>editor@example\.test<\/strong>/);assert.match(inn.data,/an administrator cannot confirm it for you/);
      const form=await req('','/sending/personal-mailbox-confirmation','POST','token='+token,{'Content-Type':'application/x-www-form-urlencoded',Accept:'text/html'});assert.equal(form.status,401);assert.match(form.data,/Sign in to EmailGenZ with the account this mailbox is assigned to/);
      for(const actor of ['editor','owner']){const r=await req(actor,'/sending/personal-mailbox-confirmation','POST',{token},json);assert.equal(r.status,403);assert.match(r.data.message,/different member/);}
      assert.equal((await req('outsider','/sending/personal-mailbox-confirmation','POST',{token},json)).status,403,'wrong workspace');
      const manager=await mid('manager');await status(201,'owner',prefix+`/members/${manager}/suspend`,'POST');
      try{const r=await req('manager','/sending/personal-mailbox-confirmation','POST',{token},json);assert.equal(r.status,403);assert.match(r.data.message,/active member/);}finally{await status(201,'owner',prefix+`/members/${manager}/reactivate`,'POST');}
      await db.senderAddress.update({where:{id:s.id},data:{confirmationExpiresAt:new Date(Date.now()-1000)}});const expired=await req('manager','/sending/personal-mailbox-confirmation','POST',{token},json);assert.equal(expired.status,400);assert.match(expired.data.message,/expired/);
      token=await requestToken(s.id);const ok=await req('manager','/sending/personal-mailbox-confirmation','POST','token='+token,{'Content-Type':'application/x-www-form-urlencoded',Accept:'text/html'});assert.ok(ok.status<300,ok.data);assert.match(ok.data,/Personal mailbox confirmed for your account/);assert.match(ok.data,/Return to EmailGenZ/);
      const used=await req('manager','/sending/personal-mailbox-confirmation','POST',{token},json);assert.equal(used.status,400);assert.match(used.data.message,/already used/);
      assert.equal((await db.senderAddress.findUnique({where:{id:s.id}})).ownerConfirmedByUserId,ids.manager);
    });
  }finally{process.env.SENDER_GRANTS_ENFORCED='false';await sending.onModuleDestroy();await app.close();}
});
