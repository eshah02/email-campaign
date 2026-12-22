import {test,expect,type Page} from '@playwright/test';

async function fixture(page:Page,ready=false,provider='SMTP',infrastructure=false,domainEvidence?:unknown,settingsOverride:Record<string,unknown>={}){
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
      '/api/workspaces/qa/billing/entitlements':{methods:{DOMAIN:{name:'Domain Sending',active:true,sources:[{kind:'STANDALONE',product:'DOMAIN'}]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:true,sources:[{kind:'INCLUDED',product:'DOMAIN'}]}}},'/api/workspaces/qa/deliverability/domains':{items:[]},'/api/workspaces/qa/deliverability/diagnostics':{items:[]},'/api/workspaces/qa/deliverability/alerts':{items:[],total:0,page:1,pageSize:25},'/api/workspaces/qa/deliverability/reputation':{domains:[],reports:[],limitations:[]},
      '/api/workspaces/qa/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://campaignos.example.test',...settingsOverride},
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
  await page.goto(infrastructure?'/#sending':'/#campaigns');if(infrastructure){await page.getByRole('tab',{name:'Domain Management',exact:true}).click();return keys;}await page.locator('.campaign-name').filter({hasText:'Ramin7'}).click();await page.locator('.campaign-steps button').filter({hasText:'Delivery'}).click();return keys;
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

