const {test}=require('node:test'),assert=require('node:assert/strict'),{createHmac}=require('node:crypto');
const E=require('../dist/billing/entitlements.js'),C=require('../dist/billing/catalog.js'),P=require('../dist/billing/provider.js'),B=require('../dist/billing/billing.service.js');
const now=new Date('2027-01-15T00:00:00Z'),future=new Date('2027-02-15T00:00:00Z'),past=new Date('2027-01-01T00:00:00Z');
let n=0;const sub=(product,extra={})=>({id:'s'+(++n),product,status:'ACTIVE',currentPeriodEnd:future,endedAt:null,...extra});
const methods=subs=>{const e=E.calculateEntitlements(subs,now);return Object.fromEntries(['DOMAIN','MANAGED','GOOGLE'].map(m=>[m,e.methods[m].active]));};
const on=(...m)=>({DOMAIN:m.includes('DOMAIN'),MANAGED:m.includes('MANAGED'),GOOGLE:m.includes('GOOGLE')});

test('permission matrix: each combination unlocks exactly its methods, Google included with any main plan',()=>{
  const rows=[
    [[],on()],
    [['GOOGLE'],on('GOOGLE')],
    [['DOMAIN'],on('DOMAIN','GOOGLE')],
    [['MANAGED'],on('MANAGED','GOOGLE')],
    [['COMPANY_STANDARD'],on('DOMAIN','GOOGLE')],
    [['COMPANY_UNLIMITED'],on('DOMAIN','GOOGLE')],
    [['DOMAIN','MANAGED'],on('DOMAIN','MANAGED','GOOGLE')],
    [['GOOGLE','DOMAIN'],on('DOMAIN','GOOGLE')],
    [['GOOGLE','MANAGED'],on('MANAGED','GOOGLE')],
    [['GOOGLE','DOMAIN','MANAGED'],on('DOMAIN','MANAGED','GOOGLE')],
  ];
  for(const [products,expected] of rows)assert.deepEqual(methods(products.map(p=>sub(p))),expected,products.join('+')||'none');
});
test('standalone Google never unlocks Domain or Managed; Managed is never included in a Company plan',()=>{
  assert.deepEqual(methods([sub('GOOGLE')]),on('GOOGLE'));
  assert.equal(methods([sub('COMPANY_STANDARD'),sub('COMPANY_UNLIMITED')]).MANAGED,false);
});
test('Google sources are tracked independently and labelled standalone or included',()=>{
  const e=E.calculateEntitlements([sub('GOOGLE'),sub('DOMAIN'),sub('MANAGED')],now);
  assert.deepEqual(e.methods.GOOGLE.sources.map(s=>[s.kind,s.product]).sort(),[['INCLUDED','DOMAIN'],['INCLUDED','MANAGED'],['STANDALONE','GOOGLE']]);
  assert.deepEqual(e.methods.DOMAIN.sources.map(s=>s.kind),['STANDALONE']);
  const company=E.calculateEntitlements([sub('COMPANY_STANDARD')],now);
  assert.deepEqual(company.methods.DOMAIN.sources.map(s=>[s.kind,s.product]),[['INCLUDED','COMPANY_STANDARD']]);
});
test('Google bonus: losing one source keeps access while another valid source remains',()=>{
  const canceled={status:'CANCELED',endedAt:past};
  assert.equal(methods([sub('DOMAIN',canceled),sub('MANAGED')]).GOOGLE,true,'another main plan preserves Google');
  assert.equal(methods([sub('DOMAIN',canceled),sub('GOOGLE')]).GOOGLE,true,'standalone Google survives main-plan expiry');
  assert.equal(methods([sub('GOOGLE',canceled),sub('DOMAIN')]).GOOGLE,true,'cancelling standalone Google keeps the bonus');
  assert.deepEqual(methods([sub('DOMAIN',canceled),sub('MANAGED',canceled),sub('GOOGLE')]),on('GOOGLE'),'example 5');
  assert.deepEqual(methods([sub('DOMAIN',canceled)]),on(),'expiry removes the bonus with its plan');
});
test('paid means ACTIVE or TRIALING with a paid-through date ahead; PAST_DUE and the rest block immediately',()=>{
  for(const status of ['PAST_DUE','UNPAID','INCOMPLETE','CANCELED'])assert.equal(E.isPaid(sub('DOMAIN',{status}),now),false,status);
  assert.equal(E.isPaid(sub('DOMAIN',{status:'TRIALING'}),now),true);
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:past}),now),false,'period ended');
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:null}),now),false,'unknown period');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAtPeriodEnd:true}),now),true,'cancel at period end keeps access until then');
  assert.equal(E.isPaid(sub('DOMAIN',{endedAt:past}),now),false);
  assert.deepEqual(methods([sub('DOMAIN',{status:'PAST_DUE'}),sub('GOOGLE')]),on('GOOGLE'),'a failed payment only blocks that source');
  assert.deepEqual(methods([sub('BOGUS'),sub(null)]),on(),'unknown products grant nothing');
});
test('company tier: member limit 10 for Standard, none for Unlimited; both at once gives Unlimited',()=>{
  assert.deepEqual(E.calculateEntitlements([sub('COMPANY_STANDARD')],now).company.memberLimit,10);
  const u=E.calculateEntitlements([sub('COMPANY_UNLIMITED')],now).company;assert.equal(u.tier,'COMPANY_UNLIMITED');assert.equal(u.memberLimit,null);
  assert.equal(E.calculateEntitlements([sub('COMPANY_STANDARD'),sub('COMPANY_UNLIMITED')],now).company.tier,'COMPANY_UNLIMITED');
  assert.equal(E.calculateEntitlements([sub('DOMAIN')],now).company.active,false);
});
test('no subscription-free sending source: without a paid subscription no method is active (early access is not a plan)',()=>{
  const e=E.calculateEntitlements([],now,{companySending:true});
  for(const m of ['DOMAIN','GOOGLE','MANAGED'])assert.equal(e.methods[m].active,false,m);
  assert.ok(!JSON.stringify(e).includes('EARLY_ACCESS'));
});
test('enforcement is on by default and the off switch is refused in production',()=>{
  assert.equal(E.billingEnforced({}),true);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',NODE_ENV:'test'}),false);
  // The development-only override is refused on every Railway deployment (staging too) and whenever NODE_ENV=production.
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'staging',NODE_ENV:'production'}),true,'Railway staging');
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'prod'}),true,'a Railway environment with any name');
  for(const k of ['RAILWAY_ENVIRONMENT_ID','RAILWAY_PROJECT_ID','RAILWAY_SERVICE_ID','RAILWAY_DEPLOYMENT_ID','RAILWAY_ENVIRONMENT'])assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',[k]:'x'}),true,k);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',NODE_ENV:'development'}),false,'developer machine');
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off'}),false,'isolated test process');
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'production',NODE_ENV:'production'}),true);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',NODE_ENV:'production'}),true,'cannot prove non-production');
  assert.deepEqual(E.enforcementState({BILLING_ENFORCEMENT:'OFF',RAILWAY_ENVIRONMENT_NAME:'production'}),{enforced:true,overrideRequested:true,overrideRefused:true});
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'false',NODE_ENV:'test'}),true,'only "off" is recognised');
});
test('sending method is derived from the connection; legacy connections are retired; capture is never blocked',async()=>{
  const tx=(binding,identity=null)=>({managedSendingDomain:{findFirst:async()=>binding},managedSenderIdentity:{findFirst:async()=>identity}});
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'GMAIL',relayId:'r',relay:{mode:'GMAIL'}}),'GOOGLE');
  assert.equal(await E.jobSendingMethod(tx({phase:'ACTIVE'}),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'DOMAIN');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'LEGACY','own Resend key');
  assert.equal(await E.jobSendingMethod(tx(null,{workspaceId:'w'}),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'MANAGED','a Managed Sending identity on the shared domain');
  assert.equal(await E.jobSendingMethod(tx({phase:'ACTIVE'},{workspaceId:'w'}),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'DOMAIN','a customer-domain binding wins');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'SMTP',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'CAPTURE',relayId:'r',relay:{mode:'CAPTURE'}}),null);
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY','a relay changed under a frozen job');
});
test('catalogue: prices come only from env Paddle price IDs (pri_ + 26); unknown or ambiguous prices map to nothing',()=>{
  const pri=c=>'pri_'+c.repeat(26);
  const env={PADDLE_PRICE_GOOGLE:pri('a'),PADDLE_PRICE_DOMAIN:pri('b'),PADDLE_PRICE_COMPANY_STANDARD:pri('c'),PADDLE_PRICE_COMPANY_UNLIMITED:pri('c')};
  assert.equal(C.productForPrice(pri('a'),env),'GOOGLE');
  assert.equal(C.priceId('DOMAIN',env),pri('b'));
  assert.equal(C.productForPrice(pri('d'),env),null);
  assert.equal(C.productForPrice(pri('c'),env),null,'two products sharing a price grant nothing');
  for(const bad of ['not-a-price','price_qadomain01','pri_'+'b'.repeat(25),'pri_'+'b'.repeat(27),'pri_'+'B'.repeat(26),'pri_'+'b'.repeat(25)+'-',' '])
    assert.equal(C.priceId('DOMAIN',{PADDLE_PRICE_DOMAIN:bad}),null,bad);
  assert.equal(C.productForPrice('price_qadomain01',{PADDLE_PRICE_DOMAIN:'price_qadomain01'}),null,'a Stripe price id never maps');
  assert.equal(C.priceId('DOMAIN',{STRIPE_PRICE_DOMAIN:pri('b')}),null,'retired Stripe variables are ignored');
  assert.deepEqual(Object.values(C.PLANS).map(p=>p.expectedMonthlyCents),[1000,2000,3000,5000,10000]);
  assert.deepEqual(Object.values(C.PLANS).map(p=>p.priceEnv),['PADDLE_PRICE_GOOGLE','PADDLE_PRICE_DOMAIN','PADDLE_PRICE_MANAGED','PADDLE_PRICE_COMPANY_STANDARD','PADDLE_PRICE_COMPANY_UNLIMITED']);
  assert.equal(C.PLANS.MANAGED.unavailable,undefined,'Managed Sending is controlled by its own switch, not a hard block');
  // Managed Sending is on sale only when switched on AND its price, caps and shared domain are all configured.
  const M={MANAGED_SENDING_ENABLED:'true',PADDLE_PRICE_MANAGED:pri('m'),MANAGED_DAILY_SEND_LIMIT:'100',MANAGED_MONTHLY_SEND_LIMIT:'2000',MANAGED_SENDING_DOMAIN:'send.example.com'};
  assert.equal(C.planUnavailable('MANAGED',{}),true,'off by default');
  assert.equal(C.planUnavailable('MANAGED',M),false,'complete configuration');
  for(const k of Object.keys(M)){const env={...M};delete env[k];assert.equal(C.planUnavailable('MANAGED',env),true,k);}
  assert.equal(C.planUnavailable('MANAGED',{...M,MANAGED_SENDING_ENABLED:'yes'}),true,'only "true" switches it on');
  for(const bad of ['example','-send.example.com','send..example.com','https://send.example.com','send.example.com/x'])assert.equal(C.managedSharedDomain({MANAGED_SENDING_DOMAIN:bad}),null,bad);
  assert.equal(C.managedSharedDomain({MANAGED_SENDING_DOMAIN:' Send.Example.COM '}),'send.example.com');
  for(const p of ['GOOGLE','DOMAIN','COMPANY_STANDARD','COMPANY_UNLIMITED'])assert.equal(C.planUnavailable(p,{}),false,p+' is unaffected');
});
test('sending caps are never invented: unset or invalid caps are reported unconfigured',()=>{
  assert.equal(C.sendingCaps('DOMAIN',{}).configured,false);
  assert.equal(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100'}).configured,false);
  assert.deepEqual(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'2000'}).daily,100);
  for(const bad of ['0','-1','1.5','abc',' '])assert.equal(C.configuredLimit('X',{X:bad}),null,bad);
});
const SBX='pdl_sdbx_apikey_'+'q'.repeat(30),LIVEKEY='pdl_live_apikey_'+'q'.repeat(30);
test('Paddle modes: sandbox and production never mix; production needs BILLING_LIVE_MODE=true; sandbox refuses it',()=>{
  assert.equal(P.billingMode({}),'MISSING');
  assert.equal(P.billingMode({PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX}),'TEST');
  assert.equal(P.billingMode({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY}),'LIVE');
  for(const env of [{PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:SBX},{PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:LIVEKEY},{PADDLE_API_KEY:SBX},{PADDLE_ENVIRONMENT:'sandbox'},{PADDLE_ENVIRONMENT:'live',PADDLE_API_KEY:LIVEKEY},{PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:'sk_test_abcdefghijkl'},{PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:'pdl_sdbx_apikey_short'}])
    assert.equal(P.billingMode(env),'INVALID',JSON.stringify(env));
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX}),'TEST');
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX,BILLING_LIVE_MODE:'true'}),null,'sandbox with live mode on is refused');
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY}),null,'production without approval is refused');
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,BILLING_LIVE_MODE:'yes'}),null,'only "true" approves');
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,BILLING_LIVE_MODE:'true'}),'LIVE');
  assert.equal(P.usableMode({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:SBX,BILLING_LIVE_MODE:'true'}),null);
  assert.equal(P.createPaddle({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY}),null,'no client without approval');
  assert.equal(P.createPaddle({PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX}).base,'https://sandbox-api.paddle.com');
  assert.equal(P.createPaddle({PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,BILLING_LIVE_MODE:'true'}).base,'https://api.paddle.com');
  assert.equal(P.appPublicUrl({APP_PUBLIC_URL:'http://evil.example'}),null);
  assert.equal(P.appPublicUrl({APP_PUBLIC_URL:'https://app.example.com/'}),'https://app.example.com');
  assert.equal(P.appPublicUrl({APP_PUBLIC_URL:'https://app.example.com/path'}),null);
  assert.equal(P.appPublicUrl({APP_PUBLIC_URL:'http://127.0.0.1:3000',NODE_ENV:'production'}),null);
});
test('client token prefix must match the environment; webhook secret format is checked',()=>{
  const sbx={PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX},live={PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,BILLING_LIVE_MODE:'true'};
  assert.equal(P.clientToken({...sbx,PADDLE_CLIENT_TOKEN:'test_abcdef0123456789'}),'test_abcdef0123456789');
  assert.equal(P.clientToken({...sbx,PADDLE_CLIENT_TOKEN:'live_abcdef0123456789'}),null,'live token in the sandbox');
  assert.equal(P.clientToken({...live,PADDLE_CLIENT_TOKEN:'live_abcdef0123456789'}),'live_abcdef0123456789');
  assert.equal(P.clientToken({...live,PADDLE_CLIENT_TOKEN:'test_abcdef0123456789'}),null,'test token in production');
  assert.equal(P.clientToken({PADDLE_CLIENT_TOKEN:'test_abcdef0123456789'}),null,'no environment: no token');
  for(const bad of ['test_short','test_abc-def0123456789','pdl_sdbx_apikey_abcdefghijkl',''])assert.equal(P.clientToken({...sbx,PADDLE_CLIENT_TOKEN:bad}),null,bad);
  assert.equal(P.webhookSecret({PADDLE_WEBHOOK_SECRET:'pdl_ntfset_'+'x'.repeat(24)}),'pdl_ntfset_'+'x'.repeat(24));
  // Paddle documents only the prefix: real keys can contain + / = and other printable ASCII.
  for(const good of ['pdl_ntfset_'+'a'.repeat(26)+'_'+'Ab3+'.repeat(8),'pdl_ntfset_'+'x'.repeat(20)+'+/=','pdl_ntfset_'+'x'.repeat(20)+'-!'])assert.equal(P.webhookSecret({PADDLE_WEBHOOK_SECRET:good}),good,good);
  assert.equal(P.webhookSecret({PADDLE_WEBHOOK_SECRET:'  pdl_ntfset_'+'x'.repeat(20)+'+=\n'}),'pdl_ntfset_'+'x'.repeat(20)+'+=','surrounding whitespace is trimmed');
  for(const bad of ['','whsec_'+'x'.repeat(24),'ntfset_'+'x'.repeat(26),'pdl_ntfset_short','pdl_ntfset_'+'x'.repeat(301),
    'pdl_ntfset_'+'x'.repeat(10)+' '+'x'.repeat(10),'pdl_ntfset_'+'x'.repeat(10)+'\t'+'x'.repeat(10),'pdl_ntfset_'+'x'.repeat(10)+'\n'+'x'.repeat(10),
    'pdl_ntfset_'+'x'.repeat(10)+'\u0000'+'x'.repeat(10),'pdl_ntfset_'+'x'.repeat(10)+'\u007f'+'x'.repeat(10),'pdl_ntfset_'+'x'.repeat(10)+' '+'x'.repeat(10),
    'pdl_ntfset_'+'x'.repeat(10)+'​'+'x'.repeat(10),'pdl_ntfset_'+'x'.repeat(10)+'é'+'x'.repeat(10)])assert.equal(P.webhookSecret({PADDLE_WEBHOOK_SECRET:bad}),null,JSON.stringify(bad));
});
test('Paddle status mapping: only active and trialing are paid statuses',()=>{
  const m={active:'ACTIVE',trialing:'TRIALING',past_due:'PAST_DUE',paused:'UNPAID',canceled:'CANCELED',something_new:'INCOMPLETE',unpaid:'INCOMPLETE'};
  for(const [k,v] of Object.entries(m))assert.equal(B.mapStatus(k),v,k);
});
test('Paddle-Signature: valid accepted; invalid, tampered, wrong-secret, expired or malformed rejected; several h1 values (rotation)',()=>{
  const secret='pdl_ntfset_'+'s'.repeat(30),other='pdl_ntfset_'+'o'.repeat(30),now=1700000000;
  const body=Buffer.from(JSON.stringify({event_id:'evt_'+'a'.repeat(26),event_type:'subscription.updated',data:{id:'sub_'+'b'.repeat(26)}}));
  const h1=(key,ts,raw=body)=>createHmac('sha256',key).update(ts+':').update(raw).digest('hex');
  const ts=String(now);
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(secret,ts)}`,secret,now),true,'valid');
  const special='pdl_ntfset_'+'a'.repeat(26)+'_'+'Ab3+/='.repeat(5)+'xy';
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(special,ts)}`,special,now),true,'secret with + / = is used as-is');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(special.replace(/\+/g,' '),ts)}`,special,now),false,'a damaged copy of that secret fails');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${'0'.repeat(64)}`,secret,now),false,'invalid');
  assert.equal(P.verifyPaddleSignature(Buffer.from(body.toString().replace('updated','canceled')),`ts=${ts};h1=${h1(secret,ts)}`,secret,now),false,'tampered body');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(other,ts)}`,secret,now),false,'wrong secret');
  const old=String(now-P.SIGNATURE_TOLERANCE_SECONDS-1);
  assert.equal(P.verifyPaddleSignature(body,`ts=${old};h1=${h1(secret,old)}`,secret,now),false,'expired timestamp');
  const fut=String(now+P.SIGNATURE_TOLERANCE_SECONDS+1);
  assert.equal(P.verifyPaddleSignature(body,`ts=${fut};h1=${h1(secret,fut)}`,secret,now),false,'timestamp too far ahead');
  const edge=String(now-P.SIGNATURE_TOLERANCE_SECONDS);
  assert.equal(P.verifyPaddleSignature(body,`ts=${edge};h1=${h1(secret,edge)}`,secret,now),true,'within tolerance');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${'0'.repeat(64)};h1=${h1(secret,ts)}`,secret,now),true,'rotation: any h1 may match');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(other,ts)};h1=${h1(secret,ts)}`,secret,now),true,'old and new secret');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(other,ts)};h1=${'1'.repeat(64)}`,secret,now),false,'no h1 matches');
  assert.equal(P.verifyPaddleSignature(body,`h1=${h1(secret,ts)}`,secret,now),false,'missing timestamp');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts}`,secret,now),false,'missing h1');
  assert.equal(P.verifyPaddleSignature(body,'',secret,now),false,'empty header');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(secret,ts).toUpperCase()}`,secret,now),false,'malformed (upper-case hex)');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(secret,ts).slice(0,63)}`,secret,now),false,'malformed (short)');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(secret,ts)};`+'x'.repeat(1000),secret,now),false,'oversized header');
  assert.equal(P.verifyPaddleSignature(body,`ts=${ts};h1=${h1(secret,ts)}`,secret),false,'real clock: a 2023 timestamp is outside the window');
});

