const {test,beforeEach}=require('node:test'),assert=require('node:assert/strict'),{createHmac,randomUUID}=require('node:crypto');
Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
const {encryptCredentials,sendingDomainIssue}=require('../dist/sending/security');
const M=require('../dist/sending/managed-sending');
const {ResendCampaignAdapter}=require('../dist/sending/resend-campaign');
const {receiveResend}=require('../dist/sending/resend-events');
const {webhookTelemetry}=require('../dist/sending/webhook-log');
webhookTelemetry.write=()=>{};

const DOMAIN='send.example.com',PROVIDER=randomUUID(),W=randomUUID(),RELAY=randomUUID(),SENDER=randomUUID(),KEY='re_platform_sending_key_0123456789';
const pri=c=>'pri_'+c.repeat(26);
const ENV={MANAGED_SENDING_ENABLED:'true',PADDLE_PRICE_MANAGED:pri('m'),MANAGED_DAILY_SEND_LIMIT:'100',MANAGED_MONTHLY_SEND_LIMIT:'2000',MANAGED_SENDING_DOMAIN:DOMAIN,BILLING_ENFORCEMENT:'off',ENABLE_RESEND_CAMPAIGNS:'true'};
beforeEach(()=>{for(const k of Object.keys(process.env))if(/^(MANAGED_|PADDLE_|BILLING_|RAILWAY_)/.test(k))delete process.env[k];Object.assign(process.env,ENV);});
const platformRow=(over={})=>({domain:DOMAIN,providerDomainId:PROVIDER,status:'VERIFIED',encryptedKey:encryptCredentials('platform','platform-sending-domain:'+DOMAIN,{apiKey:KEY,apiKeyId:randomUUID()}),lastCheckedAt:new Date(),suspendedAt:null,...over});
const relay=(over={})=>({id:RELAY,workspaceId:W,mode:'RESEND',version:1,allowedDomains:[DOMAIN],providerReference:PROVIDER,webhookProvider:'resend',credentials:encryptCredentials(W,RELAY,{platformDomain:DOMAIN}),...over});

test('email prefix: lowercase letters, numbers and inner hyphens; normalized; reserved and EmailGenZ names refused',()=>{
  for(const [raw,prefix] of [['roots','roots'],['ABC','abc'],[' Offers ','offers'],['marketing-2','marketing-2'],['ab','ab'],['a'.repeat(32),'a'.repeat(32)]])assert.deepEqual(M.checkPrefix(raw),{prefix,problem:null},raw);
  for(const raw of ['a','a'.repeat(33),'-abc','abc-','a--b','ab c','ab@c','abc.def','ab_c','ab+c','ábc','',null,7,'roots@send.example.com'])assert.equal(M.checkPrefix(raw).problem,'INVALID',String(raw));
  for(const raw of ['admin','Support','security','postmaster','no-reply','noreply','mailer-daemon','abuse','emailgenz','my-emailgenz-shop','e-mailgenz'])assert.equal(M.checkPrefix(raw).problem,'RESERVED',raw);
  assert.equal(M.suggestedPrefix('Roots Multimedia'),'roots-multimedia');assert.equal(M.suggestedPrefix('Support'),'');assert.equal(M.suggestedPrefix('!!!'),'');
});

test('business display name: any legitimate brand; addresses, web addresses, bare roles and EmailGenZ refused',()=>{
  for(const name of ['Roots Multimedia','ABC Marketing','Digital Solutions','My Online Store',"Eshah's Digital Store",'Marketing & Creative Studio','Café Zürich','St. Louis Bakery','Acme Support','AB'])assert.equal(M.checkDisplayName(name),name.normalize('NFKC'),name);
  assert.equal(M.checkDisplayName('  Roots   Multimedia  '),'Roots Multimedia','whitespace is trimmed and collapsed');
  for(const name of ['','  ','A','x'.repeat(61),'!!!','ceo@bank.example','Evil" <ceo@bank.example>','paypal.com','Shop www.example.net','https://x.example','Email GenZ Support','EMAILGENZ','Support','Security Team','No-Reply','Mailer Daemon','Acme​Bank','Acme\nBcc','Back\\slash',null,5])
    assert.throws(()=>M.checkDisplayName(name),e=>e.getStatus()===400,JSON.stringify(name));
});

