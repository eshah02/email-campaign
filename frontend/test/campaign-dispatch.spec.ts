import {test,expect,type Page} from '@playwright/test';

async function fixture(page:Page,ready=false,provider='SMTP',infrastructure=false){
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
      '/api/workspaces/qa/sending/domains':{items:[{id:'qa-domain',domain:'news.example.test',status:'VERIFIED'}]},
      '/api/workspaces/qa/sending/relays':{items:[]},'/api/workspaces/qa/sending/identities':{items:[]},'/api/workspaces/qa/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
      '/api/workspaces/qa/campaigns':{items:[campaign],total:1,counts:{[campaign.status]:1}},
      '/api/workspaces/qa/campaigns/senders':{items:[]},
      '/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
      '/api/workspaces/qa/campaigns/qa-campaign':campaign,
      '/api/workspaces/qa/campaigns/qa-campaign/history':{approvals:[],schedules:[],captures:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/audience':{matched:1,eligible:1,risky:0,unknown:0,sample:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/delivery':{jobs:[],job:null,items:[],total:0,page:1,counts:{},facts:{accepted:0,delivered:0,bounced:0,complained:0},recentEvents:[],observability:provider==='RESEND'?'Resend API acceptance is not delivery. Only verified signed Resend events confirm delivery, bounces and complaints.':'SMTP acceptance is not delivery. Configure a signed event bridge for delivery/bounce/complaint visibility.',externalEnabled:ready,connectionMode:ready?provider:null,blockers:ready?[]:['APPROVAL_REQUIRED','SENDER_CONNECTION_REQUIRED','SENDER_IDENTIFICATION_REQUIRED'],actions:{start:ready,pause:false,resume:false,cancel:false}},
    };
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
