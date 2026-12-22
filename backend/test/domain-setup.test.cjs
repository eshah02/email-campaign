// Phase 7B: guided domain setup — validation, SPF guidance, record grouping and the
// separate server-computed readiness flags. Pure functions only; no network, no DB.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {domainName,sendingDomainIssue,validateSendingDomain,onboardingDomainName,hash}=require('../dist/sending/security');
const {classifySpf,suggestSpfMerge,spfLookupCount,absoluteRecordName}=require('../dist/sending/domain-dns');
const {setupReadiness,recordChecks,setupRecords,spfGuidance,spfHostsCurrent}=require('../dist/sending/domain-setup-readiness');
const {dnsProvider}=require('../dist/sending/domain-onboarding-guidance');

const NOW=Date.parse('2026-12-04T12:00:00Z');
const ago=ms=>new Date(NOW-ms);

test('new-domain policy: public suffixes and free-mail rejected, custom domains and subdomains accepted (table)',()=>{
  const reject=[
    ['com','DOMAIN_PUBLIC_SUFFIX'],['co.uk','DOMAIN_PUBLIC_SUFFIX'],['com.au','DOMAIN_PUBLIC_SUFFIX'],['github.io','DOMAIN_PUBLIC_SUFFIX'],['vercel.app','DOMAIN_PUBLIC_SUFFIX'],['herokuapp.com','DOMAIN_PUBLIC_SUFFIX'],['blogspot.com','DOMAIN_PUBLIC_SUFFIX'],['test','DOMAIN_PUBLIC_SUFFIX'],
    ['gmail.com','DOMAIN_FREEMAIL'],['news.gmail.com','DOMAIN_FREEMAIL'],['googlemail.com','DOMAIN_FREEMAIL'],['outlook.com','DOMAIN_FREEMAIL'],['hotmail.com','DOMAIN_FREEMAIL'],['hotmail.co.uk','DOMAIN_FREEMAIL'],['mail.hotmail.co.uk','DOMAIN_FREEMAIL'],['yahoo.com','DOMAIN_FREEMAIL'],['yahoo.fr','DOMAIN_FREEMAIL'],['live.com','DOMAIN_FREEMAIL'],['icloud.com','DOMAIN_FREEMAIL'],['proton.me','DOMAIN_FREEMAIL'],['protonmail.com','DOMAIN_FREEMAIL'],['gmx.de','DOMAIN_FREEMAIL'],['yandex.ru','DOMAIN_FREEMAIL'],['aol.com','DOMAIN_FREEMAIL'],['qq.com','DOMAIN_FREEMAIL'],['163.com','DOMAIN_FREEMAIL'],['zoho.com','DOMAIN_FREEMAIL'],['web.de','DOMAIN_FREEMAIL'],
  ];
  const accept=['company.com','news.company.com','a.b.company.com','company.co.uk','mail.company.co.uk','company.com.au','shop.myshopify.com','xn--bcher-kva.de','gmailbusiness.com','mygmail.co','hotmail.company.com','yahoo-news.example.com','web.com.example.org','company.io','news.example.test','example.test','marketing.rootsmultimedia.com','company.dev'];
  for(const [name,code] of reject){const issue=sendingDomainIssue(name);assert.ok(issue,name+' must be rejected');assert.equal(issue.code,code,name);assert.throws(()=>validateSendingDomain(name),e=>e.getStatus()===400&&e.getResponse().code===code)}
  for(const name of accept)assert.equal(sendingDomainIssue(name),null,name+' must be accepted');
  assert.ok(reject.length+accept.length>=30);
});

test('domain normalisation feeds the policy: uppercase, trailing dot and international names',()=>{
  assert.equal(sendingDomainIssue(domainName('News.Company.COM.')),null);
  assert.equal(domainName('bücher.de'),'xn--bcher-kva.de');assert.equal(sendingDomainIssue(domainName('bücher.de')),null);
  assert.equal(sendingDomainIssue(domainName('GMAIL.COM.')).code,'DOMAIN_FREEMAIL');
  assert.equal(sendingDomainIssue(domainName('CO.UK')).code,'DOMAIN_PUBLIC_SUFFIX');
});