const DAY=86400000,at=new Date('2027-03-01T12:00:00Z');
test('renewal grace: 24 hours only for ACTIVE/TRIALING subscriptions set to renew; failures and cancellations get none',()=>{
  const ended=h=>new Date(at.getTime()-h*3600000);
  assert.equal(E.RENEWAL_GRACE_MS,DAY);
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:new Date(at.getTime()+DAY)}),at),true,'normal: period ahead');
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:ended(1)}),at),true,'renewal webhook 1 h late');
  assert.equal(E.isPaid(sub('DOMAIN',{status:'TRIALING',currentPeriodEnd:ended(23)}),at),true,'trial renewal 23 h late');
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:ended(24)}),at),false,'grace is bounded: 24 h');
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:ended(24*40)}),at),false,'expired long ago');
  for(const status of ['PAST_DUE','UNPAID','INCOMPLETE','CANCELED'])assert.equal(E.isPaid(sub('DOMAIN',{status,currentPeriodEnd:new Date(at.getTime()+DAY)}),at),false,status+' blocks immediately');
  assert.equal(E.isPaid(sub('DOMAIN',{status:'PAST_DUE',currentPeriodEnd:ended(1)}),at),false,'failed payment: no grace');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAtPeriodEnd:true,currentPeriodEnd:ended(1)}),at),false,'cancelling at period end: no grace');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAt:ended(1),currentPeriodEnd:ended(1)}),at),false,'scheduled cancellation: no grace');
  assert.equal(E.isPaid(sub('DOMAIN',{endedAt:ended(2),currentPeriodEnd:ended(1)}),at),false,'ended: no grace');
  // A cancellation in a later period does not remove grace for the renewal that is due now (stored rows mark any
  // scheduled cancel_at with cancelAtPeriodEnd as well), but grace never runs past the cancellation date.
  const later=h=>new Date(at.getTime()+h*3600000);
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAtPeriodEnd:true,cancelAt:later(24*60),currentPeriodEnd:ended(1)}),at),true,'cancellation months away: grace kept');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAtPeriodEnd:true,cancelAt:ended(1),currentPeriodEnd:ended(1)}),at),false,'cancellation at this period end: none');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAt:ended(3),currentPeriodEnd:ended(1)}),at),false,'cancellation inside this period: none');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAt:ended(0.5),currentPeriodEnd:ended(1)}),at),false,'grace capped at the cancellation date');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAt:later(2),currentPeriodEnd:ended(1)}),at),true,'cancellation just after the period: grace until it');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAt:later(48),currentPeriodEnd:ended(25)}),at),false,'still bounded to 24 h');
});

