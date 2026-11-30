import {test,expect,type Page} from '@playwright/test';

async function fixture(page:Page,ready=false,provider='SMTP',infrastructure=false,domainEvidence?:unknown){
  const keys:string[]=[];
  const campaign={id:'qa-campaign',name:'Ramin7',subject:'Isolated campaign',preheader:'',senderName:ready?'QA sender':'',replyTo:'',senderAddressId:ready?'qa-sender':null,segmentId:'qa-segment',templateId:null,systemTemplateKey:null,verificationFilter:'',status:ready?'APPROVED':'DRAFT',version:8,updatedAt:'2026-11-19T12:00:00Z',scheduledAt:null};
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in campaign browser fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
    if(request.method()==='POST'){
      if(url.pathname==='/api/workspaces/qa/sending/relays'){const body=request.postDataJSON();expect(body.mode).toBe('RESEND');expect(body.allowedDomains).toEqual(['news.example.test']);expect(body.apiKey).toBe('re_isolated_browser_campaign_key');expect(body.providerReference).toBe('11111111-1111-4111-8111-111111111111');expect(body.webhookId).toBe('22222222-2222-4222-8222-222222222222');keys.push('resend-config');return route.fulfill({json:{id:'qa-relay',mode:'RESEND',status:'UNTESTED',hasCredentials:true}});}

      if(url.pathname==='/api/workspaces/qa/campaigns/qa-campaign/validate')return route.fulfill({json:{contentReady:true,preparationReady:false,errors:[],warnings:[],audience:{eligible:1}}});
      expect(url.pathname).toBe('/api/workspaces/qa/campaigns/qa-campaign/send');const body=request.postDataJSON();expect(body.version).toBe(8);expect(body.scheduled).toBe(false);expect(body.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);keys.push(body.idempotencyKey);return route.fulfill({status:400,json:{code:'DISPATCH_BLOCKED',message:'Dispatch blocked: RELAY_TEST_REQUIRED: Test the current connection successfully in Sending infrastructure.',errors:[{code:'RELAY_TEST_REQUIRED',message:'Test the current connection successfully in Sending infrastructure.'}]}});
    }
    expect(request.method()).toBe('GET');
    const replies:Record<string,unknown>={
      '/api/auth/me':{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}},
      '/api/auth/config':{registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false},
      '/api/workspaces':[{role:'OWNER',workspace:{id:'qa',name:'QA workspace',slug:'qa'}}],
      '/api/workspaces/qa/summary':{members:1,contacts:0,subscribed:0,unsubscribed:0,segments:1,campaigns:1,recentImports:0,recentContacts:[],recentImportJobs:[]},
      '/api/workspaces/qa/members':[{id:'qa-member',role:'OWNER',status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
      '/api/workspaces/qa/segments':[],
      '/api/workspaces/qa/contacts':{items:[],total:0},
      '/api/workspaces/qa/analytics/overview':{metrics:[],counts:{},states:{},trend:[],providers:[{id:'RESEND',submitted:1,accepted:1,delivered:0,bounced:0,complaints:0,unsubscribed:0,deliveryAvailable:true,complaintAvailable:true,bounceAvailable:true}],campaigns:[],pendingChanges:0},
      '/api/workspaces/qa/analytics/settings':{version:1},'/api/workspaces/qa/analytics/failures':{categories:[],destinations:[],suppressionAudit:[]},
      '/api/workspaces/qa/deliverability/domains':{items:[]},'/api/workspaces/qa/deliverability/diagnostics':{items:[]},'/api/workspaces/qa/deliverability/alerts':{items:[],total:0,page:1,pageSize:25},'/api/workspaces/qa/deliverability/reputation':{domains:[],reports:[],limitations:[]},
      '/api/workspaces/qa/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://campaignos.example.test'},
      '/api/workspaces/qa/sending/domains':{items:[domainEvidence||{id:'qa-domain',domain:'news.example.test',status:'VERIFIED'}]},
      '/api/workspaces/qa/sending/relays':{items:[]},'/api/workspaces/qa/sending/identities':{items:[]},'/api/workspaces/qa/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
      '/api/workspaces/qa/campaigns':{items:[campaign],total:1,counts:{[campaign.status]:1}},
      '/api/workspaces/qa/campaigns/senders':{items:[]},
      '/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
      '/api/workspaces/qa/campaigns/qa-campaign':campaign,
      '/api/workspaces/qa/campaigns/qa-campaign/history':{approvals:[],schedules:[],captures:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/audience':{matched:1,eligible:1,risky:0,unknown:0,sample:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/delivery':{jobs:[],job:null,items:[],total:0,page:1,counts:{},facts:{accepted:0,delivered:0,bounced:0,complained:0},recentEvents:[],observability:provider==='RESEND'?'Resend API acceptance is not delivery. Only verified signed Resend events confirm delivery, bounces and complaints.':'SMTP acceptance is not delivery. Configure a signed event bridge for delivery/bounce/complaint visibility.',externalEnabled:ready,connectionMode:ready?provider:null,blockers:ready?[]:['APPROVAL_REQUIRED','SENDER_CONNECTION_REQUIRED','SENDER_IDENTIFICATION_REQUIRED'],actions:{start:ready,pause:false,resume:false,cancel:false}},
    };
    // Sender access (Phase 2/3) is an optional admin panel; the dashboard tolerates its absence.
    if(/^\/api\/workspaces\/qa\/sending\/sender-grants(\/diagnostics)?$/.test(url.pathname))return route.fulfill({status:404,json:{message:'Not available in dispatch fixture'}});
    if(!(url.pathname in replies))throw Error('Unexpected campaign API fixture route: '+url.pathname);return route.fulfill({json:replies[url.pathname]});
  });
  await page.goto(infrastructure?'/#sending':'/#campaigns');if(infrastructure)return keys;await page.locator('.campaign-name').filter({hasText:'Ramin7'}).click();await page.locator('.campaign-steps button').filter({hasText:'Delivery'}).click();return keys;
}

