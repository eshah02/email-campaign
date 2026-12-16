import {test,expect,type Page} from '@playwright/test';

// Mocked-API fixture for the Sending infrastructure (Domains + onboarding) and Contacts screens.
// Every request is local; nothing reaches a real backend or provider.
const contacts=[
 {id:'c1',email:'ada@acme.test',firstName:'Ada',lastName:'Lovelace',company:'Acme',phone:null,status:'SUBSCRIBED',createdAt:'2026-11-20T10:00:00Z',tags:[]},
 {id:'c2',email:'grace@navy.test',firstName:'Grace',lastName:'Hopper',company:'Navy Labs',phone:null,status:'SUBSCRIBED',createdAt:'2026-11-19T10:00:00Z',tags:[]},
 {id:'c3',email:'linus@kernel.test',firstName:'Linus',lastName:'T',company:'Kernel Org',phone:null,status:'UNSUBSCRIBED',createdAt:'2026-11-18T10:00:00Z',tags:[]},
];
const dkim='p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC'+'x'.repeat(180)+'IDAQAB';
export const records=[
 {type:'TXT',name:'_campaignos.news.example.test',value:'campaignos-domain-verification=public-fixture',priority:null,status:'verified',purpose:'Domain ownership'},
 {type:'TXT',name:'resend._domainkey.news.example.test',value:dkim,priority:null,status:'pending',purpose:'DKIM signing key'},
 {type:'MX',name:'send.news.example.test',value:'feedback-smtp.us-east-1.amazonses.com',priority:10,status:'failed',purpose:'Bounce handling'},
];
export const status=(over:any={})=>({id:'qa-domain',domain:'news.example.test',ownershipVerified:true,state:'SENDER_SETUP_REQUIRED',phase:'ACTIVE',lastError:null,provider:{id:'other',name:'Your DNS provider',url:null,automaticAvailable:false},records,relayId:'qa-relay',connectionStatus:'CONNECTED',senders:[],otherSenders:[],suggestedFrom:'hello@news.example.test',blocked:['Sending is safely suspended. Setup checks do not send email.'],confirmationAvailable:false,setupComplete:false,campaignApprovalRequired:true,message:'Each campaign still requires approval and consenting recipients.',...over});

export async function fixture(page:Page,{theme='light',onboarding=()=>status() as any}:{theme?:string;onboarding?:()=>any}={}){
 const searches:string[]=[];
 await page.addInitScript(t=>localStorage.setItem('campaignos-theme',t),theme);
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in UI fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
  const p=url.pathname;
  if(p.startsWith('/api/workspaces/qa/sending/onboarding')){if(p.endsWith('/onboarding')&&request.method()==='GET')return route.fulfill({json:{available:true,automaticAvailable:false,method:'GUIDED'}});return route.fulfill({json:onboarding()});}
  if(request.method()!=='GET')return route.fulfill({status:500,json:{message:'Unexpected write in UI fixture: '+p}});
  if(p==='/api/workspaces/qa/contacts'){const q=(url.searchParams.get('search')||'').toLowerCase();searches.push(q);const items=contacts.filter(c=>!q||[c.email,c.firstName,c.lastName,c.company].some(v=>(v||'').toLowerCase().includes(q)));return route.fulfill({json:{items,total:items.length}});}
  const replies:Record<string,unknown>={
   '/api/auth/me':{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}},
   '/api/auth/config':{registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false},
   '/api/workspaces':[{role:'OWNER',workspace:{id:'qa',name:'QA workspace',slug:'qa'}}],
   '/api/workspaces/qa/summary':{members:1,contacts:3,subscribed:2,unsubscribed:1,segments:0,campaigns:0,recentImports:0,recentContacts:[],recentImportJobs:[]},
   '/api/workspaces/qa/members':[{id:'qa-member',role:'OWNER',status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
   '/api/workspaces/qa/segments':[],'/api/workspaces/qa/tags':[],'/api/workspaces/qa/contacts/imports':[],
   '/api/workspaces/qa/campaigns':{items:[],total:0,counts:{}},'/api/workspaces/qa/campaigns/senders':{items:[]},'/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
   '/api/workspaces/qa/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://campaignos.example.test'},
   '/api/workspaces/qa/sending/domains':{items:[{id:'qa-domain',domain:'news.example.test',status:'VERIFIED'}]},
   '/api/workspaces/qa/sending/relays':{items:[]},'/api/workspaces/qa/sending/identities':{items:[]},'/api/workspaces/qa/sending/sender-grants':{enforced:false,items:[]},'/api/workspaces/qa/sending/sender-grants/diagnostics':{enforced:false,checkedJobs:0,wouldBlock:0,items:[]},'/api/workspaces/qa/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
   '/api/workspaces/qa/analytics/overview':{metrics:[],counts:{},states:{},trend:[],providers:[],campaigns:[],pendingChanges:0},'/api/workspaces/qa/analytics/settings':{version:1},'/api/workspaces/qa/analytics/failures':{categories:[],destinations:[],suppressionAudit:[]},
   '/api/workspaces/qa/billing/entitlements':{methods:{DOMAIN:{name:'Domain Sending',active:true,sources:[{kind:'STANDALONE',product:'DOMAIN'}]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:true,sources:[{kind:'INCLUDED',product:'DOMAIN'}]}}},'/api/workspaces/qa/deliverability/domains':{items:[]},'/api/workspaces/qa/deliverability/diagnostics':{items:[]},'/api/workspaces/qa/deliverability/alerts':{items:[],total:0,page:1,pageSize:25},'/api/workspaces/qa/deliverability/reputation':{domains:[],reports:[],limitations:[]},
  };
  if(!(p in replies))throw Error('Unexpected UI fixture route: '+p);return route.fulfill({json:replies[p]});
 });
 return {searches};
}
const noOverflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
const shots=process.env.UI_SHOTS_DIR,widths=(process.env.UI_SHOT_WIDTHS||'375,768,1280,1440').split(',').map(Number);