const A=require('../dist/billing/activation.js');
const READY={BILLING_ENABLED:'true',PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:SBX,PADDLE_CLIENT_TOKEN:'test_'+'c'.repeat(27),PADDLE_WEBHOOK_SECRET:'pdl_ntfset_'+'w'.repeat(26),APP_PUBLIC_URL:'https://app.example.test',PADDLE_PRICE_GOOGLE:'pri_'+'1'.repeat(26),PADDLE_PRICE_DOMAIN:'pri_'+'2'.repeat(26),PADDLE_PRICE_COMPANY_STANDARD:'pri_'+'4'.repeat(26),PADDLE_PRICE_COMPANY_UNLIMITED:'pri_'+'5'.repeat(26),DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'1000',COMPANY_DAILY_SEND_LIMIT:'100',COMPANY_MONTHLY_SEND_LIMIT:'1000'};
test('activation switch: off and incomplete states block; only a complete configuration with the switch on is ACTIVE',()=>{
  assert.deepEqual(A.activationState({}),{activated:false,configComplete:false,state:'NOT_ACTIVATED',blockCode:'BILLING_NOT_ACTIVATED'});
  assert.equal(A.activationState(READY).state,'NOT_ACTIVATED','complete configuration alone does not activate');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'yes'}).state,'NOT_ACTIVATED','only "true" activates');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true'}).state,'ACTIVE');
  for(const k of Object.keys(READY)){const env={...READY,BILLING_SENDING_ACTIVATED:'true'};delete env[k];assert.equal(A.activationState(env).blockCode,'BILLING_ACTIVATION_INCOMPLETE',k);}
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true',MANAGED_SENDING_ENABLED:'true'}).blockCode,null,'an incomplete Managed Sending setup only keeps Managed off; other sending stays active');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true',PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,PADDLE_CLIENT_TOKEN:'live_'+'c'.repeat(27)}).blockCode,'BILLING_ACTIVATION_INCOMPLETE','production without approval');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true',BILLING_LIVE_MODE:'true'}).blockCode,'BILLING_ACTIVATION_INCOMPLETE','sandbox with live mode on');
  assert.ok(!JSON.stringify(A.activationConfig(READY)).includes(SBX)&&!JSON.stringify(A.activationConfig(READY)).includes(READY.PADDLE_WEBHOOK_SECRET),'no secret in the report');
  // The readiness check confirms the development-only override is not in effect.
  const dev=A.activationConfig({...READY,BILLING_ENFORCEMENT:'off'});assert.equal(dev.complete,false);assert.equal(dev.checks.find(c=>/development override/.test(c.name)).ok,false);
  assert.equal(A.activationConfig({...READY,BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'production'}).checks.find(c=>/development override/.test(c.name)).ok,true,'refused on Railway, so enforcement is in effect');
});