test('the shared domain sends only when switched on, verified with a key, recently checked and not suspended',()=>{
  assert.deepEqual(M.platformDomainProblems(platformRow()),[]);
  assert.deepEqual(M.platformDomainProblems(null),['MANAGED_DOMAIN_NOT_VERIFIED']);
  assert.deepEqual(M.platformDomainProblems(platformRow({domain:'other.example.com'})),['MANAGED_DOMAIN_NOT_VERIFIED'],'only the configured domain');
  assert.deepEqual(M.platformDomainProblems(platformRow({status:'PENDING'})),['MANAGED_DOMAIN_NOT_VERIFIED']);
  assert.deepEqual(M.platformDomainProblems(platformRow({encryptedKey:null})),['MANAGED_DOMAIN_NOT_VERIFIED'],'no sending key yet');
  assert.deepEqual(M.platformDomainProblems(platformRow({lastCheckedAt:new Date(Date.now()-25*3600000)})),['MANAGED_DOMAIN_RECHECK_REQUIRED']);
  assert.deepEqual(M.platformDomainProblems(platformRow({suspendedAt:new Date()})),['MANAGED_DOMAIN_SUSPENDED']);
  process.env.MANAGED_SENDING_ENABLED='false';assert.deepEqual(M.platformDomainProblems(platformRow()),['MANAGED_SENDING_DISABLED'],'the switch stops all Managed Sending');
});

test('customers can never add EmailGenZ\'s shared domain or anything under it as their own domain',()=>{
  assert.equal(sendingDomainIssue(DOMAIN).code,'DOMAIN_RESERVED');
  assert.equal(sendingDomainIssue('a.'+DOMAIN).code,'DOMAIN_RESERVED');
  assert.equal(sendingDomainIssue('example.com'),null,'the parent is not the shared domain');
  assert.equal(sendingDomainIssue('notsend.example.com'),null);
  delete process.env.MANAGED_SENDING_DOMAIN;assert.equal(sendingDomainIssue(DOMAIN),null,'nothing is reserved when unset');
});

test('the sending key is read from the shared domain at submission and never from the customer connection',async()=>{
  let row=platformRow();const db={platformSendingDomain:{findUnique:async q=>{assert.deepEqual(q.where,{domain:DOMAIN});return row}}};
  const adapter=new ResendCampaignAdapter(db),sent=[];
  adapter.fetcher=async(url,init)=>{sent.push({url,auth:init.headers.Authorization});return new Response(JSON.stringify({id:randomUUID()}),{status:200})};
  const ok=await adapter.submit(relay(),'{}','key-1',async()=>{});
  assert.equal(ok.state,'ACCEPTED_BY_PROVIDER');assert.equal(sent.length,1);assert.equal(sent[0].auth,'Bearer '+KEY);
  for(const [over,code] of [[{suspendedAt:new Date()},'MANAGED_DOMAIN_SUSPENDED'],[{status:'RECHECK_REQUIRED'},'MANAGED_DOMAIN_NOT_VERIFIED'],[{lastCheckedAt:null},'MANAGED_DOMAIN_RECHECK_REQUIRED']]){
    row=platformRow(over);let gated=false;
    const r=await adapter.submit(relay(),'{}','key-2',async()=>{gated=true});
    assert.equal(r.state,'FAILED');assert.equal(r.errorCode,code);assert.equal(r.policy,true);assert.equal(gated,false,'refused before the gate');
  }
  assert.equal(sent.length,1,'nothing more reached Resend');
});

test('connection test: reads stored state only (no Resend call per customer)',async()=>{
  let row=platformRow(),hook=true;
  const db={campaignApiSubmission:{count:async()=>0},platformSendingDomain:{findUnique:async()=>row},platformWebhookSecret:{findUnique:async()=>hook?{id:'resend-managed',webhookId:randomUUID(),encryptedSecrets:encryptCredentials('platform','platform-webhook:resend-managed',{secrets:JSON.stringify(['whsec_'+Buffer.alloc(32,9).toString('base64')])})}:null},managedSendingDomain:{findMany:async()=>[]}};
  const adapter=new ResendCampaignAdapter(db);adapter.fetcher=async()=>{throw Error('must not call Resend')};
  assert.equal((await adapter.test(relay())).status,'CONNECTED');
  assert.equal((await adapter.test(relay({providerReference:randomUUID()}))).status,'RESEND_DOMAIN_CONFIGURATION_REQUIRED','another provider domain');
  assert.equal((await adapter.test(relay({allowedDomains:['evil.example.com']}))).status,'RESEND_DOMAIN_CONFIGURATION_REQUIRED');
  row=platformRow({suspendedAt:new Date()});assert.equal((await adapter.test(relay())).status,'RESEND_DOMAIN_NOT_VERIFIED');
  row=platformRow();hook=false;assert.equal((await adapter.test(relay())).status,'RESEND_WEBHOOK_CONFIGURATION_REQUIRED');
});