// Visual capture across themes and widths (also asserts no horizontal overflow).
for(const theme of ['light','dark'])for(const width of widths)test(`visual ${theme} ${width}px: domains, onboarding modal and contacts`,async({page})=>{
 await page.setViewportSize({width,height:width<700?812:900});await fixture(page,{theme,onboarding:()=>status({senders:[{id:'s1',email:'eshah@news.example.test',verificationStatus:'MAILBOX_CONFIRMED'},{id:'s2',email:'team@news.example.test',verificationStatus:'PENDING'}]})});
 const shot=async(name:string)=>{if(shots)await page.screenshot({path:`${shots}/${theme}-${width}-${name}.png`});};
 await page.goto('/#sending');await page.getByRole('tab',{name:'Domain Management',exact:true}).click();await expect(page.getByRole('button',{name:'Set up sending domain',exact:true})).toBeVisible();expect(await noOverflow(page)).toBe(true);await shot('1-domains');
 await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog.getByLabel('Business domain',{exact:true})).toBeVisible();await shot('2-modal-start');
 await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 const region=dialog.getByRole('region',{name:'Required domain records'});await expect(region).toContainText('DKIM signing key');await region.scrollIntoViewIfNeeded();expect(await noOverflow(page)).toBe(true);await shot('3-modal-records');
 await dialog.getByRole('button',{name:/^Sender email/}).click();const senders=dialog.getByRole('region',{name:'Sender setup'});await senders.scrollIntoViewIfNeeded();expect(await noOverflow(page)).toBe(true);await shot('4-modal-senders');
 await dialog.getByRole('button',{name:'Close domain setup'}).click();
 await page.goto('/#contacts');await expect(page.locator('#contact-search')).toBeVisible();await expect(page.getByText('ada@acme.test')).toBeVisible();expect(await noOverflow(page)).toBe(true);await shot('5-contacts');
});

// ---- Contacts: dedicated Search button ----
async function openContacts(page:Page,width=1440,theme='light'){await page.setViewportSize({width,height:900});const f=await fixture(page,{theme});await page.goto('/#contacts');await expect(page.getByText('ada@acme.test')).toBeVisible();return f;}
const rows=(page:Page)=>page.locator('.data-table tbody tr');