test('dispatch check: no switch state allows legacy or subscription-free sending; capture is never blocked',async()=>{
  const saved={...process.env};
  const tx=({binding=null,subs=[],kind='INDIVIDUAL'}={})=>({managedSendingDomain:{findFirst:async()=>binding},managedSenderIdentity:{findFirst:async()=>null},subscription:{findMany:async()=>subs},companyEntitlementGrant:{findFirst:async()=>null},workspace:{findUnique:async()=>({kind})},sendRateBucket:{findUnique:async()=>null}});
  const job=mode=>({workspaceId:'w',mode,relayId:'r',relay:{mode}});
  const paid=[sub('DOMAIN',{provider:'PADDLE',currentPeriodEnd:new Date(Date.now()+DAY)})];
  try{
    for(const k of Object.keys(process.env))if(/^(BILLING_|STRIPE_|PADDLE_|DOMAIN_|COMPANY_|MANAGED_|RAILWAY_|NODE_ENV|APP_PUBLIC_URL)/.test(k))delete process.env[k];
    Object.assign(process.env,READY);
    const states=[{},{BILLING_SENDING_ACTIVATED:'true'},{BILLING_SENDING_ACTIVATED:'true',PADDLE_WEBHOOK_SECRET:''}];
    for(const extra of states){
      Object.assign(process.env,extra);
      const t=JSON.stringify(extra);
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('SMTP'))).errors,['LEGACY_CONNECTION_RETIRED'],t);
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('RESEND'))).errors,['LEGACY_CONNECTION_RETIRED'],t+' own key');
      assert.ok((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'}}),job('RESEND'))).errors.length,t+' domain without plan');
      assert.ok((await E.billingDispatchCheck(tx(),job('GMAIL'))).errors.length,t+' google without plan');
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('CAPTURE'))).errors,[],t+' capture');
    }
    delete process.env.BILLING_SENDING_ACTIVATED;process.env.PADDLE_WEBHOOK_SECRET=READY.PADDLE_WEBHOOK_SECRET;
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_NOT_ACTIVATED'],'a paid plan cannot send before activation');
    process.env.BILLING_SENDING_ACTIVATED='true';process.env.PADDLE_WEBHOOK_SECRET='';
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_ACTIVATION_INCOMPLETE']);
    process.env.PADDLE_WEBHOOK_SECRET=READY.PADDLE_WEBHOOK_SECRET;
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,[],'activated + paid Domain');
    assert.deepEqual((await E.billingDispatchCheck(tx({subs:paid}),job('GMAIL'))).errors,[],'Google included with Domain');
    assert.deepEqual((await E.billingDispatchCheck(tx(),job('GMAIL'))).errors,['GOOGLE_SENDING_SUBSCRIPTION_REQUIRED']);
    // The development-only override is refused on Railway, so it cannot open any of this there.
    Object.assign(process.env,{BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'staging'});delete process.env.BILLING_SENDING_ACTIVATED;
    assert.deepEqual((await E.billingDispatchCheck(tx(),job('SMTP'))).errors,['LEGACY_CONNECTION_RETIRED']);
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_NOT_ACTIVATED']);
  }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});