test('onboarding entry explains pasted emails and URLs and never echoes raw input',()=>{
  const code=v=>{try{onboardingDomainName(v);return 'OK'}catch(e){return e.getResponse().code||e.getResponse().message}};
  assert.equal(code('hello@company.com'),'DOMAIN_LOOKS_LIKE_EMAIL');
  assert.equal(code('https://company.com/about'),'DOMAIN_LOOKS_LIKE_URL');
  assert.equal(code('company.com/path'),'DOMAIN_LOOKS_LIKE_URL');
  assert.equal(code('not a domain'),'DOMAIN_INVALID');assert.equal(code('localhost'),'DOMAIN_INVALID');assert.equal(code('10.0.0.1'),'DOMAIN_INVALID');
  // Syntax only: policy is applied to new reservations by the caller (existing rows are never re-validated).
  assert.equal(onboardingDomainName('gmail.com'),'gmail.com');assert.equal(onboardingDomainName(' News.Company.com '),'news.company.com');
});

test('SPF classification: not found, ok, merge required, multiple',()=>{
  const req='v=spf1 include:amazonses.com ~all';
  assert.equal(classifySpf([],req),'SPF_NOT_FOUND');
  assert.equal(classifySpf(['google-site-verification=x'],req),'SPF_NOT_FOUND');
  assert.equal(classifySpf([req],req),'SPF_OK');
  assert.equal(classifySpf(['v=spf1 include:_spf.google.com +include:amazonses.com -all'],req),'SPF_OK');
  assert.equal(classifySpf(['v=spf1 include:_spf.google.com ~all'],req),'SPF_MERGE_REQUIRED');
  assert.equal(classifySpf(['v=spf1 include:a.test ~all','v=spf1 include:amazonses.com ~all'],req),'SPF_MULTIPLE');
});

test('SPF merge suggestion keeps the qualifier, removes duplicates and refuses unsafe results',()=>{
  const req='v=spf1 include:amazonses.com ~all';
  assert.deepEqual(suggestSpfMerge('v=spf1 include:_spf.google.com -all',req),{ok:true,value:'v=spf1 include:_spf.google.com include:amazonses.com -all',added:['include:amazonses.com']});
  assert.deepEqual(suggestSpfMerge('v=spf1 ip4:192.0.2.1 ip4:192.0.2.1 ?all',req),{ok:true,value:'v=spf1 ip4:192.0.2.1 include:amazonses.com ?all',added:['include:amazonses.com']});
  assert.equal(suggestSpfMerge('v=spf1 mx',req).value,'v=spf1 mx include:amazonses.com');
  assert.deepEqual(suggestSpfMerge('v=spf1 include:amazonses.com ~all',req),{ok:false,reason:'NOTHING_TO_ADD'});
  assert.deepEqual(suggestSpfMerge('v=spf1 redirect=_spf.example.com',req),{ok:false,reason:'REDIRECT_PRESENT'});
  const ten='v=spf1 '+Array.from({length:10},(_,i)=>'include:s'+i+'.example.com').join(' ')+' ~all';
  assert.equal(spfLookupCount(ten),10);assert.deepEqual(suggestSpfMerge(ten,req),{ok:false,reason:'TOO_MANY_LOOKUPS'});
  const long='v=spf1 '+Array.from({length:16},(_,i)=>'ip6:2001:db8:'+i.toString(16)+'::/64').join(' ')+' ~all';
  assert.deepEqual(suggestSpfMerge(long,req),{ok:false,reason:'TOO_LONG'});
  assert.deepEqual(suggestSpfMerge('not spf',req),{ok:false,reason:'NOT_SINGLE_RECORD'});
});

test('provider record names resolve to the absolute DNS host for relative and absolute forms',()=>{
  assert.equal(absoluteRecordName('send','company.com'),'send.company.com');
  assert.equal(absoluteRecordName('send','news.company.com'),'send.news.company.com');
  assert.equal(absoluteRecordName('send.news','news.company.com'),'send.news.company.com');
  assert.equal(absoluteRecordName('resend._domainkey.news','news.company.co.uk'),'resend._domainkey.news.company.co.uk');
  assert.equal(absoluteRecordName('send.news.company.com.','news.company.com'),'send.news.company.com');
});

test('DNS guidance detects the added providers by exact nameserver suffix only',()=>{
  assert.equal(dnsProvider(['ns1.dns-parking.com']).id,'hostinger');
  assert.equal(dnsProvider(['ns-cloud-a1.googledomains.com.']).id,'squarespace');
  assert.equal(dnsProvider(['dns-parking.com.attacker.test']).id,'other');
  for(const ns of ['ns1.dns-parking.com','ns-cloud-a1.googledomains.com'])assert.equal(dnsProvider([ns]).automaticAvailable,false);
});