for(const width of [1440,820,390])test(width+'px customer SMTP and own-provider-key connections are retired and read-only; managed Resend is not',async({page})=>{
 await page.setViewportSize({width,height:1000});const actions=await fixture(page,false,'RESEND',true,undefined,{configured:false,maxRecipients:1000});
 const relay=(id:string,label:string,mode:string,managed:boolean)=>({id,label,mode,managed,status:'CONNECTED',enabled:true,hasCredentials:true,allowedDomains:['news.example.test'],version:1,testedVersion:1});
 await page.route('**/api/workspaces/qa/sending/relays',route=>route.fulfill({json:{items:[relay('r-smtp','Old SMTP server','SMTP',false),relay('r-own','Own Resend key','RESEND',false),relay('r-managed','Managed Resend relay','RESEND',true)]}}));
 await page.reload();await page.getByRole('tab',{name:'Delivery Status',exact:true}).click();
 await expect(page.getByRole('tab',{name:'Connections'})).toHaveCount(0);
 const cardOf=(label:string)=>page.locator('article.sending-domain-card').filter({hasText:label});
 await expect(cardOf('Old SMTP server').getByText('Retired — no longer used for sending')).toBeVisible();
 await expect(cardOf('Own Resend key').getByText('Retired — no longer used for sending')).toBeVisible();
 await expect(cardOf('Managed Resend relay')).toBeVisible();await expect(cardOf('Managed Resend relay').getByText('Retired',{exact:false})).toHaveCount(0);
 await expect(cardOf('Managed Resend relay').getByText('EmailGenZ delivery for your domain')).toBeVisible();
 await expect(page.getByRole('button',{name:'Test connection'})).toHaveCount(0);
 // No SMTP or customer-provider-key form is offered: the only addable connection is local capture.
 await expect(page.getByRole('button',{name:'Add connection',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Add local capture connection'}).click();const dialog=page.getByRole('dialog');
 await expect(dialog.getByLabel('Connection mode')).toHaveCount(0);await expect(dialog.getByLabel('SMTP hostname')).toHaveCount(0);await expect(dialog.locator('input[name="apiKey"]')).toHaveCount(0);await expect(dialog.locator('input[name="webhookSecret"]')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 expect(actions).toEqual([]);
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

// ---- Phase 7B guided domain setup (mocked API; no provider, DNS or email) ----
const own={key:'ownership',type:'TXT',name:'_campaignos.news.example.test',host:'_campaignos.news.example.test',relativeHost:'_campaignos.news',value:'campaignos-domain-verification=public-fixture',priority:null,status:'pending',purpose:'Domain ownership'};
const dmarc={key:'dmarc',type:'TXT',name:'_dmarc.news.example.test',host:'_dmarc.news.example.test',relativeHost:'_dmarc.news',value:'v=DMARC1; p=none',priority:null,status:'pending',purpose:'DMARC policy — add only if no policy exists'};
const dkimRec=(status:string)=>({key:'provider-0',type:'TXT',name:'resend._domainkey.news',host:'resend._domainkey.news.example.test',relativeHost:'resend._domainkey.news',value:'p=published-provider-public-key',priority:null,status,purpose:'DKIM'});
const spfRec=(status:string)=>({key:'provider-1',type:'TXT',name:'send.news',host:'send.news.example.test',relativeHost:'send.news',value:'v=spf1 include:amazonses.com ~all',priority:null,status,purpose:'SPF'});
const B=(code:string,group:string,message:string)=>({code,group,message});
const pausedBlockers=[B('SENDING_PAUSED_PLATFORM','platform','Sending is paused by the platform. Your domain setup is kept and nothing is sent.')];
function setupStatus(phase:number,over:any={}):any{
 const common={id:'qa-domain',domain:'news.example.test',lastError:null,provider:{id:'cloudflare',name:'Cloudflare',url:'https://dash.cloudflare.com/',automaticAvailable:false},connectionStatus:null,senders:[],otherSenders:[],suggestedFrom:'hello@news.example.test',blocked:['Sending is safely suspended. Setup checks do not send email.'],confirmationAvailable:false,setupComplete:false,readyToSend:false,campaignApprovalRequired:true,message:'Complete the steps below.',spf:[],dmarcPolicy:null,managed:true,checkFresh:true};
 const t=new Date('2026-12-04T12:00:00Z').toISOString();
 if(phase===0)return {...common,status:'PENDING',stage:'NEEDS_ACTION',state:'SETUP_REQUIRED',phase:'OWNERSHIP_REQUIRED',managed:false,ownershipVerified:false,domainAuthenticated:false,lastCheckedAt:null,checkFresh:false,relayId:null,records:[own,dmarc],checks:{ownership:{group:'waiting',code:'NOT_CHECKED_YET'},dmarc:{group:'waiting',code:'NOT_CHECKED_YET'}},blockers:[B('OWNERSHIP_NOT_VERIFIED','domain','Domain ownership has not been confirmed yet. Add the ownership record and check again.'),B('MAILBOX_NOT_CONFIRMED','sender','Confirm a sender mailbox and add your business postal address. This only checks the mailbox, not domain authentication.'),...pausedBlockers],...over};
 if(phase===1)return {...common,status:'VERIFIED',stage:'NEEDS_ACTION',state:'DNS_CHECKING',phase:'DNS_REQUIRED',ownershipVerified:true,domainAuthenticated:false,lastCheckedAt:t,relayId:null,records:[{...own,status:'verified'},dkimRec('pending'),spfRec('pending'),dmarc],checks:{ownership:{group:'ok',code:'OWNERSHIP_FOUND'},'provider-0':{group:'waiting',code:'PROVIDER_PENDING'},'provider-1':{group:'needs_fixing',code:'SPF_MERGE_REQUIRED'},dmarc:{group:'waiting',code:'DMARC_NOT_FOUND'}},spf:[{host:'send.news.example.test',classification:'SPF_MERGE_REQUIRED',existing:['v=spf1 include:_spf.google.com ~all'],required:'v=spf1 include:amazonses.com ~all',suggestion:{ok:true,value:'v=spf1 include:_spf.google.com include:amazonses.com ~all',added:['include:amazonses.com']}}],blockers:[B('PROVIDER_RECORDS_PENDING','domain','The email provider has not confirmed your SPF and DKIM records yet.'),...pausedBlockers],...over};
 if(phase===2)return {...setupStatus(1),stage:'WAITING_FOR_DNS',records:[{...own,status:'verified'},dkimRec('pending'),spfRec('pending'),dmarc],checks:{ownership:{group:'ok',code:'OWNERSHIP_FOUND'},'provider-0':{group:'waiting',code:'PROVIDER_PENDING'},'provider-1':{group:'waiting',code:'PROVIDER_PENDING'},dmarc:{group:'couldnt_check',code:'DNS_LOOKUP_INCONCLUSIVE'}},spf:[],...over};
 return {...common,status:'VERIFIED',stage:'AUTHENTICATED_NEEDS_SENDER',state:'SENDER_SETUP_REQUIRED',phase:'ACTIVE',ownershipVerified:true,domainAuthenticated:true,lastCheckedAt:t,relayId:'qa-relay',connectionStatus:'CONNECTED',dmarcPolicy:{domain:'example.test',policy:'none',inherited:true},records:[{...own,status:'verified'},dkimRec('verified'),spfRec('verified')],checks:{ownership:{group:'ok',code:'OWNERSHIP_FOUND'},'provider-0':{group:'ok',code:'PROVIDER_VERIFIED'},'provider-1':{group:'ok',code:'PROVIDER_VERIFIED'},dmarc:{group:'ok',code:'DMARC_FOUND'}},blockers:[B('MAILBOX_NOT_CONFIRMED','sender','Confirm a sender mailbox and add your business postal address. This only checks the mailbox, not domain authentication.'),...pausedBlockers],...over};
}
async function routeSetup(page:Page,next:(kind:'start'|'check'|'get')=>any,onCheck?:()=>Promise<void>){
 await page.route('**/api/workspaces/qa/sending/onboarding**',async route=>{const r=route.request(),u=new URL(r.url());
  if(u.pathname.endsWith('/check')){expect(r.method()).toBe('POST');expect(r.postDataJSON()).toEqual({});if(onCheck)await onCheck();return route.fulfill({json:next('check')})}
  if(u.pathname.endsWith('/onboarding')&&r.method()==='GET')return route.fulfill({json:{available:true,automaticAvailable:false,method:'GUIDED'}});
  if(r.method()==='POST'){expect(r.postDataJSON()).toEqual({domain:'news.example.test'});return route.fulfill({json:next('start')})}
  return route.fulfill({json:next('get')});
 });
}
const stepButton=(dialog:any,name:string)=>dialog.getByRole('navigation',{name:'Setup steps'}).getByRole('button',{name:new RegExp('^'+name)});

for(const width of [1440,820,390])test(width+'px guided domain setup: 8 steps, server-driven readiness, mailbox wording, no secrets, holds respected',async({page},info)=>{
 await page.setViewportSize({width,height:1000});await page.addInitScript(theme=>localStorage.setItem('campaignos-theme',theme),width===820?'light':'dark');await page.clock.install({time:new Date('2026-12-04T12:00:30Z')});await fixture(page,false,'RESEND',true);
 let checks=0,emails=0,current:any=setupStatus(0);
 await routeSetup(page,kind=>{if(kind==='check'){checks++;current=setupStatus(Math.min(checks,3),checks>=3?{senders:current.senders}:{})}return current});
 await page.route('**/api/workspaces/qa/sending/identities',async route=>{if(route.request().method()==='GET')return route.fulfill({json:{items:[]}});const b=route.request().postDataJSON();expect(b).toEqual({email:'hello@news.example.test',displayName:'QA business',postalAddress:'Test street, Test city, Test country',sendingDomainId:'qa-domain',relayId:'qa-relay'});current={...current,senders:[{id:'qa-sender',email:b.email,displayName:b.displayName,verificationStatus:'PENDING'}]};return route.fulfill({json:current.senders[0]})});
 await page.route('**/api/workspaces/qa/sending/identities/*/verify',async()=>{emails++;throw Error('A sending hold must prevent this action')});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 // Step 1: one input; light client hints, the server decides.
 const input=dialog.getByLabel('Business domain',{exact:true});await input.fill('hello@news.example.test');await expect(dialog.locator('#onboarding-domain-hint')).toContainText('part after the @');await input.fill('news.example.test');await expect(dialog.locator('#onboarding-domain-hint')).toHaveCount(0);
 await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 // Step 2: ownership record, provider guide (detected Cloudflare, switchable), copy.
 const ownership=dialog.getByRole('region',{name:'Verify ownership'});await expect(ownership).toBeVisible();await expect(dialog.getByText('Step 2 of 8: Verify ownership')).toBeVisible();
 await expect(dialog.locator('input[type="password"]')).toHaveCount(0);await expect(dialog.getByRole('button',{name:'Connect automatically'})).toHaveCount(0);
 const guide=dialog.getByRole('region',{name:'Where do I add this?'});await expect(guide).toContainText('DNS only');await expect(guide.getByRole('link',{name:'Open Cloudflare'})).toHaveAttribute('href','https://dash.cloudflare.com/');
 await guide.getByLabel('DNS provider').selectOption('godaddy');await expect(guide).toContainText('Manage DNS');await guide.getByLabel('DNS provider').selectOption('other');await expect(guide).toContainText('Never enter your domain twice');
 await expect(ownership.getByRole('region',{name:'Ownership record'})).toContainText('_campaignos.news');await expect(ownership).toContainText('Full name: _campaignos.news.example.test');
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{(window as any).__copiedDns=value}}}));
 await dialog.getByRole('button',{name:'Copy record 1 value',exact:true}).click();await expect(dialog.getByText('Copied Value 1.',{exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as any).__copiedDns)).toBe('campaignos-domain-verification=public-fixture');
 await dialog.getByRole('button',{name:'Copy record 1 name',exact:true}).click();expect(await page.evaluate(()=>(window as any).__copiedDns)).toBe('_campaignos.news');
 // Later steps are not reachable before the server says so.
 await expect(stepButton(dialog,'Sender email')).toBeDisabled();await expect(stepButton(dialog,'Complete')).toBeDisabled();
 await dialog.getByRole('button',{name:'I’ve added it, check now',exact:true}).click();
 // Step 4: manual check; results grouped by the server (needs fixing vs waiting).
 const checkStep=dialog.getByRole('region',{name:'Check your records'});await expect(checkStep).toContainText('Not checked yet');
 await checkStep.getByRole('button',{name:'Check my records',exact:true}).click();await expect(checkStep.getByRole('region',{name:'Needs fixing'})).toContainText('already has an SPF record');await expect(checkStep.getByRole('region',{name:'Waiting for DNS'})).toContainText('Not visible yet');expect(checks).toBe(1);
 await expect(checkStep).toContainText('every minute while this page is open');
 // Step 3: SPF merge panel (never a second record) and the three explanations.
 await stepButton(dialog,'Email authentication').click();const auth=dialog.getByRole('region',{name:'Email authentication'});
 for(const text of ['SPF tells receiving mail servers','DKIM adds a digital signature','DMARC tells receiving mail servers'])await expect(auth).toContainText(text);
 const merge=auth.getByRole('region',{name:'Existing SPF record found'});await expect(merge).toContainText('do not add a second one');await expect(merge).toContainText('v=spf1 include:_spf.google.com ~all');await expect(merge).toContainText('Check this with whoever manages your domain before saving');
 await merge.getByRole('button',{name:'Copy suggested SPF record 1'}).click();expect(await page.evaluate(()=>(window as any).__copiedDns)).toBe('v=spf1 include:_spf.google.com include:amazonses.com ~all');
 const recs=auth.getByRole('region',{name:'Required domain records'}).locator('article');await expect(recs).toHaveCount(3);await expect(recs.nth(1).locator('.badge')).toHaveText('Needs fixing');await expect(recs.nth(0).locator('.badge')).toHaveText('Waiting for DNS');
 await expect(page.locator('.dns-record-status-needs_fixing').first()).toBeVisible();
 // Back to step 4: automatic check after 60 s (fake clock); a third reaches authenticated.
 await stepButton(dialog,'Check your records').click();await page.clock.runFor(61000);await expect.poll(()=>checks).toBe(2);await expect(checkStep.getByRole('region',{name:"Couldn't check"})).toContainText('not a problem with your records');
 await page.clock.runFor(16000);await checkStep.getByRole('button',{name:'Check my records',exact:true}).click();await expect.poll(()=>checks).toBe(3);
 await expect(checkStep).toContainText('All required records are confirmed.');
 // Step 5: summary panels from server flags. Authenticated, but not ready to send.
 await checkStep.getByRole('button',{name:'Continue to summary',exact:true}).click();const summary=dialog.getByRole('region',{name:'Domain summary'});
 await expect(summary.getByRole('region',{name:'Email authentication'})).toContainText('Domain authenticated');await expect(summary.getByRole('region',{name:'Sending readiness'})).toContainText('Not ready to send yet');await expect(summary.getByRole('region',{name:'Sending readiness'})).toContainText('Sending is paused by the platform');
 // Step 6–7: sender saved, mailbox wording never claims authentication; confirmation held.
 await summary.getByRole('button',{name:'Set up your sender',exact:true}).click();const sender=dialog.getByRole('region',{name:'Sender setup'});
 await expect(sender).toContainText('Must end with @news.example.test');await sender.getByLabel('Sender name',{exact:true}).fill('QA business');await sender.getByLabel('Business postal address',{exact:true}).fill('Test street, Test city, Test country');await sender.getByRole('button',{name:'Save sender address',exact:true}).click();
 const mailbox=dialog.getByRole('region',{name:'Confirm your sender mailbox'});await expect(mailbox).toContainText('only proves you can open this mailbox');await expect(mailbox).toContainText('does not test SPF, DKIM or DMARC');await expect(mailbox).not.toContainText('Domain authenticated');await expect(mailbox).not.toContainText('Ready to send');
 await expect(mailbox.getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();expect(emails).toBe(0);
 // Step 8: domain authenticated, sending paused: no "ready" claim and no enabled campaign action.
 await mailbox.getByRole('button',{name:'Continue',exact:true}).click();const complete=dialog.getByRole('region',{name:'Setup complete'});
 await expect(complete).toContainText('Your domain is set up');await expect(complete).toContainText('Sending is currently paused by your administrator or platform');await expect(complete).not.toContainText('Your sending domain is ready!');
 await expect(complete.getByRole('button',{name:'Create a campaign'})).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(width===820?'light':'dark');await page.screenshot({path:info.outputPath('domain-setup-complete.png'),fullPage:true});
});

test('automatic checks: 60 s timer, paused while hidden, one request in flight, stop after 15 minutes',async({page})=>{
 await page.clock.install({time:new Date('2026-12-04T12:00:00Z')});await fixture(page,false,'RESEND',true);let checks=0,inFlight=0,maxInFlight=0;let release:()=>void=()=>{};
 await routeSetup(page,kind=>kind==='check'?setupStatus(2):setupStatus(1),async()=>{checks++;inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);await new Promise<void>(r=>{release=()=>{inFlight--;r()}})});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 await stepButton(dialog,'Check your records').click();const step=dialog.getByRole('region',{name:'Check your records'});
 await page.clock.runFor(59000);expect(checks).toBe(0);await page.clock.runFor(2000);await expect.poll(()=>checks).toBe(1);
 // While the automatic check is in flight, the manual button is disabled: never two at once.
 await expect(step.getByRole('button',{name:'Checking...'})).toBeDisabled();await page.clock.runFor(120000);expect(checks).toBe(1);release();await expect.poll(()=>inFlight).toBe(0);
 // Hidden tab: no checks.
 await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'))});
 await page.clock.runFor(180000);expect(checks).toBe(1);
 await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'});document.dispatchEvent(new Event('visibilitychange'))});
 await page.clock.runFor(61000);await expect.poll(()=>checks).toBe(2);release();await expect.poll(()=>inFlight).toBe(0);
 // 15 minutes after the step opened, automatic checking stops with a clear message.
 for(let i=0;i<16;i++){await page.clock.runFor(61000);release()}
 await expect(step).toContainText('We’ve stopped checking automatically');const settled=checks;await page.clock.runFor(300000);release();expect(checks).toBe(settled);expect(maxInFlight).toBe(1);
});

test('busy server checks show "already running", and Ready to Send appears only from readyToSend',async({page})=>{
 await fixture(page,false,'RESEND',true);let calls=0;
 await page.route('**/api/workspaces/qa/sending/onboarding**',async route=>{const r=route.request(),u=new URL(r.url());if(u.pathname.endsWith('/onboarding')&&r.method()==='GET')return route.fulfill({json:{available:true}});
  if(u.pathname.endsWith('/check')){calls++;return calls===1?route.fulfill({status:409,json:{statusCode:409,message:'A check is already running. Please wait and check again.'}}):route.fulfill({json:setupStatus(3,{readyToSend:false,domainAuthenticated:true})})}
  return route.fulfill({json:setupStatus(1)})});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 await stepButton(dialog,'Check your records').click();const step=dialog.getByRole('region',{name:'Check your records'});await step.getByRole('button',{name:'Check my records'}).click();
 await expect(step.getByRole('status').filter({hasText:'A check is already running'})).toBeVisible();await expect(dialog.getByRole('alert')).toHaveCount(0);
 await expect(dialog).not.toContainText('Ready to send');
});

test('resume from the dashboard: Continue setup opens the wizard on that domain; ready state shows the completion screen',async({page})=>{
 const domain={id:'qa-domain',domain:'news.example.test',status:'VERIFIED',dkimSelector:'resend',lastCheckedAt:'2026-12-04T11:00:00Z',setup:{managed:true,stage:'READY_TO_SEND',domainAuthenticated:true,readyToSend:true,blockers:[],lastCheckedAt:'2026-12-04T11:00:00Z',checkFresh:true}};
 await fixture(page,false,'RESEND',true,domain);const gets:string[]=[];
 const ready=setupStatus(3,{readyToSend:true,setupComplete:true,stage:'READY_TO_SEND',state:'SETUP_COMPLETE',blockers:[],senders:[{id:'qa-sender',email:'hello@news.example.test',verificationStatus:'MAILBOX_CONFIRMED'}]});
 await routeSetup(page,kind=>{if(kind==='get')gets.push(kind);return ready});
 const card=page.locator('.sending-domain-card').filter({hasText:'news.example.test'});await expect(card.locator('.badge').first()).toHaveText('Ready to send');await expect(page.getByLabel('Domain summary')).toContainText('Ready to send');
 await expect(card.locator('details.sending-evidence summary')).toHaveText('Technical details');
 await card.getByRole('button',{name:'Manage news.example.test'}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 await expect(dialog.getByRole('region',{name:'Setup complete'})).toContainText('Your sending domain is ready!');await expect(dialog.getByRole('link',{name:'Create a campaign'})).toBeVisible();expect(gets.length).toBe(1);
 await expect(dialog.getByLabel('Business domain')).toHaveCount(0);
 for(const name of ['Verify ownership','Email authentication','Check your records','Domain summary','Sender email','Confirm your mailbox'])await expect(stepButton(dialog,name)).toBeEnabled();
});

test('dashboard: stale and paused domains never display an authenticated or ready status',async({page})=>{
 const stale={id:'qa-domain',domain:'news.example.test',status:'VERIFIED',dkimSelector:'resend',lastCheckedAt:'2026-12-01T11:00:00Z',setup:{managed:true,stage:'NEEDS_FRESH_CHECK',domainAuthenticated:false,readyToSend:false,blockers:[{code:'CHECK_STALE',group:'domain',message:'These results are more than an hour old. Run a fresh check to confirm the domain is still set up.'}],lastCheckedAt:'2026-12-01T11:00:00Z',checkFresh:false}};
 await fixture(page,false,'RESEND',true,stale);const card=page.locator('.sending-domain-card').filter({hasText:'news.example.test'});
 await expect(card.locator('.badge').first()).toHaveText('Needs a fresh check');await expect(card).toContainText('more than an hour old');await expect(card).not.toContainText('Authenticated');await expect(card).not.toContainText('Ready to send');
 await expect(card.getByRole('button',{name:'Continue setup for news.example.test'})).toBeVisible();
});

async function openSenderStep(page:Page,status:any,open=true){
 await page.route('**/api/workspaces/qa/sending/onboarding**',async route=>{const r=route.request(),u=new URL(r.url());if(u.pathname.endsWith('/onboarding')&&r.method()==='GET')return route.fulfill({json:{available:true,automaticAvailable:false,method:'GUIDED'}});return route.fulfill({json:status()})});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 // Phase 7B: the sender form is step 6; open it when the server makes it reachable.
 await expect(dialog.getByText(/^Step [2-8] of 8/)).toBeVisible();const s=stepButton(dialog,'Sender email');if(open&&await s.isEnabled())await s.click();return dialog;
}
const activeStatus=(over:any={})=>({id:'qa-domain',domain:'news.example.test',ownershipVerified:true,state:'SENDER_SETUP_REQUIRED',phase:'ACTIVE',lastError:null,provider:{id:'other',name:'Your DNS provider',url:null,automaticAvailable:false},records:[],relayId:'qa-relay',connectionStatus:'CONNECTED',senders:[],otherSenders:[],suggestedFrom:'hello@news.example.test',blocked:['Sending is safely suspended. Setup checks do not send email.'],confirmationAvailable:false,setupComplete:false,campaignApprovalRequired:true,message:'Complete the steps below.',...over});

test('sender step is not actionable while domain ownership is not currently verified',async({page})=>{
 await fixture(page,false,'RESEND',true);let posts=0;await page.route('**/api/workspaces/qa/sending/identities',route=>{if(route.request().method()==='GET')return route.fulfill({json:{items:[]}});posts++;return route.fulfill({status:500,json:{message:'must not be called'}})});
 const dialog=await openSenderStep(page,()=>activeStatus({ownershipVerified:false}));
 // Phase 7B: the sender step cannot be opened until the server reports current ownership.
 await expect(stepButton(dialog,'Sender email')).toBeDisabled();await expect(dialog.getByRole('region',{name:'Sender setup'})).toHaveCount(0);await expect(dialog.getByRole('button',{name:'Save sender address'})).toHaveCount(0);await expect(dialog.getByLabel('From email')).toHaveCount(0);expect(posts).toBe(0);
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
 const mailbox=dialog.getByRole('region',{name:'Confirm your sender mailbox'});await expect(mailbox.getByRole('status').filter({hasText:'Sender saved'})).toBeVisible();await expect(dialog.getByRole('alert')).toHaveCount(0);await expect(mailbox.getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();
});
test('onboarding recognizes an existing sender identity instead of inviting a duplicate',async({page})=>{
 await fixture(page,false,'RESEND',true);
 const linked=await openSenderStep(page,()=>activeStatus({senders:[{id:'qa-sender',email:'eshah@news.example.test',verificationStatus:'PENDING'}]}));const step=linked.getByRole('region',{name:'Sender setup'});
 await expect(step).toContainText('eshah@news.example.test');await expect(step.getByRole('button',{name:'Save sender address'})).toHaveCount(0);
 await step.getByRole('button',{name:'Confirm your mailbox',exact:true}).click();await expect(linked.getByRole('region',{name:'Confirm your sender mailbox'}).getByRole('button',{name:'Email me a confirmation link',exact:true})).toBeDisabled();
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

test('Phase 7D: received test-message result, DNS advisories and header check are shown without claiming more than the evidence',async({page})=>{
 await fixture(page,false,'RESEND',true,{id:'qa-domain',domain:'news.example.test',status:'VERIFIED',spfStatus:'MISSING',dkimStatus:'KEY_PUBLISHED',dmarcStatus:'POLICY_PUBLISHED',dnsEvidence:{dmarcPolicy:{domain:'example.test',policy:'none',inherited:true,spfAlignment:'r',dkimAlignment:'r'},advisories:[{code:'DMARC_MONITORING_ONLY',message:'DMARC at _dmarc.example.test is p=none (monitoring only).'}],receivedMessage:{verdict:'PARTIAL',reasons:['DMARC passed through SPF only.'],checkedAt:'2026-12-06T12:00:00Z',source:'USER_SUPPLIED_HEADERS'}},authentication:{connections:[]}});
 let posted:any=null;await page.route('**/api/workspaces/qa/sending/domains/qa-domain/received-message-check',route=>{posted=route.request().postDataJSON();return route.fulfill({json:{verdict:'PASS',reasons:[]}})});
 const evidence=page.getByLabel('Domain authentication evidence');await expect(evidence).toContainText('Message alignment: partly passed (DMARC passed through SPF only)');await expect(evidence).toContainText('headers supplied by your workspace');await expect(evidence.getByLabel('Test message findings')).toContainText('DMARC passed through SPF only.');await expect(evidence.getByLabel('Recommended improvements')).toContainText('p=none (monitoring only)');await expect(evidence).not.toContainText('Ready to send');
 await page.locator('details.sending-evidence summary').click();await evidence.getByRole('button',{name:'Check a test message'}).click();const check=evidence.getByRole('group',{name:'Check a test message'}).getByRole('button',{name:'Check headers'});await expect(check).toBeDisabled();await evidence.getByLabel('Message headers').fill('Authentication-Results: mx.example; dmarc=pass\nFrom: a@news.example.test');await check.click();await expect(page.getByText('Test message checked: pass.')).toBeVisible();expect(posted).toEqual({headers:'Authentication-Results: mx.example; dmarc=pass\nFrom: a@news.example.test'});
});

const identity=(over:any={})=>({id:'qa-identity',email:'hello@news.example.test',displayName:'QA sender',verificationStatus:'PENDING',disabledAt:null,replyTo:'',postalAddress:'Test business address',version:1,relay:{id:'qa-relay',label:'news.example.test managed sending',mode:'RESEND',version:1},confirmation:{available:true,reason:null},...over});
async function openIdentities(page:Page,items:any[]){await page.route('**/api/workspaces/qa/sending/identities',route=>route.fulfill({json:{items}}));await page.reload();await page.getByRole('tab',{name:'Domain Sending',exact:true}).click();return page.locator('article').filter({hasText:'hello@news.example.test'});}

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

// ---- Phase 7B keyboard-only operation of the guided setup (mocked API) ----
async function activeInfo(page:Page){return page.evaluate(()=>{const a=document.activeElement as HTMLElement|null,d=document.querySelector('[role="dialog"]');return {inDialog:!!(a&&d&&d.contains(a)),tag:a?.tagName||'',name:(a?.getAttribute('aria-label')||a?.textContent||'').trim().slice(0,80),id:a?.id||'',cls:a?.className?.toString()||''}})}
async function tabTo(page:Page,match:(a:{name:string;id:string;tag:string})=>boolean,shift=false,max=80){for(let i=0;i<max;i++){await page.keyboard.press(shift?'Shift+Tab':'Tab');const a=await activeInfo(page);expect(a.inDialog,'focus left the dialog at '+JSON.stringify(a)).toBe(true);if(match(a))return a}throw Error('control not reachable by keyboard')}
test('keyboard only: open, enter domain, move through steps, copy, select provider, check, focus stays trapped, Escape restores focus',async({page})=>{
 await fixture(page,false,'RESEND',true);let checks=0;
 await routeSetup(page,kind=>kind==='check'?setupStatus(1):setupStatus(0),async()=>{checks++;await new Promise(r=>setTimeout(r,300))});
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(v:string)=>{(window as any).__copied=v}}}));
 const cta=page.getByRole('button',{name:'Set up sending domain',exact:true});await cta.focus();await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});await expect(dialog).toBeVisible();expect((await activeInfo(page)).inDialog).toBe(true);
 await tabTo(page,a=>a.id==='onboarding-domain');await page.keyboard.type('news.example.test');await page.keyboard.press('Enter');
 await expect(dialog.getByText('Step 2 of 8: Verify ownership')).toBeVisible();await expect.poll(async()=>(await activeInfo(page)).cls).toContain('onboarding-body');
 await tabTo(page,a=>a.name==='Copy record 1 value');await page.keyboard.press('Enter');await expect(dialog.getByText('Copied Value 1.')).toBeVisible();expect(await page.evaluate(()=>(window as any).__copied)).toBe('campaignos-domain-verification=public-fixture');
 await tabTo(page,a=>a.tag==='SELECT');await page.keyboard.press('ArrowDown');await expect(dialog.getByRole('region',{name:'Where do I add this?'})).toContainText('Manage DNS');
 await tabTo(page,a=>a.name.startsWith('I’ve added it'));await page.keyboard.press('Enter');
 await expect(dialog.getByText('Step 4 of 8: Check your records')).toBeVisible();await expect.poll(async()=>(await activeInfo(page)).cls).toContain('onboarding-body');
 await tabTo(page,a=>a.name==='Check my records');await page.keyboard.press('Enter');await expect.poll(()=>checks).toBe(1);
 await expect(dialog.getByRole('region',{name:'Needs fixing'})).toBeVisible();
 // After the check (button now in its cooldown), focus must still be inside the dialog and Tab must stay trapped.
 await expect.poll(async()=>(await activeInfo(page)).inDialog).toBe(true);
 for(let i=0;i<40;i++){await page.keyboard.press('Tab');expect((await activeInfo(page)).inDialog).toBe(true)}
 for(let i=0;i<10;i++){await page.keyboard.press('Shift+Tab');expect((await activeInfo(page)).inDialog).toBe(true)}
 // Step navigation by keyboard; the current step is announced via aria-current.
 await tabTo(page,a=>a.tag==='BUTTON'&&/^[0-9✓]?Email authentication/.test(a.name));await page.keyboard.press('Enter');await expect(dialog.getByText('Step 3 of 8: Email authentication')).toBeVisible();
 await expect(dialog.getByRole('navigation',{name:'Setup steps'}).locator('[aria-current="step"]')).toContainText('Email authentication');
 await tabTo(page,a=>a.name==='Copy suggested SPF record 1');await page.keyboard.press('Space');expect(await page.evaluate(()=>(window as any).__copied)).toContain('include:amazonses.com');
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(cta).toBeFocused();
});