test('Contacts: typing alone does not search; Enter and the Search button apply the same server-side search',async({page})=>{
 const {searches}=await openContacts(page);const input=page.getByRole('searchbox',{name:'Search contacts by email, name, or company'}),button=page.getByRole('button',{name:'Search',exact:true});
 await expect(page.getByRole('search',{name:'Search contacts'})).toBeVisible();await expect(button).toBeVisible();
 const before=searches.length;await input.fill('navy');await page.waitForTimeout(600);expect(searches.length).toBe(before);await expect(rows(page)).toHaveCount(3);
 await input.press('Enter');await expect(rows(page)).toHaveCount(1);await expect(rows(page).first()).toContainText('grace@navy.test');const viaEnter=await rows(page).allInnerTexts();expect(searches.at(-1)).toBe('navy');
 await input.fill('');await expect(rows(page)).toHaveCount(3);expect(searches.at(-1)).toBe('');
 await input.fill('navy');await button.click();await expect(rows(page)).toHaveCount(1);expect(await rows(page).allInnerTexts()).toEqual(viaEnter);
 const settled=searches.length;await button.click();await button.click();await input.press('Enter');await page.waitForTimeout(500);expect(searches.length).toBe(settled);
 for(const [q,email] of [['Acme','ada@acme.test'],['lovelace','ada@acme.test'],['kernel.test','linus@kernel.test']] as const){await input.fill(q);await button.click();await expect(rows(page)).toHaveCount(1);await expect(rows(page).first()).toContainText(email);}
});