// ---------- readiness fixtures ----------
const token='campaignos-domain-verification=fixture';
function ready(over={}){
  const w='workspace-a';
  const domain={id:'domain-a',workspaceId:w,domain:'news.company.com',status:'VERIFIED',disabledAt:null,dnsVerifiedAt:ago(60000),lastCheckedAt:ago(60000),ownershipToken:token,challengeHash:hash(token),dmarcStatus:'POLICY_PUBLISHED',spfStatus:'MISSING',dkimStatus:'MISSING',dnsEvidence:{owned:true},...over.domain};
  const relay={id:'relay-a',workspaceId:w,mode:'RESEND',enabled:true,status:'CONNECTED',version:3,testedVersion:3,lastSuccessAt:ago(3600000),allowedDomains:[domain.domain],providerReference:'provider-domain-a',...over.relay};
  const binding={domain:domain.domain,workspaceId:w,sendingDomainId:domain.id,phase:'ACTIVE',relayId:relay.id,providerDomainId:'provider-domain-a',records:[{type:'TXT',name:'resend._domainkey.news',value:'p=key',status:'verified',purpose:'DKIM'},{type:'TXT',name:'send.news',value:'v=spf1 include:amazonses.com ~all',status:'verified',purpose:'SPF'},{type:'MX',name:'send.news',value:'feedback-smtp.example.test',priority:10,status:'verified',purpose:'SPF'}],...over.binding};
  const sender={id:'sender-a',workspaceId:w,sendingDomainId:domain.id,relayId:relay.id,email:'hello@news.company.com',disabledAt:null,verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:ago(1000),confirmedRelayVersion:3,postalAddress:'1 Main St',...over.sender};
  const settings={workspaceId:w,configured:true,smtpEnabled:true,platformSuspended:false,suspended:false,platformApproved:true,...over.settings};
  return {workspaceId:w,domain,binding:over.binding===null?null:binding,relays:over.relays||[relay],senders:over.senders||[sender],settings,managedMethodEnabled:over.managedMethodEnabled??true,now:NOW};
}
const run=input=>setupReadiness(input);
const codes=r=>r.blockers.map(b=>b.code).sort();

test('fully configured managed domain: authenticated and ready only when every input passes',()=>{
  const r=run(ready());assert.equal(r.domainAuthenticated,true);assert.equal(r.readyToSend,true);assert.equal(r.stage,'READY_TO_SEND');assert.deepEqual(r.blockers,[]);
});

test('both holds keep readyToSend false while domainAuthenticated stays true (separate states)',()=>{
  for(const [settings,code] of [[{platformSuspended:true},'SENDING_PAUSED_PLATFORM'],[{suspended:true},'SENDING_PAUSED_WORKSPACE']]){
    const r=run(ready({settings}));assert.equal(r.domainAuthenticated,true);assert.equal(r.readyToSend,false);assert.equal(r.stage,'AUTHENTICATED_SENDING_PAUSED');assert.deepEqual(codes(r),[code]);assert.equal(r.blockers[0].group,'platform');
  }
  const both=run(ready({settings:{platformSuspended:true,suspended:true,smtpEnabled:false}}));assert.equal(both.domainAuthenticated,true);assert.equal(both.readyToSend,false);
  assert.deepEqual(codes(run(ready({managedMethodEnabled:false}))),['METHOD_NOT_ENABLED']);
  assert.deepEqual(codes(run(ready({settings:{smtpEnabled:false}}))),['WORKSPACE_NOT_AUTHORIZED']);
  // Phase 7C (K-D3): a wrong ownership value is a fixable failure, not 'waiting for DNS'.
  {const o=run(ready({domain:{status:'FAILED',dnsVerifiedAt:null,dnsEvidence:{owned:false}}}));assert.ok(codes(o).includes('OWNERSHIP_RECORD_MISMATCH'),JSON.stringify(codes(o)));assert.ok(!codes(o).includes('OWNERSHIP_NOT_VERIFIED'));assert.equal(o.stage,'NEEDS_ACTION');assert.equal(o.domainAuthenticated,false);}
  // Phase 7C (K-S3): managed sending needs platform approval; it never affects domainAuthenticated.
  {const o=run(ready({settings:{platformApproved:false}}));assert.deepEqual(codes(o),['PLATFORM_APPROVAL_REQUIRED']);assert.equal(o.domainAuthenticated,true);assert.equal(o.readyToSend,false);}
  assert.deepEqual(codes(run(ready({settings:{configured:false}}))),['WORKSPACE_NOT_AUTHORIZED']);
});

