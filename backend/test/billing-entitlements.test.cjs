const {test}=require('node:test'),assert=require('node:assert/strict');
const E=require('../dist/billing/entitlements.js'),C=require('../dist/billing/catalog.js'),S=require('../dist/billing/stripe-client.js'),B=require('../dist/billing/billing.service.js');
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
  const tx=binding=>({managedSendingDomain:{findFirst:async()=>binding}});
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'GMAIL',relayId:'r',relay:{mode:'GMAIL'}}),'GOOGLE');
  assert.equal(await E.jobSendingMethod(tx({phase:'ACTIVE'}),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'DOMAIN');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'LEGACY','own Resend key');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'SMTP',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'CAPTURE',relayId:'r',relay:{mode:'CAPTURE'}}),null);
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY','a relay changed under a frozen job');
});
test('catalogue: prices come only from env price IDs; unknown or ambiguous prices map to nothing',()=>{
  const env={STRIPE_PRICE_GOOGLE:'price_google123',STRIPE_PRICE_DOMAIN:'price_domain123',STRIPE_PRICE_COMPANY_STANDARD:'price_same999',STRIPE_PRICE_COMPANY_UNLIMITED:'price_same999'};
  assert.equal(C.productForPrice('price_google123',env),'GOOGLE');
  assert.equal(C.productForPrice('price_other123',env),null);
  assert.equal(C.productForPrice('price_same999',env),null,'two products sharing a price grant nothing');
  assert.equal(C.priceId('DOMAIN',{STRIPE_PRICE_DOMAIN:'not-a-price'}),null);
  assert.deepEqual(Object.values(C.PLANS).map(p=>p.expectedMonthlyCents),[1000,2000,3000,5000,10000]);
  assert.equal(C.PLANS.MANAGED.unavailable,true,'Managed Sending cannot be bought until PR3');
});
test('sending caps are never invented: unset or invalid caps are reported unconfigured',()=>{
  assert.equal(C.sendingCaps('DOMAIN',{}).configured,false);
  assert.equal(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100'}).configured,false);
  assert.deepEqual(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'2000'}).daily,100);
  for(const bad of ['0','-1','1.5','abc',' '])assert.equal(C.configuredLimit('X',{X:bad}),null,bad);
});
test('Stripe keys: only test mode is used unless live mode is explicitly allowed',()=>{
  assert.equal(S.stripeKeyMode({}),'MISSING');
  assert.equal(S.stripeKeyMode({STRIPE_SECRET_KEY:'sk_test_abcdefghijkl'}),'TEST');
  assert.equal(S.stripeKeyMode({STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'}),'LIVE');
  assert.equal(S.createStripe({STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'}),null,'live key refused without approval');
  assert.ok(S.createStripe({STRIPE_SECRET_KEY:'sk_test_abcdefghijkl'}));
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'http://evil.example'}),null);
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'https://app.example.com/'}),'https://app.example.com');
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'http://127.0.0.1:3000',NODE_ENV:'production'}),null);
});
test('Stripe status mapping: only active and trialing are paid statuses',()=>{
  const m={active:'ACTIVE',trialing:'TRIALING',past_due:'PAST_DUE',unpaid:'UNPAID',paused:'UNPAID',canceled:'CANCELED',incomplete_expired:'CANCELED',incomplete:'INCOMPLETE',something_new:'INCOMPLETE'};
  for(const [k,v] of Object.entries(m))assert.equal(B.mapStatus(k),v,k);
});
test('webhook signatures: valid accepted, tampered or wrong-secret rejected',()=>{
  const Stripe=require('stripe');const s=new (Stripe.default||Stripe)('sk_test_x');const secret='whsec_'+Buffer.from('a'.repeat(32)).toString('base64');
  const payload=JSON.stringify({id:'evt_1',object:'event',type:'invoice.paid',data:{object:{}}});
  const header=s.webhooks.generateTestHeaderString({payload,secret});
  assert.equal(S.verifyWebhook(Buffer.from(payload),header,secret).id,'evt_1');
  assert.throws(()=>S.verifyWebhook(Buffer.from(payload.replace('evt_1','evt_2')),header,secret));
  assert.throws(()=>S.verifyWebhook(Buffer.from(payload),header,'whsec_'+Buffer.from('b'.repeat(32)).toString('base64')));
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
const READY={BILLING_ENABLED:'true',STRIPE_SECRET_KEY:'sk_test_abcdefghijkl',STRIPE_WEBHOOK_SECRET:'whsec_'+Buffer.alloc(32,1).toString('base64'),APP_PUBLIC_URL:'https://app.example.test',STRIPE_PRICE_GOOGLE:'price_qaGoogle00000001',STRIPE_PRICE_DOMAIN:'price_qaDomain00000001',STRIPE_PRICE_COMPANY_STANDARD:'price_qaCompanyStd0001',STRIPE_PRICE_COMPANY_UNLIMITED:'price_qaCompanyUnl0001',DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'1000',COMPANY_DAILY_SEND_LIMIT:'100',COMPANY_MONTHLY_SEND_LIMIT:'1000'};
test('activation switch: off and incomplete states block; only a complete configuration with the switch on is ACTIVE',()=>{
  assert.deepEqual(A.activationState({}),{activated:false,configComplete:false,state:'NOT_ACTIVATED',blockCode:'BILLING_NOT_ACTIVATED'});
  assert.equal(A.activationState(READY).state,'NOT_ACTIVATED','complete configuration alone does not activate');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'yes'}).state,'NOT_ACTIVATED','only "true" activates');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true'}).state,'ACTIVE');
  for(const k of Object.keys(READY)){const env={...READY,BILLING_SENDING_ACTIVATED:'true'};delete env[k];assert.equal(A.activationState(env).blockCode,'BILLING_ACTIVATION_INCOMPLETE',k);}
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true',MANAGED_SENDING_ENABLED:'true'}).blockCode,'BILLING_ACTIVATION_INCOMPLETE','Managed must stay off');
  assert.equal(A.activationState({...READY,BILLING_SENDING_ACTIVATED:'true',STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'}).blockCode,'BILLING_ACTIVATION_INCOMPLETE','live key without approval');
  assert.ok(!JSON.stringify(A.activationConfig(READY)).includes('sk_test_abcdefghijkl'),'no secret in the report');
  // The readiness check confirms the development-only override is not in effect.
  const dev=A.activationConfig({...READY,BILLING_ENFORCEMENT:'off'});assert.equal(dev.complete,false);assert.equal(dev.checks.find(c=>/development override/.test(c.name)).ok,false);
  assert.equal(A.activationConfig({...READY,BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'production'}).checks.find(c=>/development override/.test(c.name)).ok,true,'refused on Railway, so enforcement is in effect');
});

test('dispatch check: no switch state allows legacy or subscription-free sending; capture is never blocked',async()=>{
  const saved={...process.env};
  const tx=({binding=null,subs=[],kind='INDIVIDUAL'}={})=>({managedSendingDomain:{findFirst:async()=>binding},subscription:{findMany:async()=>subs},companyEntitlementGrant:{findFirst:async()=>null},workspace:{findUnique:async()=>({kind})},sendRateBucket:{findUnique:async()=>null}});
  const job=mode=>({workspaceId:'w',mode,relayId:'r',relay:{mode}});
  const paid=[sub('DOMAIN',{currentPeriodEnd:new Date(Date.now()+DAY)})];
  try{
    for(const k of Object.keys(process.env))if(/^(BILLING_|STRIPE_|DOMAIN_|COMPANY_|MANAGED_|RAILWAY_|NODE_ENV|APP_PUBLIC_URL)/.test(k))delete process.env[k];
    Object.assign(process.env,READY);
    const states=[{},{BILLING_SENDING_ACTIVATED:'true'},{BILLING_SENDING_ACTIVATED:'true',STRIPE_WEBHOOK_SECRET:''}];
    for(const extra of states){
      Object.assign(process.env,extra);
      const t=JSON.stringify(extra);
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('SMTP'))).errors,['LEGACY_CONNECTION_RETIRED'],t);
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('RESEND'))).errors,['LEGACY_CONNECTION_RETIRED'],t+' own key');
      assert.ok((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'}}),job('RESEND'))).errors.length,t+' domain without plan');
      assert.ok((await E.billingDispatchCheck(tx(),job('GMAIL'))).errors.length,t+' google without plan');
      assert.deepEqual((await E.billingDispatchCheck(tx(),job('CAPTURE'))).errors,[],t+' capture');
    }
    delete process.env.BILLING_SENDING_ACTIVATED;process.env.STRIPE_WEBHOOK_SECRET=READY.STRIPE_WEBHOOK_SECRET;
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_NOT_ACTIVATED'],'a paid plan cannot send before activation');
    process.env.BILLING_SENDING_ACTIVATED='true';process.env.STRIPE_WEBHOOK_SECRET='';
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_ACTIVATION_INCOMPLETE']);
    process.env.STRIPE_WEBHOOK_SECRET=READY.STRIPE_WEBHOOK_SECRET;
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,[],'activated + paid Domain');
    assert.deepEqual((await E.billingDispatchCheck(tx({subs:paid}),job('GMAIL'))).errors,[],'Google included with Domain');
    assert.deepEqual((await E.billingDispatchCheck(tx(),job('GMAIL'))).errors,['GOOGLE_SENDING_SUBSCRIPTION_REQUIRED']);
    // The development-only override is refused on Railway, so it cannot open any of this there.
    Object.assign(process.env,{BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'staging'});delete process.env.BILLING_SENDING_ACTIVATED;
    assert.deepEqual((await E.billingDispatchCheck(tx(),job('SMTP'))).errors,['LEGACY_CONNECTION_RETIRED']);
    assert.deepEqual((await E.billingDispatchCheck(tx({binding:{phase:'ACTIVE'},subs:paid}),job('RESEND'))).errors,['BILLING_NOT_ACTIVATED']);
  }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});