for(const {width,theme} of [{width:1440,theme:'dark'},{width:820,theme:'light'},{width:390,theme:'dark'}]){
  test(`${width}px ${theme}: blocked draft Delivery never dispatches and keeps accepted separate from delivered`,async({page},info)=>{
    await page.setViewportSize({width,height:1000});await page.addInitScript(theme=>localStorage.setItem('campaignos-theme',theme),theme);const keys=await fixture(page);
    await expect(page.getByText('External sending disabled',{exact:true})).toBeVisible();for(const label of ['Approval required','Sender connection required','Sender identification required'])await expect(page.getByText(label,{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Send approved campaign'})).toHaveCount(0);expect(keys).toHaveLength(0);await expect(page.locator('.sending-metrics')).toContainText('Confirmed delivered');await expect(page.locator('.sending-metrics strong')).toHaveText(['0','0','0','0','0','0']);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);await page.screenshot({path:info.outputPath('delivery.png'),fullPage:true});
  });
}
test('dispatch displays actionable backend rejection and preserves its idempotency key across retries',async({page})=>{
  const keys=await fixture(page,true);await page.getByRole('button',{name:'Send approved campaign',exact:true}).click();const confirm=page.getByRole('button',{name:'Confirm dispatch',exact:true});await confirm.click();await expect(page.getByRole('dialog').getByText(/Dispatch blocked: RELAY_TEST_REQUIRED/)).toBeVisible();await confirm.click();await expect.poll(()=>keys.length).toBe(2);expect(keys[0]).toBe(keys[1]);
});

test('Resend HTTPS readiness preserves provider acceptance versus signed delivery and safe dispatch retries',async({page})=>{
 const keys=await fixture(page,true,'RESEND');await expect(page.getByText('Resend HTTPS configured',{exact:true})).toBeVisible();await expect(page.getByText('Resend API acceptance is not delivery.',{exact:false})).toBeVisible();await expect(page.locator('.sending-metrics strong')).toHaveText(['0','0','0','0','0','0']);await page.getByRole('button',{name:'Send approved campaign',exact:true}).click();await page.getByRole('button',{name:'Confirm dispatch',exact:true}).click();await expect(page.getByRole('dialog').getByText(/Dispatch blocked: RELAY_TEST_REQUIRED/)).toBeVisible();expect(keys).toHaveLength(1);
});

for(const width of [1440,820,390])test(width+'px Resend connection form uses encrypted workspace configuration without a send',async({page})=>{
 await page.setViewportSize({width,height:1000});const actions=await fixture(page,false,'RESEND',true);await page.getByRole('tab',{name:'Connections',exact:true}).click();await page.getByRole('button',{name:'Add connection',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Connection mode',{exact:true}).selectOption('RESEND');await expect(dialog.getByLabel('SMTP hostname')).toHaveCount(0);await dialog.getByLabel('Connection name',{exact:true}).fill('Isolated Resend');await dialog.locator('input[name="apiKey"]').fill('re_isolated_browser_campaign_key');await dialog.locator('input[name="allowedDomains"]').fill('news.example.test');await dialog.locator('input[name="providerReference"]').fill('11111111-1111-4111-8111-111111111111');await dialog.getByText('Delivery event configuration',{exact:true}).click();await dialog.locator('input[name="webhookId"]').fill('22222222-2222-4222-8222-222222222222');await dialog.locator('input[name="webhookSecret"]').fill('whsec_abcdefghijklmnopqrstuvwxyz0123456789abcdef');await expect(dialog.getByLabel('Event provider')).toHaveValue('resend');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await dialog.getByRole('button',{name:'Save configuration',exact:true}).click();await expect(dialog).toHaveCount(0);expect(actions).toEqual(['resend-config']);
});

test('analytics provider filter and delivery evidence label Resend HTTPS accurately',async({page})=>{await fixture(page,false,'RESEND',true);await page.getByRole('button',{name:'Analytics',exact:true}).click();await page.getByLabel('Analytics provider').selectOption('RESEND');await expect(page.getByLabel('Analytics provider')).toHaveValue('RESEND');await page.getByRole('button',{name:'Deliverability center',exact:true}).click();const table=page.getByRole('table',{name:'Provider operational indicators'});await expect(table.getByRole('cell',{name:'Resend HTTPS',exact:true})).toBeVisible();await expect(table.getByRole('cell',{name:'Local capture',exact:true})).toHaveCount(0)});

test('Resend job and acceptance labels never imply SMTP or confirmed delivery',async({page})=>{
 await fixture(page,true,'RESEND');
 await page.route(/\/api\/workspaces\/qa\/campaigns\/qa-campaign\/delivery(?:\?.*)?$/,route=>route.fulfill({json:{jobs:[],job:{id:'qa-job',state:'COMPLETED',mode:'RESEND',reason:null,total:1,processed:1,dueAt:'2026-11-20T00:00:00Z'},items:[],total:0,page:1,counts:{ACCEPTED_BY_PROVIDER:1},facts:{accepted:1,delivered:0,bounced:0,complained:0},recentEvents:[],observability:'Resend API acceptance is not delivery.',externalEnabled:true,connectionMode:'RESEND',blockers:[],actions:{start:false,pause:false,resume:false,cancel:false}}}));
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Resend HTTPS submission tracking',{exact:true})).toBeVisible();
 await expect(page.getByText('Accepted by Resend API',{exact:true})).toBeVisible();
 await expect(page.getByText('Authenticated SMTP',{exact:true})).toHaveCount(0);
 await expect(page.locator('.sending-metrics strong')).toHaveText(['0','1','0','0','0','0']);
});

for(const width of [1440,820,390])test(width+'px guided domain onboarding never asks customers for provider secrets or bypasses a sending hold',async({page},info)=>{
 await page.setViewportSize({width,height:1000});await page.addInitScript(theme=>localStorage.setItem('campaignos-theme',theme),width===820?'light':'dark');await page.clock.install();await fixture(page,false,'RESEND',true);let checks=0,emails=0;
 let current:any={id:'qa-domain',domain:'news.example.test',state:'SETUP_REQUIRED',phase:'OWNERSHIP_REQUIRED',lastError:null,provider:{id:'other',name:'Your DNS provider',url:null,automaticAvailable:false},records:[{type:'TXT',name:'_campaignos.news.example.test',value:'campaignos-domain-verification=public-fixture',priority:null,status:'pending',purpose:'Domain ownership'}],relayId:null,connectionStatus:null,senders:[],suggestedFrom:'hello@news.example.test',blocked:['Sending is safely suspended. Setup checks do not send email.'],confirmationAvailable:false,setupComplete:false,campaignApprovalRequired:true,message:'Each campaign still requires approval and consenting recipients.'};
 await page.route('**/api/workspaces/qa/sending/onboarding**',async route=>{const r=route.request(),u=new URL(r.url());if(u.pathname.endsWith('/check')){expect(r.method()).toBe('POST');expect(r.postDataJSON()).toEqual({});checks++;current={...current,ownershipVerified:checks!==1,phase:checks===1?'DNS_REQUIRED':'ACTIVE',state:checks===1?'DNS_CHECKING':'SENDER_SETUP_REQUIRED',relayId:checks===1?null:'qa-relay',connectionStatus:checks===1?null:'CONNECTED',records:[current.records[0],{type:'TXT',name:'resend._domainkey',value:'published-provider-public-key',priority:null,status:checks===1?'pending':'verified',purpose:'DKIM'}]};return route.fulfill({json:current})}if(r.method()==='POST'){expect(r.postDataJSON()).toEqual({domain:'news.example.test'});return route.fulfill({json:current})}return route.fulfill({json:u.pathname.endsWith('/onboarding')?{available:true,automaticAvailable:false,method:'GUIDED'}:current})});
 await page.route('**/api/workspaces/qa/sending/identities',async route=>{if(route.request().method()==='GET')return route.fulfill({json:{items:[]}});const b=route.request().postDataJSON();expect(b).toEqual({email:'hello@news.example.test',displayName:'QA business',postalAddress:'Test street, Test city, Test country',sendingDomainId:'qa-domain',relayId:'qa-relay'});current={...current,senders:[{id:'qa-sender',email:b.email,verificationStatus:'PENDING'}]};return route.fulfill({json:current.senders[0]})});
 await page.route('**/api/workspaces/qa/sending/identities/*/verify',async()=>{emails++;throw Error('A sending hold must prevent this action')});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();await expect(dialog.getByRole('heading',{name:'Set up with guided instructions'})).toBeVisible();await expect(dialog.locator('input[type="password"]')).toHaveCount(0);await expect(dialog.getByRole('button',{name:'Connect automatically'})).toHaveCount(0);await expect(dialog).toContainText('could not identify your DNS provider');await expect(dialog.getByRole('region',{name:'Required domain records'})).toContainText('Domain ownership');await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{(window as any).__copiedDns=value}}}));await dialog.getByRole('button',{name:'Copy record 1 value',exact:true}).click();await expect(dialog.getByText('Copied Value 1.',{exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as any).__copiedDns)).toBe('campaignos-domain-verification=public-fixture');await dialog.getByRole('button',{name:'Check status',exact:true}).click();await expect(dialog).toContainText('DKIM');await page.clock.fastForward(16000);await dialog.getByRole('button',{name:'Check status',exact:true}).click();await dialog.getByLabel('Sender name',{exact:true}).fill('QA business');await dialog.getByLabel('Business postal address',{exact:true}).fill('Test street, Test city, Test country');await dialog.getByRole('button',{name:'Save sender address',exact:true}).click();await expect(dialog.getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();expect(emails).toBe(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(width===820?'light':'dark');await page.screenshot({path:info.outputPath('domain-onboarding.png'),fullPage:true});await dialog.getByRole('heading',{name:'Set up your sending domain',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath('domain-onboarding-top.png')});
});

async function openSenderStep(page:Page,status:any){
 await page.route('**/api/workspaces/qa/sending/onboarding**',async route=>{const r=route.request(),u=new URL(r.url());if(u.pathname.endsWith('/onboarding')&&r.method()==='GET')return route.fulfill({json:{available:true,automaticAvailable:false,method:'GUIDED'}});return route.fulfill({json:status()})});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();return dialog;
}
const activeStatus=(over:any={})=>({id:'qa-domain',domain:'news.example.test',ownershipVerified:true,state:'SENDER_SETUP_REQUIRED',phase:'ACTIVE',lastError:null,provider:{id:'other',name:'Your DNS provider',url:null,automaticAvailable:false},records:[],relayId:'qa-relay',connectionStatus:'CONNECTED',senders:[],otherSenders:[],suggestedFrom:'hello@news.example.test',blocked:['Sending is safely suspended. Setup checks do not send email.'],confirmationAvailable:false,setupComplete:false,campaignApprovalRequired:true,message:'Complete the steps below.',...over});

test('sender step is not actionable while domain ownership is not currently verified',async({page})=>{
 await fixture(page,false,'RESEND',true);let posts=0;await page.route('**/api/workspaces/qa/sending/identities',route=>{if(route.request().method()==='GET')return route.fulfill({json:{items:[]}});posts++;return route.fulfill({status:500,json:{message:'must not be called'}})});
 const dialog=await openSenderStep(page,()=>activeStatus({ownershipVerified:false}));const step=dialog.getByRole('region',{name:'Sender setup'});
 await expect(step).toContainText('Domain ownership needs a fresh successful check');await expect(step.getByRole('button',{name:'Save sender address'})).toHaveCount(0);await expect(step.getByLabel('From email')).toHaveCount(0);expect(posts).toBe(0);
});
test('sender save errors and success are shown beside the sender form',async({page})=>{
 await fixture(page,false,'RESEND',true);let current=activeStatus(),attempt=0;
 await page.route('**/api/workspaces/qa/sending/identities',async route=>{const r=route.request();if(r.method()==='GET')return route.fulfill({json:{items:[]}});attempt++;
  if(attempt===1)return route.fulfill({status:409,json:{statusCode:409,message:'A sender identity for hello@news.example.test already exists in this workspace. Review it in Sender identities instead of creating another.'}});
  current=activeStatus({senders:[{id:'qa-sender',email:'team@news.example.test',verificationStatus:'PENDING'}]});return route.fulfill({json:current.senders[0]})});
 const dialog=await openSenderStep(page,()=>current);const step=dialog.getByRole('region',{name:'Sender setup'});
 await step.getByLabel('Sender name',{exact:true}).fill('QA business');await step.getByLabel('Business postal address',{exact:true}).fill('Test street, Test city, Test country');await step.getByRole('button',{name:'Save sender address',exact:true}).click();
 const alert=step.getByRole('alert');await expect(alert).toContainText('already exists in this workspace');await expect(alert).toBeInViewport();await expect(dialog.getByRole('alert')).toHaveCount(1);
 await step.getByLabel('From email',{exact:true}).fill('team@news.example.test');await step.getByRole('button',{name:'Save sender address',exact:true}).click();
 await expect(step.getByRole('status')).toContainText('Sender saved');await expect(dialog.getByRole('alert')).toHaveCount(0);await expect(step.getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();
});
test('onboarding recognizes an existing sender identity instead of inviting a duplicate',async({page})=>{
 await fixture(page,false,'RESEND',true);
 const linked=await openSenderStep(page,()=>activeStatus({senders:[{id:'qa-sender',email:'eshah@news.example.test',verificationStatus:'PENDING'}]}));const step=linked.getByRole('region',{name:'Sender setup'});
 await expect(step).toContainText('eshah@news.example.test');await expect(step.getByRole('button',{name:'Save sender address'})).toHaveCount(0);await expect(step.getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();
});
test('onboarding explains a same-domain identity linked elsewhere or disabled',async({page})=>{
 await fixture(page,false,'RESEND',true);
 const dialog=await openSenderStep(page,()=>activeStatus({otherSenders:[{id:'s1',email:'eshah@news.example.test',verificationStatus:'PENDING',disabled:false},{id:'s2',email:'old@news.example.test',verificationStatus:'PENDING',disabled:true}]}));const step=dialog.getByRole('region',{name:'Sender setup'});
 await expect(step.getByRole('note')).toContainText('eshah@news.example.test: linked to a different connection');await expect(step.getByRole('note')).toContainText('old@news.example.test: disabled');
});

test('guided domain setup fails closed when administrator configuration is unavailable',async({page})=>{await fixture(page,false,'RESEND',true);await page.route('**/api/workspaces/qa/sending/onboarding',route=>route.fulfill({json:{available:false}}));await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog).toContainText('administrator must configure managed sending');await expect(dialog.getByLabel('Business domain')).toHaveCount(0);await expect(dialog.getByRole('button',{name:'Continue with guided setup'})).toHaveCount(0)});

for(const width of [1440,820,390]){
 test(`${width}px provider-aware CNAME evidence never claims SPF PASS or campaign readiness`,async({page},info)=>{
  await page.setViewportSize({width,height:1000});await fixture(page,false,'RESEND',true,{id:'qa-domain',domain:'news.example.test',status:'VERIFIED',spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',dnsEvidence:{dmarcPolicy:{domain:'example.test',policy:'reject',inherited:true,spfAlignment:'s',dkimAlignment:'r'}},authentication:{connections:[{relayId:'qa-relay',provider:'RESEND',status:'AUTHENTICATION_CONFIGURED',providerVerification:'VERIFIED',authentication:'CONFIGURED',message:'Resend checks its own sending records. Missing SPF TXT at the From domain alone does not block this provider.',providerRecords:[{purpose:'SPF',type:'CNAME',name:'mail',status:'verified'}],campaignReadiness:'Check the selected campaign Delivery step for mailbox, approval, consent, suspension and quota requirements.'}]}});
  const evidence=page.getByLabel('Domain authentication evidence');await expect(evidence).toContainText('Ownership verified');await expect(evidence).toContainText('Provider verification: verified');await expect(evidence).toContainText('SPF CNAME at mail: verified');await expect(evidence).toContainText('(inherited)');await expect(evidence).toContainText('Message alignment: not evaluated');await expect(evidence).not.toContainText('SPF PASS');await expect(evidence).not.toContainText('Ready to send');await expect(evidence).toContainText('Do not add a second SPF record');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await page.screenshot({path:info.outputPath('provider-evidence.png'),fullPage:true});
 });
}

const identity=(over:any={})=>({id:'qa-identity',email:'hello@news.example.test',displayName:'QA sender',verificationStatus:'PENDING',disabledAt:null,replyTo:'',postalAddress:'Test business address',version:1,relay:{id:'qa-relay',label:'news.example.test managed sending',mode:'RESEND',version:1},confirmation:{available:true,reason:null},...over});
async function openIdentities(page:Page,items:any[]){await page.route('**/api/workspaces/qa/sending/identities',route=>route.fulfill({json:{items}}));await page.getByRole('tab',{name:'Sender identities',exact:true}).click();return page.locator('article').filter({hasText:'hello@news.example.test'});}

test('mailbox confirmation is disabled with an explanation when the server reports it unavailable',async({page})=>{
 await fixture(page,false,'RESEND',true);let requests=0;await page.route('**/api/workspaces/qa/sending/identities/*/verify',route=>{requests++;return route.fulfill({status:500,json:{message:'must not be called'}})});
 const card=await openIdentities(page,[identity({confirmation:{available:false,reason:'Campaign sending is suspended, and mailbox confirmation during the suspension has not been enabled by the platform administrator.'}})]);
 const button=card.getByRole('button',{name:'Send mailbox confirmation'});await expect(button).toBeDisabled();
 await expect(card).toContainText('Mailbox confirmation is unavailable: Campaign sending is suspended');await expect(button).toHaveAttribute('aria-describedby','confirm-reason-qa-identity');expect(requests).toBe(0);
});

test('mailbox confirmation errors and success are shown inside the identity card',async({page})=>{
 await fixture(page,false,'RESEND',true);let attempt=0;
 await page.route('**/api/workspaces/qa/sending/identities/*/verify',route=>{attempt++;expect(route.request().method()).toBe('POST');return attempt===1?route.fulfill({status:400,json:{statusCode:400,message:'External sending and provider authorization must be explicitly configured'}}):route.fulfill({json:{state:'ACCEPTED_BY_PROVIDER',externallySent:true,message:'Confirmation submitted to the sender mailbox. Submission acceptance does not prove delivery.'}})});
 const card=await openIdentities(page,[identity()]);const button=card.getByRole('button',{name:'Send mailbox confirmation'});
 await button.click();const alert=card.getByRole('alert');await expect(alert).toHaveText('External sending and provider authorization must be explicitly configured');await expect(alert).toBeInViewport();await expect(page.getByRole('alert').filter({hasText:'External sending and provider authorization'})).toHaveCount(1);
 await button.click();await expect(card.getByRole('alert')).toHaveCount(0);await expect(card.getByRole('status')).toContainText('Confirmation submitted to the sender mailbox');expect(attempt).toBe(2);
});

// Scheduled dispatch: a saved schedule never sends by itself; arming is explicit and visible.
const delivery=(over:Record<string,unknown>)=>({jobs:[],job:null,items:[],total:0,page:1,counts:{},facts:{accepted:0,delivered:0,bounced:0,complained:0},recentEvents:[],observability:'Resend API acceptance is not delivery.',externalEnabled:true,connectionMode:'RESEND',blockers:[],readinessDetails:[],...over});
async function deliveryView(page:Page,data:Record<string,unknown>){await page.route(/\/api\/workspaces\/qa\/campaigns\/qa-campaign\/delivery(?:\?.*)?$/,route=>route.fulfill({json:data}));await page.getByRole('button',{name:'Refresh',exact:true}).click();}

test('saved schedule is labeled not armed and arming is an explicit, distinct action',async({page})=>{
 await fixture(page,true,'RESEND');const bodies:any[]=[];
 await page.route('**/api/workspaces/qa/campaigns/qa-campaign/send',route=>{bodies.push(route.request().postDataJSON());return route.fulfill({status:400,json:{code:'DISPATCH_BLOCKED',message:'Dispatch blocked in browser fixture',errors:[]}})});
 await deliveryView(page,delivery({deliveryState:{state:'SCHEDULE_SAVED_NOT_ARMED',label:'Schedule saved · not armed'},schedule:{scheduledAt:'2027-01-01T10:00:00Z',overdue:false},actions:{start:true,startEligible:true,pause:false,resume:false,cancel:false}}));
 await expect(page.getByRole('status').filter({hasText:'Schedule saved · not armed'})).toContainText('Nothing will be sent at the scheduled time unless you arm it');
 await expect(page.getByRole('button',{name:'Send approved campaign',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:/^Arm scheduled send for /}).click();await expect(page.getByRole('dialog')).toContainText('Arm this scheduled send?');await page.getByRole('button',{name:'Confirm arm',exact:true}).click();await expect.poll(()=>bodies.length).toBe(1);
 await page.getByRole('button',{name:'Back',exact:true}).click();await page.getByRole('button',{name:'Send now instead',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('The saved schedule is replaced by this send.');await page.getByRole('button',{name:'Confirm dispatch',exact:true}).click();await expect.poll(()=>bodies.length).toBe(2);
 expect(bodies[0].scheduled).toBe(true);expect(bodies[1].scheduled).toBe(false);expect(bodies[0].idempotencyKey).not.toBe(bodies[1].idempotencyKey);
});

test('suspension and stale DNS are shown beside visible, disabled dispatch controls',async({page})=>{
 await fixture(page,true,'RESEND');
 await deliveryView(page,delivery({deliveryState:{state:'SCHEDULE_SAVED_NOT_ARMED',label:'Schedule saved · not armed'},schedule:{scheduledAt:'2027-01-01T10:00:00Z',overdue:false},blockers:['PLATFORM_SUSPENDED','DNS_RECHECK_REQUIRED'],readinessDetails:[{code:'PLATFORM_SUSPENDED',message:'Sending is suspended platform-wide.'},{code:'DNS_RECHECK_REQUIRED',message:'Check domain DNS again; the last check is more than one hour old.'}],actions:{start:false,startEligible:true,pause:false,resume:false,cancel:false}}));
 const arm=page.getByRole('button',{name:/^Arm scheduled send for /});await expect(arm).toBeDisabled();await expect(arm).toHaveAttribute('aria-describedby','dispatch-blockers');await expect(page.getByRole('button',{name:'Send now instead',exact:true})).toBeDisabled();
 const panel=page.locator('#dispatch-blockers');await expect(panel).toContainText('Resolve before dispatch');await expect(panel).toContainText('Sending is suspended platform-wide.');await expect(panel).toContainText('more than one hour old');
});

for(const width of [1440,390])test(width+'px overdue unarmed schedule says nothing was sent and offers Reschedule or Send now',async({page})=>{
 await page.setViewportSize({width,height:1000});await fixture(page,true,'RESEND');
 await deliveryView(page,delivery({deliveryState:{state:'SCHEDULE_OVERDUE_NOT_ARMED',label:'Schedule passed · not armed · nothing sent'},schedule:{scheduledAt:'2026-11-22T16:48:00Z',overdue:true},actions:{start:true,startEligible:true,pause:false,resume:false,cancel:false}}));
 await expect(page.getByRole('alert').filter({hasText:'passed without being armed'})).toContainText('Nothing was sent.');await expect(page.getByRole('button',{name:/^Arm scheduled send/})).toHaveCount(0);await expect(page.getByRole('button',{name:'Send now',exact:true})).toBeEnabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.getByRole('button',{name:'Reschedule',exact:true}).click();await expect(page.getByRole('heading',{name:'Put a date on your idea.'})).toBeVisible();
});

test('armed, paused and completed jobs are labeled from real job state',async({page})=>{
 await fixture(page,true,'RESEND');
 for(const [state,label,job] of [['ARMED_WAITING','Armed · waiting for due time','PREPARING'],['PAUSED','Paused','PAUSED'],['COMPLETED','Completed','COMPLETED']]){
  const j={id:'qa-job',state:job,mode:'RESEND',reason:job==='PAUSED'?'PLATFORM_SUSPENDED':null,total:1,processed:job==='COMPLETED'?1:0,dueAt:'2027-01-01T10:00:00Z'};
  await deliveryView(page,delivery({deliveryState:{state,label},job:j,jobs:[j],actions:{start:false,startEligible:false,pause:job==='PREPARING',resume:false,cancel:job!=='COMPLETED'}}));
  await expect(page.getByRole('status').filter({hasText:'Delivery status'})).toContainText(label);await expect(page.locator('.sending-delivery-controls').getByRole('button',{name:/^(Send|Arm)/})).toHaveCount(0);
 }
});

test('campaign list shows the real delivery state instead of a static label',async({page})=>{
 await fixture(page,true,'RESEND');
 const item={id:'qa-campaign',name:'Ramin7',subject:'Isolated campaign',status:'SCHEDULED',version:8,createdAt:'2026-11-19T12:00:00Z',updatedAt:'2026-11-19T12:00:00Z',scheduledAt:'2026-11-22T16:48:00Z',senderName:'QA sender',delivery:{state:'SCHEDULE_OVERDUE_NOT_ARMED',label:'Schedule passed · not armed · nothing sent'}};
 await page.route(/\/api\/workspaces\/qa\/campaigns(?:\?.*)?$/,route=>route.fulfill({json:{items:[item],total:1,counts:{SCHEDULED:1}}}));await page.reload();
 await expect(page.locator('[data-delivery-state="SCHEDULE_OVERDUE_NOT_ARMED"]')).toHaveText('Schedule passed · not armed · nothing sent');await expect(page.getByText('Not sending',{exact:true})).toHaveCount(0);
});
