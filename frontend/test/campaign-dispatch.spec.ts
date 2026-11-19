import {test,expect,type Page} from '@playwright/test';

async function fixture(page:Page,ready=false){
  const keys:string[]=[];
  const campaign={id:'qa-campaign',name:'Ramin7',subject:'Isolated campaign',preheader:'',senderName:ready?'QA sender':'',replyTo:'',senderAddressId:ready?'qa-sender':null,segmentId:'qa-segment',templateId:null,systemTemplateKey:null,verificationFilter:'',status:ready?'APPROVED':'DRAFT',version:8,updatedAt:'2026-11-19T12:00:00Z',scheduledAt:null};
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in campaign browser fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
    if(request.method()==='POST'){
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
      '/api/workspaces/qa/campaigns':{items:[campaign],total:1,counts:{[campaign.status]:1}},
      '/api/workspaces/qa/campaigns/senders':{items:[]},
      '/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
      '/api/workspaces/qa/campaigns/qa-campaign':campaign,
      '/api/workspaces/qa/campaigns/qa-campaign/history':{approvals:[],schedules:[],captures:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/audience':{matched:1,eligible:1,risky:0,unknown:0,sample:[]},
      '/api/workspaces/qa/campaigns/qa-campaign/delivery':{jobs:[],job:null,items:[],total:0,page:1,counts:{},facts:{accepted:0,delivered:0,bounced:0,complained:0},recentEvents:[],observability:'SMTP acceptance is not delivery. Configure a signed event bridge for delivery/bounce/complaint visibility.',externalEnabled:ready,connectionMode:ready?'SMTP':null,blockers:ready?[]:['APPROVAL_REQUIRED','SENDER_CONNECTION_REQUIRED','SENDER_IDENTIFICATION_REQUIRED'],actions:{start:ready,pause:false,resume:false,cancel:false}},
    };
    if(!(url.pathname in replies))throw Error('Unexpected campaign API fixture route: '+url.pathname);return route.fulfill({json:replies[url.pathname]});
  });
  await page.goto('/#campaigns');await page.locator('.campaign-name').filter({hasText:'Ramin7'}).click();await page.locator('.campaign-steps button').filter({hasText:'Delivery'}).click();return keys;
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