test('production pilot: only listed users buy, only with a TEST key and complete configuration; test-mode subscriptions never reach ordinary customers',async()=>{
  const U='5a5a5a5a-1111-4222-8333-944455556666',V='5a5a5a5a-1111-4222-8333-944455557777',W='0b6f1c2e-1111-4222-8333-944455556666';
  const P={...READY,BILLING_PILOT_USER_IDS:' '+U.toUpperCase()+',junk;'+U+'x'};
  assert.deepEqual([...A.idList('a, '+U+'  '+V.toUpperCase()+',,')],[U,V],'UUIDs only, case-insensitive');
  assert.equal(A.onSaleFor(U,P),true);assert.equal(A.onSaleFor(V,P),false,'unlisted user');assert.equal(A.onSaleFor(null,P),false);
  assert.equal(A.onSaleFor(U,READY),false,'no list: nobody');assert.equal(A.activationState(P).blockCode,'BILLING_NOT_ACTIVATED','global state unchanged');
  for(const bad of [{STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'},{STRIPE_SECRET_KEY:'sk_live_abcdefghijkl',BILLING_LIVE_MODE:'true'},{BILLING_LIVE_MODE:'true'},{STRIPE_SECRET_KEY:''},{STRIPE_WEBHOOK_SECRET:''},{MANAGED_SENDING_ENABLED:'true'},{DOMAIN_DAILY_SEND_LIMIT:''}])
    assert.equal(A.onSaleFor(U,{...P,...bad}),false,JSON.stringify(bad));
  assert.equal(A.onSaleFor(V,{...P,BILLING_SENDING_ACTIVATED:'true'}),true,'activated: on sale to everyone');
  // A pilot workspace: every active Owner listed.
  const db=owners=>({membership:{findMany:async()=>owners.map(userId=>({userId}))}});
  assert.equal(await A.billingPilotWorkspace(db([U]),W,P),true);
  assert.equal(await A.billingPilotWorkspace(db([U,V]),W,P),false,'an Owner not listed');
  assert.equal(await A.billingPilotWorkspace(db([]),W,P),false,'no Owner (a pending company)');
  assert.equal(await A.billingPilotWorkspace(db([U]),W,{...P,STRIPE_SECRET_KEY:'sk_live_abcdefghijkl',BILLING_LIVE_MODE:'true'}),false);
  assert.equal(await A.workspaceActivationBlock(db([U]),W,P),null);assert.equal(await A.workspaceActivationBlock(db([V]),W,P),'BILLING_NOT_ACTIVATED');
  assert.equal(await A.workspaceActivationBlock(db([U]),W,{...P,STRIPE_WEBHOOK_SECRET:''}),'BILLING_NOT_ACTIVATED','incomplete configuration');
  // Test-mode subscriptions: honoured in pilot workspaces (or an activated test environment) only; never with a live key.
  const test={id:'t',livemode:false},live={id:'l',livemode:true};
  const ids=rows=>rows.map(r=>r.id);
  assert.deepEqual(ids(await E.honouredSubscriptions(db([U]),W,[test,live],P)),['t','l']);
  assert.deepEqual(ids(await E.honouredSubscriptions(db([V]),W,[test,live],P)),['l'],'ordinary customer: test row ignored');
  assert.deepEqual(ids(await E.honouredSubscriptions(db([U]),W,[test],{...P,STRIPE_SECRET_KEY:'sk_live_abcdefghijkl',BILLING_LIVE_MODE:'true'})),[],'live key: no test row counts');
  assert.deepEqual(ids(await E.honouredSubscriptions(db([U]),W,[test],{...P,STRIPE_SECRET_KEY:''})),[],'no key: no test row counts');
  assert.deepEqual(ids(await E.honouredSubscriptions(db([V]),W,[test],{...READY,BILLING_SENDING_ACTIVATED:'true'})),['t'],'activated test environment');
  assert.equal(E.testPurchaseHonoured(U,P),true);assert.equal(E.testPurchaseHonoured(V,P),false);
  assert.equal(E.testPurchaseHonoured(U,{...P,STRIPE_SECRET_KEY:'sk_live_abcdefghijkl',BILLING_LIVE_MODE:'true'}),false);
  // Go-live: billing activated with an approved live key. Test-mode rows and test purchases never count for anyone.
  const GOLIVE={...READY,STRIPE_SECRET_KEY:'sk_live_abcdefghijkl',BILLING_LIVE_MODE:'true',BILLING_SENDING_ACTIVATED:'true',BILLING_PILOT_USER_IDS:U};
  assert.deepEqual(ids(await E.honouredSubscriptions(db([U]),W,[test,live],GOLIVE)),['l'],'activated live: only live rows');
  assert.equal(E.testPurchaseHonoured(U,GOLIVE),false,'activated live: a test purchase makes nobody Owner');
});