test('mailbox confirmation alone never makes a domain authenticated',()=>{
  // Confirmed mailbox, but every domain-side check missing or failing in turn.
  for(const over of [{domain:{status:'PENDING',dnsVerifiedAt:null,dnsEvidence:{owned:false}}},{binding:{phase:'DNS_REQUIRED'}},{domain:{dmarcStatus:'MISSING'}},{relay:{status:'UNTESTED'}},{domain:{lastCheckedAt:ago(2*3600000)}}]){
    const r=run(ready(over));assert.equal(r.domainAuthenticated,false,JSON.stringify(over));assert.equal(r.readyToSend,false);assert.ok(!r.blockers.some(b=>b.code==='MAILBOX_NOT_CONFIRMED'));
  }
  const noSender=run(ready({senders:[]}));assert.equal(noSender.domainAuthenticated,true);assert.equal(noSender.readyToSend,false);assert.equal(noSender.stage,'AUTHENTICATED_NEEDS_SENDER');assert.deepEqual(codes(noSender),['MAILBOX_NOT_CONFIRMED']);
});

test('freshness: stale DNS checks, stale connection tests, rotated challenges and future timestamps are not authenticated',()=>{
  const stale=run(ready({domain:{lastCheckedAt:ago(3600001)}}));assert.equal(stale.domainAuthenticated,false);assert.equal(stale.checkFresh,false);assert.ok(codes(stale).includes('CHECK_STALE'));assert.equal(stale.stage,'NEEDS_FRESH_CHECK');
  const edge=run(ready({domain:{lastCheckedAt:ago(3599000)}}));assert.equal(edge.domainAuthenticated,true);
  const future=run(ready({domain:{lastCheckedAt:new Date(NOW+60000)}}));assert.equal(future.domainAuthenticated,false);
  const neverChecked=run(ready({domain:{lastCheckedAt:null}}));assert.equal(neverChecked.domainAuthenticated,false);
  const oldTest=run(ready({relay:{lastSuccessAt:ago(86400001)}}));assert.equal(oldTest.domainAuthenticated,false);assert.ok(codes(oldTest).includes('CONNECTION_NOT_VERIFIED'));
  const newVersion=run(ready({relay:{version:4}}));assert.equal(newVersion.domainAuthenticated,false);
  const rotated=run(ready({domain:{ownershipToken:'campaignos-domain-verification=rotated'}}));assert.equal(rotated.domainAuthenticated,false);assert.ok(codes(rotated).includes('OWNERSHIP_CHALLENGE_CHANGED'));
  const noProof=run(ready({domain:{dnsEvidence:{}}}));assert.equal(noProof.domainAuthenticated,false);
});

test('provider, DMARC and DNS-availability failures block authentication with specific codes',()=>{
  assert.ok(codes(run(ready({binding:{records:[{type:'TXT',name:'send',value:'v=spf1 include:amazonses.com ~all',status:'pending',purpose:'SPF'}]}}))).includes('PROVIDER_RECORDS_PENDING'));
  assert.ok(codes(run(ready({binding:{records:[]}}))).includes('PROVIDER_RECORDS_PENDING'));
  assert.ok(codes(run(ready({domain:{dmarcStatus:'INVALID'}}))).includes('DMARC_INVALID'));
  assert.ok(codes(run(ready({domain:{dmarcStatus:'INCONCLUSIVE'}}))).includes('DNS_LOOKUP_INCONCLUSIVE'));
  const support=run(ready({binding:{phase:'SUPPORT_REQUIRED'}}));assert.equal(support.stage,'NEEDS_SUPPORT');assert.equal(support.domainAuthenticated,false);
  const disabled=run(ready({domain:{disabledAt:ago(1),status:'SUSPENDED'}}));assert.equal(disabled.stage,'SUSPENDED');assert.equal(disabled.domainAuthenticated,false);assert.equal(disabled.readyToSend,false);
});