test('events for a Managed Sending connection are accepted on the shared account route only',async()=>{
  const db={smtpRelayConnection:{findUnique:async()=>relay()},platformWebhookSecret:{findUnique:async()=>null},managedSendingDomain:{findMany:async()=>[]}};
  const raw=Buffer.from('{}');
  await assert.rejects(receiveResend(db,{},RELAY,raw,{'svix-id':'msg_1','svix-timestamp':String(Math.floor(Date.now()/1000)),'svix-signature':'v1,x'},'resend'),e=>e.getStatus()===503||e.getStatus()===403);
  const secret='whsec_'+Buffer.alloc(32,9).toString('base64');
  db.platformWebhookSecret.findUnique=async()=>({id:'resend-managed',webhookId:randomUUID(),encryptedSecrets:encryptCredentials('platform','platform-webhook:resend-managed',{secrets:JSON.stringify([secret])})});
  const id='msg_'+randomUUID(),ts=String(Math.floor(Date.now()/1000)),sig=createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+ts+'.').update(raw).digest('base64');
  await assert.rejects(receiveResend(db,{},RELAY,raw,{'svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+sig},'resend'),e=>e.getStatus()===403&&e.outcome==='RELAY_NOT_ELIGIBLE','the per-connection route is refused');
  // On the shared route the shared secret verifies the event (an empty event is then simply ignored, not a forgery).
  assert.deepEqual(await receiveResend(db,{},RELAY,raw,{'svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+sig},'resend-managed'),{processed:0,duplicates:0,ignored:1});
});

test('complaint guard: complaints from enough different Managed Sending workspaces suspend the shared domain once',async()=>{
  let complaints=2,updates=0;const audits=[];
  const tx={managedSenderIdentity:{findMany:async()=>[{relayId:RELAY},{relayId:randomUUID()}]},campaignRecipient:{findMany:async q=>{assert.equal(q.where.job.relayId.in.length,2);assert.deepEqual(q.distinct,['workspaceId']);return Array.from({length:complaints},(_,i)=>({workspaceId:'w'+i}))}},platformSendingDomain:{updateMany:async q=>{updates++;assert.deepEqual(q.where,{domain:DOMAIN,suspendedAt:null});assert.equal(q.data.suspensionReason,'COMPLAINT_THRESHOLD');return {count:updates===1?1:0}}},platformAuditEvent:{create:async q=>audits.push(q.data)}};
  assert.equal(await M.managedComplaintGuard(tx,relay()),false,'two workspaces: below the default limit of 3');
  complaints=3;assert.equal(await M.managedComplaintGuard(tx,relay()),true);assert.equal(audits.length,1);assert.equal(audits[0].metadata.automatic,true);
  assert.equal(await M.managedComplaintGuard(tx,relay()),false,'already suspended');assert.equal(audits.length,1);
  assert.equal(await M.managedComplaintGuard(tx,relay({credentials:encryptCredentials(W,RELAY,{apiKey:KEY})})),false,'customer-domain connections are never counted');
  process.env.MANAGED_DOMAIN_COMPLAINT_LIMIT='10';complaints=9;updates=0;assert.equal(await M.managedComplaintGuard(tx,relay()),false);delete process.env.MANAGED_DOMAIN_COMPLAINT_LIMIT;
});

function job(over={}){return {workspaceId:W,relayId:RELAY,relay:relay(),sender:{id:SENDER,email:'acme.abcdef@'+DOMAIN},snapshot:{sender:{replyTo:'owner@example.org'}},...over};}
const identity={workspaceId:W,platformDomain:DOMAIN,localPart:'acme.abcdef',senderAddressId:SENDER,relayId:RELAY,replyTo:'owner@example.org',disabledAt:null};
const dispatchDb=({row=platformRow(),emails=['owner@example.org'],kind='INDIVIDUAL'}={})=>({platformSendingDomain:{findUnique:async()=>row},membership:{findMany:async()=>emails.map(email=>({user:{email}}))},workspace:{findUnique:async()=>({kind})}});

test('dispatch: the identity, the shared domain and a verified reply-to are all required',async()=>{
  assert.deepEqual(await M.managedSendingProblems(dispatchDb(),job(),identity),[]);
  assert.deepEqual(await M.managedSendingProblems(dispatchDb({row:platformRow({suspendedAt:new Date()})}),job(),identity),['MANAGED_DOMAIN_SUSPENDED']);
  for(const bad of [{sender:{id:SENDER,email:'someone.else@'+DOMAIN}},{sender:{id:randomUUID(),email:'acme.abcdef@'+DOMAIN}},{relay:relay({allowedDomains:[DOMAIN,'other.example.com']})},{relay:relay({providerReference:randomUUID()})},{relay:relay({credentials:encryptCredentials(W,RELAY,{apiKey:KEY})})}])
    assert.ok((await M.managedSendingProblems(dispatchDb(),job(bad),identity)).includes('MANAGED_IDENTITY_INVALID'),JSON.stringify(Object.keys(bad)));
  assert.ok((await M.managedSendingProblems(dispatchDb(),job(),{...identity,disabledAt:new Date()})).includes('MANAGED_IDENTITY_INVALID'));
  assert.deepEqual(await M.managedSendingProblems(dispatchDb({emails:['new@example.org']}),job(),identity),['MANAGED_REPLY_TO_CHANGED'],'the reply-to is no longer a verified Owner/Admin email');
  assert.deepEqual(await M.managedSendingProblems(dispatchDb(),job({snapshot:{sender:{replyTo:'anyone@example.net'}}}),identity),['MANAGED_REPLY_TO_CHANGED'],'a campaign cannot redirect replies elsewhere');
  assert.deepEqual(await M.managedSendingProblems(dispatchDb({kind:'COMPANY'}),job(),identity),['MANAGED_SENDING_INDIVIDUAL_ONLY']);
  assert.deepEqual(await M.managedSendingProblems(dispatchDb(),job({sender:{id:SENDER,email:'acme.abcdef@'+DOMAIN,displayName:'Acme'},snapshot:{sender:{name:'PayPal Security',replyTo:'owner@example.org'}}}),identity),['MANAGED_SENDER_NAME_CHANGED'],'the From name is the one set up');
  assert.deepEqual(await M.managedSendingProblems(dispatchDb(),job({sender:{id:SENDER,email:'acme.abcdef@'+DOMAIN,displayName:'Acme'},snapshot:{sender:{name:'Acme',replyTo:'owner@example.org'}}}),identity),[]);
});

function setupDb({existing=null,platform=platformRow(),emails=['owner@example.org'],kind='INDIVIDUAL',taken={},held={}}={}){
  const writes=[];const rec=name=>({create:async q=>{writes.push([name,q.data]);return q.data},upsert:async q=>{writes.push([name,q.create]);return q.create}});
  const db={writes,workspace:{findUnique:async()=>({kind,name:'Acme Bakery'})},platformSendingDomain:{findUnique:async()=>platform},membership:{findMany:async()=>emails.map(email=>({user:{email}}))},
    managedSenderIdentity:{findUnique:async q=>q.where.localPart?(taken[q.where.localPart]?{workspaceId:taken[q.where.localPart]}:null):q.include?null:existing,...rec('identity')},smtpRelayConnection:rec('relay'),senderAddress:rec('sender'),senderGrant:rec('grant'),workspaceSendingSetting:rec('settings'),auditEvent:rec('audit'),
    managedPrefixReservation:{findFirst:async q=>held[q.where.localPart]?{workspaceId:held[q.where.localPart],expiresAt:new Date(Date.now()+86400000)}:null,findMany:async()=>[]},
    $executeRaw:async()=>0,$transaction:async fn=>fn(db)};
  return db;
}
const body={displayName:'Acme Bakery',emailPrefix:'acme-bakery',postalAddress:'1 Main St, Springfield',replyTo:'owner@example.org',authorized:true};

test('setup: creates the connection, sender, grant and identity together; the connection holds no key',async()=>{
  const db=setupDb();let tested=null;
  await M.setupManagedSender(db,W,'user-1',body,async relayId=>{tested=relayId});
  const by=n=>db.writes.filter(w=>w[0]===n).map(w=>w[1]);
  const [r]=by('relay'),[s]=by('sender'),[g]=by('grant'),[i]=by('identity');
  assert.equal(tested,r.id,'the new connection is tested');
  assert.equal(r.mode,'RESEND');assert.deepEqual(r.allowedDomains,[DOMAIN]);assert.equal(r.providerReference,PROVIDER);
  const {decryptCredentials}=require('../dist/sending/security');assert.deepEqual(decryptCredentials(W,r.id,r.credentials),{platformDomain:DOMAIN},'no API key is copied into the customer connection');
  assert.equal(s.email,'acme-bakery@'+DOMAIN,'the From address is the chosen prefix on the shared domain');assert.equal(s.displayName,'Acme Bakery');
  assert.equal(s.replyTo,'owner@example.org');assert.equal(s.relayId,r.id);assert.equal(s.mailboxType,'PERSONAL');assert.equal(s.assignedUserId,'user-1');assert.equal(s.ownerConfirmedEmail,s.email);
  assert.deepEqual([g.kind,g.userId,g.senderEmail],['PERSONAL','user-1',s.email]);
  assert.deepEqual([i.workspaceId,i.platformDomain,i.senderAddressId,i.relayId,i.localPart],[W,DOMAIN,s.id,r.id,s.email.split('@')[0]]);
  assert.equal(by('settings')[0].smtpEnabled,true);assert.equal(by('audit')[0].metadata.consentConfirmed,true);
});

test('setup refusals: not for sale, no subscription, company workspace, unready domain, unverified reply-to, no consent',async()=>{
  const status=e=>e.getStatus();
  delete process.env.PADDLE_PRICE_MANAGED;await assert.rejects(M.setupManagedSender(setupDb(),W,'u',body,async()=>{}),e=>status(e)===409&&e.getResponse().code==='MANAGED_SENDING_NOT_AVAILABLE');process.env.PADDLE_PRICE_MANAGED=pri('m');
  await assert.rejects(M.setupManagedSender(setupDb({kind:'COMPANY'}),W,'u',body,async()=>{}),e=>e.getResponse().code==='COMPANY_WORKSPACE');
  await assert.rejects(M.setupManagedSender(setupDb({platform:platformRow({suspendedAt:new Date()})}),W,'u',body,async()=>{}),e=>e.getResponse().code==='MANAGED_DOMAIN_SUSPENDED');
  await assert.rejects(M.setupManagedSender(setupDb({platform:null}),W,'u',body,async()=>{}),e=>e.getResponse().code==='MANAGED_DOMAIN_NOT_VERIFIED');
  await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,replyTo:'someone@example.net'},async()=>{}),e=>status(e)===400&&e.getResponse().code==='REPLY_TO_NOT_VERIFIED');
  await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,authorized:false},async()=>{}),e=>status(e)===400);
  await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,displayName:'Evil" <ceo@bank.example>'},async()=>{}),e=>status(e)===400);
  await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,extra:1},async()=>{}),e=>status(e)===400,'unknown fields are refused');
  // Prefixes: required, normalized, never reserved or held by another workspace; the domain cannot be submitted.
  for(const [emailPrefix,code] of [[undefined,'PREFIX_INVALID'],['a--b','PREFIX_INVALID'],['support','PREFIX_RESERVED']])await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,emailPrefix},async()=>{}),e=>status(e)===400&&e.getResponse().code===code,String(emailPrefix));
  await assert.rejects(M.setupManagedSender(setupDb({taken:{roots:randomUUID()}}),W,'u',{...body,emailPrefix:'Roots'},async()=>{}),e=>status(e)===409&&e.getResponse().code==='PREFIX_TAKEN');
  await assert.rejects(M.setupManagedSender(setupDb({held:{roots:randomUUID()}}),W,'u',{...body,emailPrefix:'roots'},async()=>{}),e=>status(e)===409&&e.getResponse().code==='PREFIX_HELD'&&/15 days/.test(e.getResponse().message),'another workspace\'s 15-day hold');
  const ownHold=setupDb({held:{roots:W}});await M.setupManagedSender(ownHold,W,'u',{...body,emailPrefix:'roots'},async()=>{});assert.equal(ownHold.writes.find(x=>x[0]==='identity')[1].localPart,'roots','a workspace can take back its own held prefix');
  // The database trigger is the final word: its refusal (a race past the check) becomes the same 409.
  const raced=setupDb();raced.$transaction=async()=>{throw Object.assign(new Error('Raw query failed. Code: `23505`. Message: `ERROR: MANAGED_PREFIX_RESERVED: this prefix is held for its previous sender`'),{code:'P2010'})};
  await assert.rejects(M.setupManagedSender(raced,W,'u',body,async()=>{}),e=>status(e)===409&&e.getResponse().code==='PREFIX_HELD');
  for(const extra of [{domain:'evil.example'},{email:'ceo@bank.example'},{platformDomain:'evil.example'}])await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,...extra},async()=>{}),e=>status(e)===400,JSON.stringify(extra));
  for(const displayName of ['Email GenZ Support','Acme ceo@bank.example'])await assert.rejects(M.setupManagedSender(setupDb(),W,'u',{...body,displayName},async()=>{}),e=>status(e)===400,displayName);
  // Billing enforced: an active Managed Sending subscription is required.
  delete process.env.BILLING_ENFORCEMENT;const db=setupDb();db.subscription={findMany:async()=>[]};
  await assert.rejects(M.setupManagedSender(db,W,'u',body,async()=>{}),e=>e.getResponse().code==='MANAGED_SENDING_SUBSCRIPTION_REQUIRED');
});