for(const width of [375,768])test(`Contacts ${width}px: search controls fit without overflow and stay keyboard operable`,async({page})=>{
 await openContacts(page,width,'dark');const input=page.locator('#contact-search'),button=page.getByRole('button',{name:'Search',exact:true});
 const a=await input.boundingBox(),b=await button.boundingBox();expect(a&&b).toBeTruthy();expect(Math.abs((a!.y+a!.height/2)-(b!.y+b!.height/2))).toBeLessThan(4);expect(b!.x).toBeGreaterThan(a!.x+a!.width-1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await input.focus();await page.keyboard.type('grace');await page.keyboard.press('Tab');await expect(button).toBeFocused();await page.keyboard.press('Enter');await expect(rows(page)).toHaveCount(1);
});

// ---- Domains CTA and onboarding modal ----
test('Domains: Set up sending domain is the single primary action; Add domain stays secondary',async({page})=>{
 await fixture(page);await page.goto('/#sending');await page.getByRole('tab',{name:'Domain Management',exact:true}).click();const cta=page.getByRole('button',{name:'Set up sending domain',exact:true});
 await expect(cta).toHaveClass(/button-primary/);await expect(page.getByRole('button',{name:'Add domain',exact:true})).toHaveClass(/button-secondary/);
 await expect(page.locator('.sending-heading-actions .button-primary')).toHaveCount(1);const box=await cta.boundingBox();expect(box!.height).toBeGreaterThanOrEqual(38);
 await cta.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');await expect(cta).toBeFocused();expect(await cta.evaluate(e=>getComputedStyle(e).outlineStyle)).not.toBe('none');
});

const twoSenders=()=>status({senders:[{id:'s1',email:'eshah@news.example.test',verificationStatus:'MAILBOX_CONFIRMED'},{id:'s2',email:'team@news.example.test',verificationStatus:'PENDING'}]});
for(const theme of ['light','dark'])test(`onboarding modal ${theme}: labeled, visible controls, one submission, sticky close, copyable long DNS values`,async({page})=>{
 await page.setViewportSize({width:1280,height:800});let posts=0;await fixture(page,{theme,onboarding:twoSenders});
 await page.route('**/api/workspaces/qa/sending/onboarding',async route=>{if(route.request().method()!=='POST')return route.fallback();posts++;await new Promise(r=>setTimeout(r,300));return route.fulfill({json:twoSenders()});});
 await page.route('**/api/workspaces/qa/sending/identities/*/verify',()=>{throw Error('UI test must never request a confirmation email')});
 await page.goto('/#sending');await page.getByRole('tab',{name:'Domain Management',exact:true}).click();await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set up your sending domain'});
 const input=dialog.getByLabel('Business domain',{exact:true});await expect(input).toHaveAttribute('id','onboarding-domain');await expect(dialog.locator('label[for="onboarding-domain"]')).toHaveText('Business domain');await expect(input).toHaveAttribute('aria-describedby','onboarding-domain-help');await expect(dialog.getByText('Required').first()).toBeVisible();
 const border=await input.evaluate(e=>getComputedStyle(e).borderTopColor);expect(border).toBe(theme==='light'?'rgb(125, 138, 159)':'rgb(91, 108, 136)');
 await input.focus();expect(await input.evaluate(e=>getComputedStyle(e).boxShadow)).not.toBe('none');
 await input.fill('news.example.test');const go=dialog.getByRole('button',{name:'Continue with guided setup',exact:true});await go.dblclick();await expect(dialog.getByRole('region',{name:'Required domain records'})).toBeVisible();expect(posts).toBe(1);
 // Phase 7B: the ownership record is on its own step; email-authentication records are on step 3.
 const list=dialog.getByRole('region',{name:'Required domain records'}).locator('article');await expect(list).toHaveCount(2);
 for(const term of ['Type','Name','Value','TTL'])await expect(list.nth(0).getByText(term,{exact:true})).toBeVisible();await expect(list.nth(1).getByText('Priority',{exact:true})).toBeVisible();
 await expect(list.nth(0).locator('.badge')).toHaveText('Waiting for verification');await expect(list.nth(1).locator('.badge')).toHaveText('Needs attention');
 const dkim=list.nth(0);await dkim.getByText('Show value',{exact:true}).click();const value=dkim.locator('.dns-value-toggle code');await expect(value).toBeVisible();expect(await value.textContent()).toBe(records[1].value);
 expect(await value.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(v:string)=>{(window as any).__copied=v}}}));await dialog.getByRole('button',{name:'Copy record 2 value',exact:true}).click();await expect(dialog.getByText('Copied Value 2.',{exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as any).__copied)).toBe(records[1].value);
 await dialog.getByRole('button',{name:/^Verify ownership/}).click();await expect(dialog.getByRole('region',{name:'Ownership record'}).locator('article .badge')).toHaveText('Verified');
 await dialog.getByRole('button',{name:/^Confirm your mailbox/}).click();const senders=dialog.getByRole('region',{name:'Confirm your sender mailbox'});await senders.scrollIntoViewIfNeeded();await expect(senders).toContainText('does not test SPF, DKIM or DMARC');const items=senders.locator('.sender-row');await expect(items.nth(0)).toContainText('Mailbox confirmed');await expect(items.nth(0).locator('.badge')).toHaveText('Confirmed');await expect(items.nth(1).locator('.badge')).toHaveText('Pending');
 await expect(items.nth(1).getByRole('button',{name:'Email me a confirmation link'})).toBeDisabled();await expect(items.nth(0).getByRole('button')).toHaveCount(0);
 await dialog.locator('.onboarding-content').evaluate(e=>e.scrollTo(0,e.scrollHeight));await expect(dialog.getByRole('button',{name:'Close domain setup'})).toBeInViewport();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
});

test('onboarding modal 375px: content scrolls inside the sheet without clipping actions',async({page})=>{
 await page.setViewportSize({width:375,height:700});await fixture(page,{theme:'dark'});await page.goto('/#sending');await page.getByRole('tab',{name:'Domain Management',exact:true}).click();await page.getByRole('button',{name:'Set up sending domain',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Business domain',{exact:true}).fill('news.example.test');await dialog.getByRole('button',{name:'Continue with guided setup',exact:true}).click();
 await dialog.getByRole('button',{name:/^Sender email/}).click();const save=dialog.getByRole('button',{name:'Save sender address',exact:true});await save.scrollIntoViewIfNeeded();await expect(save).toBeInViewport();await expect(dialog.getByLabel('From email',{exact:true})).toHaveValue('hello@news.example.test');
 const box=await dialog.boundingBox();expect(box!.y).toBeGreaterThanOrEqual(0);expect(box!.y+box!.height).toBeLessThanOrEqual(701);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