test('tenant isolation: another workspace\'s relay, sender, binding or settings can never make this domain ready',()=>{
  const base=ready();
  const otherRelay={...base.relays[0],workspaceId:'workspace-b'};
  assert.equal(run({...base,relays:[otherRelay]}).domainAuthenticated,false);
  const otherSender={...base.senders[0],workspaceId:'workspace-b'};
  const s=run({...base,senders:[otherSender]});assert.equal(s.domainAuthenticated,true);assert.equal(s.readyToSend,false);assert.ok(codes(s).includes('MAILBOX_NOT_CONFIRMED'));
  assert.equal(run({...base,senders:[{...base.senders[0],sendingDomainId:'domain-b'}]}).readyToSend,false);
  assert.equal(run({...base,senders:[{...base.senders[0],email:'hello@other.example.com'}]}).readyToSend,false);
  const b=run({...base,binding:{...base.binding,workspaceId:'workspace-b'}});assert.equal(b.domainAuthenticated,false);assert.equal(b.stage,'NEEDS_SUPPORT');
  const o=run({...base,settings:{...base.settings,workspaceId:'workspace-b'}});assert.equal(o.domainAuthenticated,true);assert.equal(o.readyToSend,false);assert.ok(codes(o).includes('WORKSPACE_NOT_AUTHORIZED'));
  // A relay authorised for another domain, or bound to another provider domain, is ignored.
  assert.equal(run({...base,relays:[{...base.relays[0],allowedDomains:['other.company.com']}]}).domainAuthenticated,false);
  assert.equal(run({...base,relays:[{...base.relays[0],providerReference:'provider-domain-b'}]}).domainAuthenticated,false);
  // The domain itself must belong to the requesting workspace.
  assert.throws(()=>run({...base,workspaceId:'workspace-b'}),/READINESS_TENANT_MISMATCH/);
});

test('existing SMTP (non-managed) domains: assessed with their own connection rules, labels only',()=>{
  const smtpRelay={id:'smtp-a',workspaceId:'workspace-a',mode:'SMTP',enabled:true,status:'CONNECTED',version:1,testedVersion:1,lastSuccessAt:ago(1000),allowedDomains:['news.company.com'],providerReference:'smtp.example.test',dkimAttested:true};
  const base=ready({binding:null,relays:[smtpRelay],domain:{spfStatus:'PUBLISHED_NOT_EVALUATED',dkimStatus:'KEY_PUBLISHED'},sender:{relayId:'smtp-a',confirmedRelayVersion:1}});
  const r=run(base);assert.equal(r.domainAuthenticated,true);assert.equal(r.readyToSend,true);assert.ok(!codes(r).includes('METHOD_NOT_ENABLED'));
  assert.equal(run({...base,relays:[{...smtpRelay,dkimAttested:false}]}).domainAuthenticated,false);
  assert.equal(run({...base,domain:{...base.domain,dkimStatus:'MISSING'}}).domainAuthenticated,false);
  assert.equal(run({...base,relays:[]}).domainAuthenticated,false);
  const checks=recordChecks(base.domain,null,setupRecords(base.domain,null),NOW);assert.deepEqual(checks.spf,{group:'ok',code:'SPF_FOUND'});assert.deepEqual(checks.dkim,{group:'ok',code:'DKIM_FOUND'});
  // M4: SMTP is not approval-gated, so an unapproved workspace does not get the approval blocker.
  assert.ok(!codes(run({...base,settings:{...base.settings,platformApproved:false}})).includes('PLATFORM_APPROVAL_REQUIRED'));
});

test('M4: a customer-owned (BYOK) Resend connection shows the same platform-approval blocker that dispatch enforces',()=>{
  const byok={id:'byok-a',workspaceId:'workspace-a',mode:'RESEND',enabled:true,status:'CONNECTED',version:1,testedVersion:1,lastSuccessAt:ago(1000),allowedDomains:['news.company.com'],providerReference:'customer-resend-domain'};
  const base=ready({binding:null,relays:[byok],sender:{relayId:'byok-a',confirmedRelayVersion:1},settings:{platformApproved:false}});
  const r=run(base);assert.ok(codes(r).includes('PLATFORM_APPROVAL_REQUIRED'),JSON.stringify(codes(r)));assert.equal(r.readyToSend,false);
  assert.match(r.blockers.find(b=>b.code==='PLATFORM_APPROVAL_REQUIRED').message,/not approved to send through EmailGenZ yet\. Approval is automatic/);
  const approved=run({...base,settings:{...base.settings,platformApproved:true}});assert.ok(!codes(approved).includes('PLATFORM_APPROVAL_REQUIRED'));
  // Settings that belong to another workspace never count as approval.
  assert.ok(codes(run({...base,settings:{...base.settings,platformApproved:true,workspaceId:'workspace-b'}})).includes('PLATFORM_APPROVAL_REQUIRED'));
});