// Regression (CI run #45): after "Continue with guided setup" the wizard used to stay busy until the
// dashboard behind the dialog had refreshed, so "Check my records" looked ready but silently ignored
// Enter/click. Hold that refresh and prove the wizard reacts immediately.
test('domain setup controls work while the dashboard behind the dialog is still refreshing',async({page})=>{
 await fixture(page,false,'RESEND',true);let checks=0,added=false,domainLoads=0,release=()=>{};const held=new Promise<void>(r=>{release=r});
 await routeSetup(page,kind=>{if(kind==='start')added=true;return kind==='check'?setupStatus(1):setupStatus(0)},async()=>{checks++});
 await page.route('**/api/workspaces/qa/sending/domains',async route=>{if(added&&route.request().method()==='GET'){domainLoads++;await held}return route.fallback()});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 await expect(dialog.getByText('Step 2 of 8: Verify ownership')).toBeVisible();await expect.poll(()=>domainLoads).toBeGreaterThan(0);
 await dialog.getByRole('button',{name:'I’ve added it, check now',exact:true}).click();await expect(dialog.getByText('Step 4 of 8: Check your records')).toBeVisible();
 const check=dialog.getByRole('button',{name:'Check my records',exact:true});await expect(check).not.toHaveAttribute('aria-disabled','true');
 await check.focus();await page.keyboard.press('Enter');
 await expect.poll(()=>checks,{timeout:3000}).toBe(1);await expect(dialog.getByRole('region',{name:'Needs fixing'})).toBeVisible();
 release();await expect(dialog.getByRole('button',{name:/^Check again in \d+s$/})).toBeVisible();expect(checks).toBe(1);
});