test('public checkout: open to every customer once configured, independent of activation and of any user list; test and live never mix',async()=>{
  const U='5a5a5a5a-1111-4222-8333-944455556666';
  assert.equal(typeof A.onSaleFor,'undefined','no per-user sale gate');assert.equal(typeof A.billingPilotUser,'undefined');assert.equal(typeof A.billingPilotWorkspace,'undefined');
  assert.equal(A.checkoutOpen(READY),true,'complete configuration: on sale to everyone, activation off');
  assert.equal(A.activationState(READY).blockCode,'BILLING_NOT_ACTIVATED','sending stays blocked while checkout is open');
  assert.equal(A.checkoutOpen({...READY,BILLING_SENDING_ACTIVATED:'true'}),true);
  // A pilot list or a staff list never changes who may buy.
  assert.equal(A.checkoutOpen({...READY,BILLING_PILOT_USER_IDS:U}),true);assert.equal(A.checkoutOpen({...READY,PLATFORM_ADMIN_USER_IDS:U}),true);
  assert.equal(A.checkoutOpen({...READY,BILLING_ENABLED:'',BILLING_PILOT_USER_IDS:U,PLATFORM_ADMIN_USER_IDS:U}),false,'no list opens an unconfigured checkout');
  for(const bad of [{BILLING_ENABLED:''},{PADDLE_ENVIRONMENT:'production'},{PADDLE_API_KEY:LIVEKEY},{PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,PADDLE_CLIENT_TOKEN:'live_'+'c'.repeat(27)},{BILLING_LIVE_MODE:'true'},{PADDLE_API_KEY:''},{PADDLE_ENVIRONMENT:''},{PADDLE_API_KEY:'sk_test_abcdefghijkl'},{PADDLE_CLIENT_TOKEN:''},{PADDLE_CLIENT_TOKEN:'live_'+'c'.repeat(27)},{PADDLE_WEBHOOK_SECRET:''},{PADDLE_WEBHOOK_SECRET:'whsec_'+'w'.repeat(26)},{APP_PUBLIC_URL:'http://app.example.test'},{PADDLE_PRICE_GOOGLE:''},{PADDLE_PRICE_DOMAIN:''},{PADDLE_PRICE_DOMAIN:'price_qadomain01'},{PADDLE_PRICE_COMPANY_STANDARD:''},{PADDLE_PRICE_COMPANY_UNLIMITED:''},{DOMAIN_DAILY_SEND_LIMIT:''},{COMPANY_MONTHLY_SEND_LIMIT:''}])
    assert.equal(A.checkoutOpen({...READY,...bad}),false,JSON.stringify(bad));
  assert.equal(A.checkoutOpen(Object.fromEntries(Object.entries(READY).concat([['PADDLE_PRICE_MANAGED','']]))),true,'Managed price not required');
  assert.equal(A.checkoutOpen({...READY,MANAGED_SENDING_ENABLED:'true'}),true,'a half-configured Managed Sending never closes checkout for the other plans');
  const LIVE={PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:LIVEKEY,PADDLE_CLIENT_TOKEN:'live_'+'c'.repeat(27),BILLING_LIVE_MODE:'true'};
  assert.equal(A.checkoutOpen({...READY,...LIVE}),true,'production only when explicitly approved');
  assert.equal(A.checkoutOpen({...READY,...LIVE,BILLING_LIVE_MODE:''}),false,'production without approval');
  // Sandbox subscriptions: counted only while billing runs in the Paddle sandbox, for every customer alike; never in production or with no setup.
  // Only Paddle rows count: rows left from the retired Stripe integration never grant access.
  const test={id:'t',livemode:false,provider:'PADDLE'},live={id:'l',livemode:true,provider:'PADDLE'},oldTest={id:'st',livemode:false,provider:'STRIPE'},oldLive={id:'sl',livemode:true,provider:'STRIPE'},none={id:'n',livemode:true};
  const ids=rows=>rows.map(r=>r.id);
  assert.equal(E.testModeBilling(READY),true);
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],READY)),['t','l'],'sandbox: sandbox rows count');
  assert.deepEqual(ids(E.honouredSubscriptions([oldTest,oldLive,none,test,live],READY)),['t','l'],'Stripe rows and rows without a provider never count');
  assert.deepEqual(ids(E.honouredSubscriptions([oldTest,oldLive,test,live],{...READY,...LIVE})),['l'],'production: Stripe live rows still never count');
  assert.deepEqual(ids(E.honouredSubscriptions([oldTest,oldLive,test],{...READY,BILLING_ENFORCEMENT:'off'})),['st','sl','t'],'development override: every row (no enforcement)');
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],{...READY,BILLING_LIVE_MODE:'true'})),['l'],'sandbox with live mode on: sandbox rows ignored');
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],{...READY,...LIVE})),['l'],'production: no sandbox row counts');
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],{...READY,...LIVE,BILLING_LIVE_MODE:''})),['l'],'unapproved production: no sandbox row counts');
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],{...READY,PADDLE_API_KEY:''})),['l'],'no key: no sandbox row counts');
  assert.equal(E.testPurchaseHonoured(READY),true);
  assert.equal(E.testPurchaseHonoured({...READY,PADDLE_API_KEY:''}),false);
  // Go-live: billing activated on approved Paddle production. Sandbox rows and sandbox purchases never count for anyone.
  const GOLIVE={...READY,...LIVE,BILLING_SENDING_ACTIVATED:'true'};
  assert.deepEqual(ids(E.honouredSubscriptions([test,live],GOLIVE)),['l'],'activated live: only live rows');
  assert.equal(E.testPurchaseHonoured(GOLIVE),false,'activated live: a test purchase makes nobody Owner');
});