test('incomplete configurations: new reservation, ownership only, provider pending',()=>{
  const fresh=ready({domain:{status:'PENDING',dnsVerifiedAt:null,lastCheckedAt:null,dmarcStatus:null,dnsEvidence:null},binding:null,relays:[],senders:[]});
  const r=run(fresh);assert.equal(r.domainAuthenticated,false);assert.equal(r.readyToSend,false);assert.equal(r.stage,'NEEDS_ACTION');
  const records=setupRecords(fresh.domain,null);assert.deepEqual(records.map(r=>r.key),['ownership','dmarc']);
  const checks=recordChecks(fresh.domain,null,records,NOW);assert.equal(checks.ownership.code,'NOT_CHECKED_YET');assert.equal(checks.dmarc.group,'waiting');
  const pending=run(ready({binding:{phase:'DNS_REQUIRED',records:[{type:'TXT',name:'send',value:'v=spf1 include:amazonses.com ~all',status:'pending',purpose:'SPF'}]}}));assert.equal(pending.stage,'WAITING_FOR_DNS');
});

test('record grouping separates propagation delays, configuration errors and unavailable lookups',()=>{
  const f=ready();const d={...f.domain};
  const records=setupRecords(d,{records:[{type:'TXT',name:'resend._domainkey',value:'p=k',status:'pending',purpose:'DKIM'},{type:'TXT',name:'send',value:'v=spf1 include:amazonses.com ~all',status:'failed',purpose:'SPF'},{type:'MX',name:'send',value:'mx.example.test',status:'temporary_failure',purpose:'SPF'}]});
  assert.deepEqual(records.map(r=>r.key),['ownership','provider-0','provider-1','provider-2']);
  assert.equal(records[2].host,'send.news.company.com');
  let c=recordChecks(d,{},records,NOW);
  assert.deepEqual(c['provider-0'],{group:'waiting',code:'PROVIDER_PENDING'});assert.deepEqual(c['provider-1'],{group:'needs_fixing',code:'PROVIDER_FAILED'});assert.deepEqual(c['provider-2'],{group:'waiting',code:'PROVIDER_TEMPORARY_FAILURE'});
  assert.deepEqual(c.ownership,{group:'ok',code:'OWNERSHIP_FOUND'});assert.deepEqual(c.dmarc,{group:'ok',code:'DMARC_FOUND'});
  c=recordChecks({...d,dmarcStatus:'INCONCLUSIVE'},{},records,NOW);assert.equal(c.dmarc.group,'couldnt_check');
  c=recordChecks({...d,dmarcStatus:'INVALID'},{},records,NOW);assert.equal(c.dmarc.group,'needs_fixing');
  c=recordChecks({...d,status:'PENDING',dnsEvidence:{error:'DNS unavailable'}},{},records,NOW);assert.equal(c.ownership.group,'couldnt_check');
  // A conflicting SPF record at the provider host is a configuration error, not propagation.
  const spfEvidence={owned:true,spfCheckedAt:ago(1000).toISOString(),spfHosts:[{host:'send.news.company.com',required:'v=spf1 include:amazonses.com ~all',existing:['v=spf1 include:_spf.google.com ~all'],classification:'SPF_MERGE_REQUIRED'}]};
  const withSpf={...d,dnsEvidence:spfEvidence};c=recordChecks(withSpf,{},records,NOW);assert.deepEqual(c['provider-1'],{group:'needs_fixing',code:'SPF_MERGE_REQUIRED'});
  const guide=spfGuidance(withSpf,records,NOW);assert.equal(guide.length,1);assert.equal(guide[0].suggestion.value,'v=spf1 include:_spf.google.com include:amazonses.com ~all');
  // Stale SPF evidence, or evidence for a different required value, is ignored.
  assert.deepEqual(spfHostsCurrent({...withSpf,dnsEvidence:{...spfEvidence,spfCheckedAt:ago(3600001).toISOString()}},records,NOW),[]);
  assert.deepEqual(spfHostsCurrent({...withSpf,dnsEvidence:{...spfEvidence,spfHosts:[{...spfEvidence.spfHosts[0],required:'v=spf1 include:old.example ~all'}]}},records,NOW),[]);
  const stage=run({...ready({binding:{phase:'DNS_REQUIRED'}}),checks:{x:{group:'needs_fixing',code:'SPF_MULTIPLE'}}});assert.equal(stage.stage,'NEEDS_ACTION');
});