// ---- Phase 7B manual DNS provider fallback when automatic detection fails ----
test('provider detection failure: general steps preselected, manual choice works, kept across steps, no provider link',async({page})=>{
 await fixture(page,false,'RESEND',true);const failed={id:'other',name:'Your DNS provider',url:null,automaticAvailable:false};let checked=false;
 await routeSetup(page,kind=>{if(kind==='check')checked=true;return checked?setupStatus(1,{provider:failed}):setupStatus(0,{provider:failed})});
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 const guide=dialog.getByRole('region',{name:'Where do I add this?'}),select=guide.getByLabel('DNS provider');
 await expect(select).toHaveValue('other');await expect(guide).toContainText('We could not identify your DNS provider. Pick it from the list, or follow the general steps.');
 await expect(guide).toContainText('Never enter your domain twice');await expect(guide.getByRole('link')).toHaveCount(0);await expect(select.locator('option',{hasText:'(detected)'})).toHaveCount(0);
 await expect(select.locator('option')).toHaveText(['Cloudflare','GoDaddy','Namecheap','Hostinger','Amazon Route 53','Vercel','Squarespace Domains (formerly Google Domains)','Other provider']);
 await select.selectOption('namecheap');await expect(guide).toContainText('Advanced DNS');await expect(guide).toContainText('Namecheap adds your domain for you');await expect(guide.getByRole('link')).toHaveCount(0);
 // After ownership is confirmed the guide is shown again on the authentication step, keeping the manual choice.
 await dialog.getByRole('button',{name:'I’ve added it, check now',exact:true}).click();await expect(dialog.getByText('Step 4 of 8: Check your records')).toBeVisible();
 await dialog.getByRole('button',{name:'Check my records',exact:true}).click();await expect(dialog.getByRole('region',{name:'Needs fixing'})).toBeVisible();expect(checked).toBe(true);
 await stepButton(dialog,'Email authentication').click();await expect(dialog.getByText('Step 3 of 8: Email authentication')).toBeVisible();
 await expect(dialog.getByRole('region',{name:'Where do I add this?'}).getByLabel('DNS provider')).toHaveValue('namecheap');await expect(dialog.getByRole('region',{name:'Where do I add this?'})).toContainText('Advanced DNS');
});
test('provider id unknown to this build falls back to the general steps without a provider link',async({page})=>{
 await fixture(page,false,'RESEND',true);await routeSetup(page,()=>setupStatus(0,{provider:{id:'futuredns',name:'Future DNS',url:'https://futuredns.example.test/',automaticAvailable:false}}));
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 const guide=dialog.getByRole('region',{name:'Where do I add this?'});await expect(guide.getByLabel('DNS provider')).toHaveValue('other');await expect(guide).toContainText('Never enter your domain twice');await expect(guide.getByRole('link')).toHaveCount(0);
});

