import {test,expect,type Page} from '@playwright/test';

// Sidebar sections + horizontal section tabs. Every existing page id/hash is preserved and each tab
// mounts the existing feature component. Mocked APIs only: every write is refused and recorded, so no
// campaign, schedule, automation, suppression or contact change can happen. Nothing leaves the browser.
type Tab={id:string;tab:string;title:string;marker:string};
const SECTIONS:{label:string;tabs:Tab[]}[]=[
 {label:'Overview',tabs:[{id:'overview',tab:'',title:'Overview',marker:'section.dashboard-content'}]},
 {label:'Getting started',tabs:[{id:'onboarding',tab:'Setup guide',title:'Getting started',marker:'section.google-onboarding'},{id:'sending',tab:'Sending infrastructure',title:'Sending infrastructure',marker:'section.sending-workspace'}]},
 {label:'Audience',tabs:[{id:'contacts',tab:'Contacts',title:'Contacts',marker:'section.table-panel form[role="search"]'},{id:'segments',tab:'Segments',title:'Audience segments',marker:'h2:text-is("Dynamic audience segments")'},{id:'advanced-audiences',tab:'Intelligence',title:'Audience intelligence',marker:'section.evidence-studio'},{id:'tags',tab:'Tags',title:'Tags',marker:'h2:text-is("Contact tags")'},{id:'verification',tab:'Email verification',title:'Email verification',marker:'.verification-workspace'},{id:'imports',tab:'Import history',title:'Import history',marker:'section.import-layout'}]},
 {label:'Campaigns',tabs:[{id:'campaigns',tab:'All campaigns',title:'Campaigns',marker:'section.campaign-workspace'},{id:'experiments',tab:'Experiments / A/B',title:'Experiments',marker:'section.evidence-studio'},{id:'optimization',tab:'Optimization',title:'Optimization',marker:'section.evidence-studio .eyebrow:text-is("OPTIMIZATION CENTER")'}]},
 {label:'Automations',tabs:[{id:'automations',tab:'',title:'Automations',marker:'section.automation-workspace'}]},
 {label:'Analytics',tabs:[{id:'analytics',tab:'Overview',title:'Analytics',marker:'main.page-content > section'},{id:'deliverability',tab:'Deliverability center',title:'Deliverability center',marker:'main.page-content > section'},{id:'alerts',tab:'Health alerts',title:'Health alerts',marker:'main.page-content > section'}]},
 {label:'Sender reputation',tabs:[{id:'reputation',tab:'Reputation overview',title:'Sender reputation',marker:'main.page-content > section'},{id:'suppressions',tab:'Suppression list',title:'Suppression list',marker:'h2:text-is("Suppression list")'}]},
];
const ALL=SECTIONS.flatMap(s=>s.tabs.map(t=>({...t,section:s.label,multi:s.tabs.length>1})));
const MOVED=['Audience intelligence','Experiments','Optimization','Sending infrastructure','Deliverability center','Health alerts','Contacts','Audience segments','Email verification','Tags','Import history','Suppression list'];

