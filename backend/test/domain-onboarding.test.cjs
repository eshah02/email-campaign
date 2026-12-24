const {test}=require('node:test'),assert=require('node:assert/strict'),{createHmac,randomUUID}=require('node:crypto');
const {dnsProvider,publicDnsRecords}=require('../dist/sending/domain-onboarding-guidance');
const {ManagedProvider,managedVerificationKey}=require('../dist/sending/managed-provider');
const {encryptCredentials}=require('../dist/sending/security');
const {receiveManagedResend}=require('../dist/sending/managed-events');
const {DomainOnboardingService}=require('../dist/sending/domain-onboarding.service');

test('DNS guidance identifies only known authoritative suffixes and never promises automatic setup',()=>{
 for(const [ns,id] of [['tina.ns.cloudflare.com.','cloudflare'],['ns1.domaincontrol.com','godaddy'],['ns-123.awsdns-10.co.uk','route53'],['ns1.registrar-servers.com','namecheap'],['ns1.vercel-dns.com','vercel']]){const p=dnsProvider([ns]);assert.equal(p.id,id);assert.equal(p.automaticAvailable,false);assert.equal(p.method,'GUIDED');assert.match(p.url,/^https:/)}
 for(const ns of ['cloudflare.com.attacker.test','ns.cloudflare.com.attacker.test','127.0.0.1']){const p=dnsProvider([ns]);assert.equal(p.id,'other');assert.equal(p.url,null)}
});
test('DNS record projection excludes unsupported types and control characters',()=>{
 assert.deepEqual(publicDnsRecords([{type:'TXT',name:'resend._domainkey',value:'public-dns-proof',status:'verified',record:'DKIM',secret:'never-return'},{type:'A',name:'x',value:'127.0.0.1'},{type:'TXT',name:'bad\nname',value:'x'}]),[{type:'TXT',name:'resend._domainkey',value:'public-dns-proof',priority:null,status:'verified',purpose:'DKIM'}]);
});
function client(){Object.assign(process.env,{ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_management_test_key'});return new ManagedProvider(async()=>{})}
test('management API uses a fixed HTTPS destination, rejects redirects and unapproved paths',async()=>{
 const p=client();let calls=0;p.fetcher=async(url,init)=>{calls++;assert.equal(url,'https://api.resend.com/domains');assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer re_isolated_management_test_key');return Response.json({id:'fixture'})};
 await p.request('/domains','POST',{name:'example.test'});assert.equal(calls,1);for(const path of ['https://attacker.test','/emails','/domains/../../api-keys','/domains?redirect=attacker.test'])await assert.rejects(()=>p.request(path));assert.equal(calls,1);
});
test('management timeouts and 5xx during resource creation are uncertain; 429 refuses safely',async()=>{
 const p=client();p.fetcher=async()=>{throw Error('private provider detail')};await assert.rejects(()=>p.request('/api-keys','POST',{}),e=>e.uncertain&&e.code==='PROVIDER_UNAVAILABLE'&&!e.message.includes('private'));
 p.fetcher=async()=>new Response('private detail',{status:503});await assert.rejects(()=>p.request('/webhooks','POST',{}),e=>e.uncertain);
 p.fetcher=async()=>new Response('private detail',{status:429});await assert.rejects(()=>p.request('/api-keys','POST',{}),e=>!e.uncertain&&e.code==='PROVIDER_RATE_LIMITED');
 p.fetcher=async()=>{throw Error('timeout')};await assert.rejects(()=>p.request('/domains/11111111-1111-4111-8111-111111111111/verify','POST'),e=>!e.uncertain);
});
test('management-disabled configuration makes no provider request',async()=>{
 const p=client();process.env.ENABLE_MANAGED_SENDING_ONBOARDING='false';p.fetcher=()=>{throw Error('must not call')};await assert.rejects(()=>p.request('/domains'));
});
test('managed verification binds management access to the tenant and immutable encrypted setup',async()=>{
 client();Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
 const credentials={managedDomain:'news.example.test',apiKey:'re_isolated_domain_only_key',webhookId:'fixture-hook',webhookSecret:'fixture-signing-secret'},relay={id:'relay-a',workspaceId:'workspace-a',providerReference:'domain-a',allowedDomains:['news.example.test']};
 const binding={domain:'news.example.test',workspaceId:'workspace-a',relayId:'relay-a',providerDomainId:'domain-a',providerWebhookId:'fixture-hook',phase:'ACTIVE',encryptedSetup:encryptCredentials('workspace-a','managed-domain:news.example.test',credentials)};
 const db={managedSendingDomain:{findUnique:async()=>binding}};assert.equal(await managedVerificationKey(db,relay,credentials),'re_isolated_management_test_key');
 await assert.rejects(()=>managedVerificationKey(db,{...relay,workspaceId:'workspace-b'},credentials));await assert.rejects(()=>managedVerificationKey(db,relay,{...credentials,apiKey:'re_different_key'}));binding.phase='KEY_READY';await assert.rejects(()=>managedVerificationKey(db,relay,credentials));
});

test('shared webhook authenticates before resolving a recipient and ignores non-campaign events',async()=>{
 Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
 const secret='whsec_'+Buffer.alloc(32,9).toString('base64'),source={domain:'example.test',workspaceId:'workspace-a',providerWebhookId:randomUUID(),encryptedSetup:encryptCredentials('workspace-a','managed-domain:example.test',{webhookSecret:secret})};let lookups=0;
 const db={platformWebhookSecret:{findUnique:async()=>({id:'resend-managed',webhookId:source.providerWebhookId,encryptedSecrets:encryptCredentials('platform','platform-webhook:resend-managed',{secrets:JSON.stringify([secret])})})},managedSendingDomain:{findFirst:async()=>source},campaignRecipient:{findUnique:async()=>{lookups++;throw Error('Unauthenticated recipient resolution')}}};
 const raw=Buffer.from(JSON.stringify({data:{tags:{campaignos_purpose:'sender_confirmation'}}}));await assert.rejects(()=>receiveManagedResend(db,{},raw,{'svix-signature':'v1,bad'}));assert.equal(lookups,0);
 const id='msg_'+randomUUID(),timestamp=String(Math.floor(Date.now()/1000)),signature=createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+timestamp+'.').update(raw).digest('base64');
 assert.deepEqual(await receiveManagedResend(db,{},raw,{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature}),{processed:0,duplicates:0,ignored:1});assert.equal(lookups,0);
});
test('shared webhook resolves only a binding of the recorded hook matching the signed recipient job, independent of onboarding phase',async()=>{
 const secret='whsec_'+Buffer.alloc(32,9).toString('base64'),hook=randomUUID(),source={domain:'example.test',workspaceId:'workspace-a',providerWebhookId:hook,encryptedSetup:encryptCredentials('workspace-a','managed-domain:example.test',{webhookSecret:secret})};let bindingReads=0;
 // A provider-domain recheck may move a binding out of ACTIVE; signed bounces
 // and complaints for submitted mail must still resolve by tenant/relay/hook.
 const recipientId=randomUUID(),db={platformWebhookSecret:{findUnique:async()=>({id:'resend-managed',webhookId:hook,encryptedSecrets:encryptCredentials('platform','platform-webhook:resend-managed',{secrets:JSON.stringify([secret])})})},managedSendingDomain:{findFirst:async q=>{bindingReads++;assert.deepEqual(q.where,{workspaceId:'workspace-b',relayId:'relay-b',providerWebhookId:hook});return null}},managedSenderIdentity:{findFirst:async q=>{assert.deepEqual(q.where,{workspaceId:'workspace-b',relayId:'relay-b'});return null}},campaignRecipient:{findUnique:async q=>{assert.equal(q.where.id,recipientId);return {workspaceId:'workspace-b',job:{relayId:'relay-b',mode:'RESEND'}}}}};
 const raw=Buffer.from(JSON.stringify({data:{tags:{campaignos_purpose:'campaign',campaignos_recipient:recipientId}}})),id='msg_'+randomUUID(),timestamp=String(Math.floor(Date.now()/1000)),signature=createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+timestamp+'.').update(raw).digest('base64');
 assert.deepEqual(await receiveManagedResend(db,{},raw,{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature}),{processed:0,duplicates:0,ignored:1});assert.equal(bindingReads,1);// Phase 7C: no 'oldest binding' read; only the tenant binding lookup
});

test('existing provider domain adoption cannot take a connection from another workspace',async()=>{
 const id=randomUUID(),db={smtpRelayConnection:{findFirst:async q=>{assert.deepEqual(q.where,{workspaceId:{not:'workspace-a'},mode:'RESEND',providerReference:id});return {id:'other-relay'}}},managedSendingDomain:{findFirst:async()=>null}},service=new DomainOnboardingService(db,{limit:async()=>{}});
 service.pauseProvider=async()=>{};service.provider.request=async path=>{assert.equal(path,'/domains?limit=100');return {data:[{id,name:'news.example.test'}],has_more:false}};
 await assert.rejects(()=>service.existingProviderDomain({workspaceId:'workspace-a',domain:'news.example.test'}),e=>e.code==='PROVIDER_BINDING_MISMATCH');
});

test('missing managed storage fails before creating a domain or calling a provider',async()=>{
 client();let domainReads=0,providerCalls=0;
 const service=new DomainOnboardingService({managedSendingDomain:{count:async()=>{throw Object.assign(Error('missing table'),{code:'P2021'})}},sendingDomain:{findUnique:async()=>{domainReads++;throw Error('must not read/create a domain')}}},{limit:async()=>{}});
 service.provider.fetcher=async()=>{providerCalls++;throw Error('must not call')};
 assert.equal((await service.configuration()).available,false);await assert.rejects(()=>service.start('workspace-a','actor',{domain:'example.test'}),e=>e.getStatus()===503);assert.equal(domainReads,0);assert.equal(providerCalls,0);
});

test('Prisma availability failures are not disguised as provider throttling or missing migration',async()=>{
 client();let providerCalls=0;const error=Object.assign(Error('private connection detail'),{code:'P1001'});
 const service=new DomainOnboardingService({managedSendingDomain:{count:async()=>{throw error}}},{limit:async()=>{throw error}});service.provider.fetcher=async()=>{providerCalls++;throw Error('must not call')};
 await assert.rejects(()=>service.configuration(),e=>e===error);await assert.rejects(()=>service.provider.request('/domains'),e=>e===error);assert.equal(providerCalls,0);
});