// Phase 7C (K-S2, K-S3, K-D3): platform-imposed suspension, platform approval and actionable DNS failures.
test('a platform-imposed suspension explains support review and offers the tenant no way to clear it',async({page})=>{
 let patched:any=null;await fixture(page,false,'RESEND',true,undefined,{suspended:true,suspensionReason:'COMPLAINT_THRESHOLD',suspendedBy:'PLATFORM',platformImposedSuspension:true,platformApproved:true,maxRecipients:5000,bouncePercent:5,bounceMinimum:50,complaintLimit:3});
 await page.route('**/api/workspaces/qa/sending/settings',async route=>{if(route.request().method()==='PATCH'){patched=route.request().postDataJSON();return route.fulfill({json:{}})}return route.fallback()});
 const banner=page.locator('.sending-banner');await expect(banner).toContainText('Sending suspended by EmailGenZ');await expect(banner).toContainText('complaint threshold');await expect(banner).toContainText('Contact EmailGenZ support');
 await page.getByRole('tab',{name:'Delivery Status'}).click();await page.getByRole('button',{name:'Manage limits'}).click();const dialog=page.getByRole('dialog');
 await expect(dialog).toContainText('Only EmailGenZ support can review and lift this suspension');await expect(dialog.getByLabel('Suspend workspace sending immediately')).toHaveCount(0);await expect(dialog.getByText('I have reviewed health events')).toHaveCount(0);
 await dialog.getByRole('button',{name:/save/i}).click();await expect.poll(()=>patched).not.toBeNull();expect(patched.suspended).toBe(true);
});
test('a workspace awaiting platform approval sees the approval notice',async({page})=>{
 await fixture(page,false,'RESEND',true,undefined,{platformApproved:false});await expect(page.locator('.platform-approval-note')).toContainText('approved automatically once a domain finishes setup');
});
test('a domain with a wrong ownership record shows Failed and the fix, never a verified state',async({page})=>{
 const failed={id:'qa-domain',domain:'plain.example.test',status:'FAILED',dkimSelector:'default',spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'MISSING',dnsEvidence:{owned:false,ownershipState:'MISMATCH',failures:[{code:'OWNERSHIP_RECORD_MISMATCH',record:'OWNERSHIP',message:'The ownership TXT record has the wrong value. Replace it with the current value shown in setup, then check again.'}]}};
 await fixture(page,false,'SMTP',true,failed);const card=page.locator('.sending-domain-card').filter({hasText:'plain.example.test'});
 await expect(card.locator('.badge').first()).toHaveText('Failed');await expect(card.locator('.domain-card-failures')).toContainText('wrong value');await expect(card).not.toContainText('Verified');
});