type Log={requests:string[];writes:string[];errors:string[]};
async function fixture(page:Page,{theme='light',role='OWNER',workspaces=[{id:'qa',name:'QA workspace'}]}:{theme?:string;role?:string;workspaces?:{id:string;name:string}[]}={}){
 const log:Log={requests:[],writes:[],errors:[]};
 await page.context().addCookies([{name:'saas_session',value:'qa-fixture',url:'http://127.0.0.1:3105'}]); // signed-in browser: / opens the application, not the public landing page
 page.on('pageerror',e=>log.errors.push(e.message));
 await page.addInitScript(t=>localStorage.setItem('campaignos-theme',t),theme);
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in navigation fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
  const m=request.method(),p=url.pathname;log.requests.push(m+' '+p+url.search);
  if(m!=='GET'){log.writes.push(m+' '+p);return route.fulfill({status:500,json:{message:'Writes are disabled in the navigation fixture'}});}
  if(p==='/api/auth/me')return route.fulfill({json:{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}});
  if(p==='/api/workspaces')return route.fulfill({json:workspaces.map(w=>({role,workspace:{...w,slug:w.id}}))});
  const w=p.match(/^\/api\/workspaces\/([^/]+)(\/.*)$/);if(!w)return route.fulfill({status:404,json:{message:'Not in fixture'}});
  const [,ws,rest]=w;const name=workspaces.find(x=>x.id===ws)?.name||ws;
  const replies:Record<string,unknown>={
   '/summary':{members:1,contacts:2,subscribed:1,unsubscribed:1,segments:1,campaigns:1,recentImports:0,recentContacts:[],recentImportJobs:[]},
   '/members':[{id:'m',role,status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
   '/contacts':{items:[{id:'k1',email:`ada@${ws}.test`,firstName:'Ada',lastName:null,company:'Acme',phone:null,status:'SUBSCRIBED',createdAt:'2026-11-20T10:00:00Z',tags:[],verificationStatus:'VALID',verifiedAt:null}],total:1},
   '/tags':[{id:'t1',name:`VIP ${name}`,color:'#3B82F6',_count:{contacts:1}}],
   '/segments':[{id:'s1',name:`Engaged ${name}`,description:null,filterJson:{logic:'AND',conditions:[{field:'status',operator:'equals',value:'SUBSCRIBED'}]},estimatedContacts:1,updatedAt:'2026-11-20T10:00:00Z'}],
   '/contacts/imports':[],'/suppressions':{items:[{id:'x1',email:'gone@example.test',reason:'hard_bounce',source:'provider',createdAt:'2026-11-19T10:00:00Z'}],total:1},
   '/campaigns':{items:[],total:0,page:1,pageSize:20,counts:{}},'/campaigns/senders':{items:[]},'/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
   '/segments/advanced':{items:[],total:0},'/segments/advanced/options':{campaigns:[],workflows:[],segments:[]},
   '/experiments':{items:[],total:0},'/experiments/options':{campaigns:[],metrics:[],segments:[],templates:[]},
   '/optimization/recommendations':{items:[],total:0,eligible:0,segmentId:null},'/optimization/audience':{statuses:[{status:'SUBSCRIBED',_count:1}],growth:[],automation:[],consent:[],tags:[],verification:[],segmentHistory:[],segmentPopulation:[]},
   '/onboarding':{workspace:{id:ws,name},progress:{currentStep:1,completedSteps:[],paused:false},accounts:[],configuration:{configured:false,callbackUri:null,sendingEnabled:false,testMode:true,scope:'https://www.googleapis.com/auth/gmail.send',limits:{perDay:50,perMinute:6,maxCampaign:50},liveOAuthVerified:false,observability:''},templates:[],contacts:2,consentedContacts:1,campaign:null,readiness:null},
   '/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://app.example.test'},
   '/sending/domains':{items:[{id:'d1',domain:`news.${ws}.test`,status:'VERIFIED'}]},'/sending/relays':{items:[]},'/sending/identities':{items:[]},'/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
  };
  if(rest in replies)return route.fulfill({json:replies[rest]});
  return route.fulfill({status:404,json:{message:'Not available in navigation fixture'}});
 });
 return log;
}
const shots=process.env.UI_SHOTS_DIR;
const shot=async(page:Page,name:string)=>{if(!shots)return;await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.screenshot({path:`${shots}/${name}.png`});};
const mainNav=(page:Page)=>page.getByRole('navigation',{name:'Main navigation'});
const tabsNav=(page:Page,section:string)=>page.getByRole('navigation',{name:section+' sections'});
const noOverflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
async function expectAt(page:Page,t:(typeof ALL)[number]){
 await expect(page).toHaveURL(t.id==='overview'?/\/(#overview)?$/:new RegExp('#'+t.id+'$')); // Overview has no hash on first load, as before
 await expect(page.locator('h1')).toHaveText(t.title);
 await expect(page.locator(t.marker).first()).toBeVisible();
 if((page.viewportSize()?.width||1280)>800)await expect(mainNav(page).getByRole('button',{name:new RegExp('^'+t.section.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))})).toHaveAttribute('aria-current','page');
 if(t.multi){const nav=tabsNav(page,t.section);await expect(nav.getByRole('button',{name:t.tab,exact:true})).toHaveAttribute('aria-current','page');await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(page.locator('.breadcrumbs')).toContainText(t.section);}
 else await expect(page.locator('nav.section-tabs')).toHaveCount(0);
 await expect(page.locator('.breadcrumbs strong')).toHaveText(t.title);
}
async function openSection(page:Page,label:string){if((page.viewportSize()?.width||1280)<=800)await page.getByRole('button',{name:'Open navigation'}).click();await mainNav(page).getByRole('button',{name:new RegExp('^'+label)}).click();}

test('sidebar has exactly the seven primary sections in order, plus the existing utilities',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/');
 await expect(mainNav(page).getByRole('button')).toHaveText(['Overview','Getting started','Audience2','Campaigns','Automations','Analytics','Sender reputation']);
 for(const label of MOVED)await expect(mainNav(page).getByRole('button',{name:label,exact:true})).toHaveCount(0);
 await expect(page.locator('.sidebar-bottom').getByRole('button',{name:'Contributors'})).toBeVisible();await expect(page.locator('.sidebar-bottom').getByRole('button',{name:'Workspace settings'})).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Select workspace'})).toBeVisible();await expect(page.locator('.user-card')).toContainText('QA owner');await expect(page.getByRole('button',{name:'Collapse sidebar'})).toBeVisible();
 expect(await mainNav(page).evaluate(e=>e.scrollHeight<=e.clientHeight+1)).toBe(true); // no scrolling needed at 900px
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('every section and tab opens its existing feature with correct active state, title and URL',async({page})=>{
 test.setTimeout(120000);
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/');
 for(const section of SECTIONS){
  await openSection(page,section.label);await expectAt(page,{...section.tabs[0],section:section.label,multi:section.tabs.length>1});
  for(const t of section.tabs.slice(1)){await tabsNav(page,section.label).getByRole('button',{name:t.tab,exact:true}).click();await expectAt(page,{...t,section:section.label,multi:true});}
 }
 // Contributors and Workspace settings are unchanged utility pages without section tabs.
 await page.locator('.sidebar-bottom').getByRole('button',{name:'Contributors'}).click();await expect(page.locator('h1')).toHaveText('Contributors');await expect(page.locator('nav.section-tabs')).toHaveCount(0);
 await page.locator('.sidebar-bottom').getByRole('button',{name:'Workspace settings'}).click();await expect(page.locator('h1')).toHaveText('Workspace settings');
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('old bookmarks and deep links open the same feature inside its new section (and survive refresh)',async({page})=>{
 test.setTimeout(120000);
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);
 for(const t of ALL){await page.goto('/#'+t.id);await page.reload();await expectAt(page,t);}
 await page.goto('/#audience');await page.reload();await expectAt(page,ALL.find(t=>t.id==='contacts')!); // friendly alias
 await page.goto('/#settings');await page.reload();await expect(page.locator('h1')).toHaveText('Workspace settings');
 await page.goto('/#not-a-page');await page.reload();await expect(page.locator('h1')).toHaveText('Overview'); // unknown hashes keep the previous behaviour
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('browser Back/Forward and refresh follow section and tab changes',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/');
 const at=(id:string)=>expectAt(page,ALL.find(t=>t.id===id)!);
 await openSection(page,'Audience');await at('contacts');
 await tabsNav(page,'Audience').getByRole('button',{name:'Segments'}).click();await at('segments');
 await openSection(page,'Campaigns');await at('campaigns');
 await tabsNav(page,'Campaigns').getByRole('button',{name:'Optimization'}).click();await at('optimization');
 await page.goBack();await at('campaigns');await page.goBack();await at('segments');await page.goBack();await at('contacts');
 await page.goForward();await at('segments');await page.reload();await at('segments');
 await page.goForward();await at('campaigns');
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('Getting started: setup guide keeps Google connect state; "Use Custom SMTP" opens the embedded Sending infrastructure tab',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/#onboarding');
 await expectAt(page,ALL.find(t=>t.id==='onboarding')!);
 await expect(page.getByRole('navigation',{name:'Onboarding steps'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Connect with Google'})).toBeDisabled();await expect(page.getByText('Google connection setup is not available yet.',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:/Use Custom SMTP/}).click();
 await expectAt(page,ALL.find(t=>t.id==='sending')!);
 const inner=page.getByRole('tablist',{name:'Sending infrastructure'});for(const name of ['Overview','Domain Management','Domain Sending','Managed Sending','Google Sending','Delivery Status'])await expect(inner.getByRole('tab',{name,exact:false}).first()).toBeVisible();
 await inner.getByRole('tab',{name:'Domain Management'}).click();await expect(page.getByRole('heading',{name:'news.qa.test'})).toBeVisible();
 await tabsNav(page,'Getting started').getByRole('button',{name:'Setup guide'}).click();await expectAt(page,ALL.find(t=>t.id==='onboarding')!);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('Audience: contacts search/sort/pagination controls and actions remain; hidden tabs stop requesting data',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/#contacts');
 const add=page.locator('.page-heading').getByRole('button',{name:'Add contact'});await expect(add).toBeVisible();await expect(page.getByText('ada@qa.test')).toBeVisible();
 await page.getByLabel('Search contacts by email, name, or company').fill('ada');await page.getByRole('button',{name:'Search',exact:true}).click();
 await expect.poll(()=>log.requests.some(r=>r.includes('/contacts?')&&r.includes('search=ada'))).toBe(true);
 await page.getByLabel('Sort contacts').selectOption('email:asc');await expect.poll(()=>log.requests.some(r=>r.includes('sort=email')&&r.includes('direction=asc'))).toBe(true);
 await expect(page.getByRole('button',{name:'Previous'})).toBeDisabled();
 await add.click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('button',{name:'Cancel'}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
 await tabsNav(page,'Audience').getByRole('button',{name:'Segments'}).click();await expect(page.getByText('Engaged QA workspace')).toBeVisible();
 await tabsNav(page,'Audience').getByRole('button',{name:'Tags'}).click();await expect(page.getByText('VIP QA workspace')).toBeVisible();
 const before=log.requests.length;await page.waitForTimeout(2500);
 expect(log.requests.slice(before).filter(r=>r.includes('/contacts?')||r.includes('/segments'))).toEqual([]); // nothing polls from hidden tabs
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('switching tabs loads each feature once; switching workspace keeps the tab and only queries the new workspace',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page,{workspaces:[{id:'qa',name:'QA workspace'},{id:'other',name:'Other workspace'}]});await page.goto('/#segments');
 await expect(page.getByText('Engaged QA workspace')).toBeVisible();
 log.requests.length=0;await tabsNav(page,'Audience').getByRole('button',{name:'Import history'}).click();await expect(page.locator('section.import-layout')).toBeVisible();await page.waitForTimeout(500);
 expect(log.requests.filter(r=>r==='GET /api/workspaces/qa/contacts/imports')).toHaveLength(1);
 await tabsNav(page,'Audience').getByRole('button',{name:'Segments'}).click();await expect(page.getByText('Engaged QA workspace')).toBeVisible();
 log.requests.length=0;await page.getByRole('combobox',{name:'Select workspace'}).selectOption('other');
 await expect(page.getByText('Engaged Other workspace')).toBeVisible();await expect(page.getByText('Engaged QA workspace')).toHaveCount(0);
 await expectAt(page,ALL.find(t=>t.id==='segments')!);await page.waitForTimeout(500);
 expect(log.requests.filter(r=>r.includes('/workspaces/qa/'))).toEqual([]);expect(log.requests.some(r=>r.includes('/workspaces/other/segments'))).toBe(true);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('restricted roles: analysts still reach every section but get no edit or suppression actions',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page,{role:'ANALYST'});await page.goto('/#contacts');
 await expect(page.locator('h1')).toHaveText('Contacts');await expect(page.getByRole('button',{name:'Add contact'})).toHaveCount(0);
 await tabsNav(page,'Audience').getByRole('button',{name:'Segments'}).click();await expect(page.getByRole('button',{name:'Create segment'})).toHaveCount(0);
 await tabsNav(page,'Audience').getByRole('button',{name:'Tags'}).click();await expect(page.getByRole('button',{name:'Create tag'})).toHaveCount(0);
 await openSection(page,'Sender reputation');await tabsNav(page,'Sender reputation').getByRole('button',{name:'Suppression list'}).click();
 await expect(page.getByText('gone@example.test')).toBeVisible();await expect(page.getByRole('button',{name:'Suppress an address'})).toHaveCount(0);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('owners keep the existing suppression action and it still requires the confirmation form',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/#suppressions');
 await page.getByRole('button',{name:'Suppress an address'}).click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();await expect(dialog.getByText('Suppression is permanent',{exact:false})).toBeVisible();
 await dialog.getByRole('button',{name:'Cancel'}).click();await expect(dialog).toHaveCount(0);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('campaigns section opens list, experiments and optimization without creating, scheduling or sending anything',async({page})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/#campaigns');
 await expect(page.locator('section.campaign-workspace')).toBeVisible();await expect(page.getByRole('tablist',{name:'Campaign status'})).toBeVisible();
 for(const tab of ['Experiments / A/B','Optimization','All campaigns'])await tabsNav(page,'Campaigns').getByRole('button',{name:tab,exact:true}).click();
 await expect(page.locator('section.campaign-workspace')).toBeVisible();await page.waitForTimeout(1000);
 expect(log.writes).toEqual([]);expect(log.requests.filter(r=>/\/(send|schedule|arm|resume|dispatch)(\?|$)/.test(r))).toEqual([]);expect(log.errors).toEqual([]);
});

for(const theme of ['light','dark'] as const){
 test(`mobile 390px ${theme}: drawer sections, scrollable tab strip, no page overflow`,async({page})=>{
  await page.setViewportSize({width:390,height:844});const log=await fixture(page,{theme});await page.goto('/');
  await openSection(page,'Audience');await expect(page.getByRole('dialog',{name:'Workspace navigation'})).toHaveCount(0);await expectAt(page,ALL.find(t=>t.id==='contacts')!);
  const track=page.locator('.section-tabs-track');expect(await track.evaluate(e=>e.scrollWidth>e.clientWidth)).toBe(true);expect(await noOverflow(page)).toBe(true);
  await shot(page,`nav-mobile-audience-${theme}`);
  const last=tabsNav(page,'Audience').getByRole('button',{name:'Import history'});await last.scrollIntoViewIfNeeded();await last.click();await expectAt(page,ALL.find(t=>t.id==='imports')!);
  await expect(last).toBeInViewport();expect(await page.evaluate(()=>scrollX)).toBe(0);expect(await noOverflow(page)).toBe(true);
  const box=(await last.boundingBox())!;expect(box.height).toBeGreaterThanOrEqual(40);
  for(const s of SECTIONS){await openSection(page,s.label);await expectAt(page,{...s.tabs[0],section:s.label,multi:s.tabs.length>1});expect(await noOverflow(page)).toBe(true);}
  await page.goto('/#sending');await page.reload();await expectAt(page,ALL.find(t=>t.id==='sending')!);expect(await noOverflow(page)).toBe(true);await shot(page,`nav-mobile-sending-${theme}`);
  expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
 });

 test(`desktop 1280px ${theme}: tab strip styling, keyboard focus and collapsed sidebar`,async({page})=>{
  await page.setViewportSize({width:1280,height:860});const log=await fixture(page,{theme});await page.goto('/#deliverability');
  await expectAt(page,ALL.find(t=>t.id==='deliverability')!);
  const active=tabsNav(page,'Analytics').locator('[aria-current="page"]'),idle=tabsNav(page,'Analytics').getByRole('button',{name:'Health alerts'});
  const [a,i]=await Promise.all([active.evaluate(e=>({color:getComputedStyle(e).color,bar:getComputedStyle(e,'::after').backgroundColor})),idle.evaluate(e=>({color:getComputedStyle(e).color,bar:getComputedStyle(e,'::after').backgroundColor}))]);
  expect(a.color).not.toBe(i.color);expect(a.bar).not.toBe('rgba(0, 0, 0, 0)');expect(i.bar).toBe('rgba(0, 0, 0, 0)');
  await idle.focus();await page.keyboard.press('Enter');await expectAt(page,ALL.find(t=>t.id==='alerts')!);await expect(idle).toBeFocused();
  expect(await noOverflow(page)).toBe(true);await shot(page,`nav-desktop-analytics-${theme}`);
  await page.goto('/#contacts');await page.reload();await expectAt(page,ALL.find(t=>t.id==='contacts')!);await shot(page,`nav-desktop-audience-${theme}`);
  await page.getByRole('button',{name:'Collapse sidebar'}).click();const nav=mainNav(page);await expect(nav.getByRole('button')).toHaveCount(7);
  await nav.getByRole('button',{name:'Campaigns'}).click();await expectAt(page,ALL.find(t=>t.id==='campaigns')!);await expect(nav.getByRole('button',{name:'Campaigns'})).toHaveAttribute('title','Campaigns');
  await shot(page,`nav-desktop-collapsed-${theme}`);await page.getByRole('button',{name:'Expand sidebar'}).click();
  expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
 });
}

test('sidebar logo opens the public website in a new tab and leaves the dashboard as it is',async({page,context})=>{
 await page.setViewportSize({width:1280,height:900});const log=await fixture(page);await page.goto('/#campaigns');
 await expect(page.locator('.app-shell')).toBeVisible();
 const link=page.locator('.sidebar .brand-row a.brand-home-link');
 await expect(link).toHaveAttribute('href','/home');await expect(link).toHaveAttribute('target','_blank');await expect(link).toHaveAttribute('rel',/noopener/);
 await expect(link).toHaveAccessibleName('EmailGenZ website (opens in a new tab)');
 expect(await link.evaluate(e=>getComputedStyle(e).cursor)).toBe('pointer');
 // Logo artwork and size are unchanged by the link.
 const art=link.locator('.brand-art:visible');await expect(art).toHaveCount(1);expect(Math.round((await art.boundingBox())!.height)).toBe(30);
 const [site]=await Promise.all([context.waitForEvent('page'),link.click()]);
 await site.waitForLoadState('domcontentloaded');expect(new URL(site.url()).pathname).toBe('/home');
 await expect(site.getByRole('heading',{level:1})).toContainText('Email Marketing.');await expect(site.locator('.app-shell')).toHaveCount(0);
 await site.close();
 // The dashboard tab is untouched: same page, same route, no navigation.
 await expect(page).toHaveURL(/#campaigns$/);await expect(page.locator('.app-shell')).toBeVisible();
 // Collapsed sidebar: the icon logo is the same link.
 await page.getByRole('button',{name:'Collapse sidebar'}).click();
 await expect(link).toHaveAttribute('href','/home');await expect(link.locator('.brand-logo-icon')).toBeVisible();
 await page.getByRole('button',{name:'Expand sidebar'}).click();
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('mobile navigation drawer logo is the same new-tab website link',async({page})=>{
 await page.setViewportSize({width:390,height:844});await fixture(page);await page.goto('/#overview');
 await page.getByRole('button',{name:'Open navigation'}).click();
 const link=page.locator('.sidebar .brand-row a.brand-home-link');
 await expect(link).toBeVisible();await expect(link).toHaveAttribute('href','/home');await expect(link).toHaveAttribute('target','_blank');
});