test('different customers keep different identities, each built from their own name and prefix',async()=>{
  const rows=[['Roots Multimedia','roots'],['ABC Marketing','ABC'],['My Online Store','offers'],['Digital Solutions','marketing'],["Eshah's Digital Store",'sales']];
  for(const [displayName,emailPrefix] of rows){const db=setupDb(),w=randomUUID();await M.setupManagedSender(db,w,'u',{...body,displayName,emailPrefix},async()=>{});
    const s=db.writes.find(x=>x[0]==='sender')[1],i=db.writes.find(x=>x[0]==='identity')[1];
    assert.deepEqual([s.workspaceId,s.displayName,s.email,i.localPart,i.workspaceId],[w,displayName,emailPrefix.toLowerCase()+'@'+DOMAIN,emailPrefix.toLowerCase(),w]);}
});

test('prefix availability: free, current for this workspace, taken by another, reserved or invalid',async()=>{
  const other=randomUUID(),until=new Date(Date.now()+5*86400000),db={managedSenderIdentity:{findUnique:async q=>({roots:{workspaceId:other},mine:{workspaceId:W}})[q.where.localPart]||null},
    managedPrefixReservation:{findFirst:async q=>{assert.ok(q.where.expiresAt.gt instanceof Date,'only unexpired holds count');return ({theirs:{workspaceId:other,expiresAt:until},old:{workspaceId:W,expiresAt:until}})[q.where.localPart]||null}}};
  assert.deepEqual(await M.prefixAvailability(db,W,'Offers'),{prefix:'offers',available:true,reason:null,message:'Available.'});
  assert.equal((await M.prefixAvailability(db,W,'mine')).reason,'CURRENT');
  assert.deepEqual([(await M.prefixAvailability(db,W,'roots')).available,(await M.prefixAvailability(db,W,'roots')).reason],[false,'TAKEN']);
  assert.equal((await M.prefixAvailability(db,W,'admin')).reason,'RESERVED');
  assert.deepEqual([(await M.prefixAvailability(db,W,'theirs')).available,(await M.prefixAvailability(db,W,'theirs')).reason],[false,'HELD'],'held for another workspace');
  const own=await M.prefixAvailability(db,W,'old');assert.deepEqual([own.available,own.reason],[true,'YOURS'],'its own held prefix');assert.equal(M.PREFIX_RESERVATION_DAYS,15);assert.equal((await M.prefixAvailability(db,W,'a b')).reason,'INVALID');
});
