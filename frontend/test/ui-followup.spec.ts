import {test,expect,type Page,type Locator} from '@playwright/test';

// V9 follow-up: Add domain dialog, sidebar scrolling, themed selects (Campaigns sort,
// Audience intelligence rule builder). Mocked APIs only; nothing leaves the browser.
const campaigns=[
 {id:'c1',name:'Bravo launch',subject:'B',status:'DRAFT',version:1,createdAt:'2026-11-10T10:00:00Z',updatedAt:'2026-11-21T10:00:00Z',scheduledAt:null,senderName:'QA'},
 {id:'c2',name:'Alpha digest',subject:'A',status:'APPROVED',version:2,createdAt:'2026-11-12T10:00:00Z',updatedAt:'2026-11-20T10:00:00Z',scheduledAt:'2026-12-02T10:00:00Z',senderName:'QA'},
 {id:'c3',name:'Charlie promo',subject:'C',status:'DRAFT',version:1,createdAt:'2026-11-15T10:00:00Z',updatedAt:'2026-11-19T10:00:00Z',scheduledAt:'2026-12-01T10:00:00Z',senderName:'QA'},
];
async function fixture(page:Page,{theme='light'}:{theme?:string}={}){
 const log={campaignSorts:[] as string[],previews:[] as any[],domains:[] as any[],writes:[] as string[]};
 await page.addInitScript(t=>localStorage.setItem('campaignos-theme',t),theme);
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in UI fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
  const p=url.pathname,m=request.method();
  if(p==='/api/workspaces/qa/campaigns'&&m==='GET'){const field=url.searchParams.get('sort')||'updatedAt',dir=url.searchParams.get('direction')||'desc';log.campaignSorts.push(field+':'+dir);const items=[...campaigns].sort((a:any,b:any)=>{const x=a[field]??'',y=b[field]??'';return (x<y?-1:x>y?1:0)*(dir==='asc'?1:-1);});return route.fulfill({json:{items,total:items.length,page:1,pageSize:20,counts:{DRAFT:2,APPROVED:1}}});}
  if(p==='/api/workspaces/qa/segments/advanced/preview'&&m==='POST'){const body=request.postDataJSON();log.previews.push(body);return route.fulfill({json:{total:1,eligible:1,excluded:0,page:1,pageSize:25,calculatedAt:'2026-11-23T10:00:00Z',sample:[{id:'k1',email:'ada@acme.test',status:'SUBSCRIBED',exclusion:null}]}});}
  if(p==='/api/workspaces/qa/sending/domains'&&m==='POST'){log.domains.push(request.postDataJSON());return route.fulfill({json:{id:'d2',domain:'news.acme.test',status:'PENDING'}});}
  if(m!=='GET'){log.writes.push(m+' '+p);return route.fulfill({status:500,json:{message:'Unexpected write in UI fixture: '+p}});}
  const replies:Record<string,unknown>={
   '/api/auth/me':{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}},
   '/api/auth/config':{registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false},
   '/api/workspaces':[{role:'OWNER',workspace:{id:'qa',name:'QA workspace',slug:'qa'}}],
   '/api/workspaces/qa/summary':{members:1,contacts:3,subscribed:2,unsubscribed:1,segments:0,campaigns:3,recentImports:0,recentContacts:[],recentImportJobs:[]},
   '/api/workspaces/qa/members':[{id:'qa-member',role:'OWNER',status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
   '/api/workspaces/qa/segments':[],'/api/workspaces/qa/suppressions':{items:[],total:0},'/api/workspaces/qa/tags':[],'/api/workspaces/qa/contacts/imports':[],'/api/workspaces/qa/contacts':{items:[],total:0},
   '/api/workspaces/qa/campaigns/senders':{items:[]},'/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
   '/api/workspaces/qa/segments/advanced':{items:[],total:0},'/api/workspaces/qa/segments/advanced/options':{campaigns:[{id:'c2',name:'Alpha digest'}],workflows:[],segments:[{id:'s1',name:'VIP static'}]},
   '/api/workspaces/qa/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://campaignos.example.test'},
   '/api/workspaces/qa/sending/domains':{items:[{id:'qa-domain',domain:'news.example.test',status:'VERIFIED'}]},
   '/api/workspaces/qa/sending/relays':{items:[]},'/api/workspaces/qa/sending/identities':{items:[]},'/api/workspaces/qa/sending/sender-grants':{enforced:false,items:[]},'/api/workspaces/qa/sending/sender-grants/diagnostics':{enforced:false,checkedJobs:0,wouldBlock:0,items:[]},'/api/workspaces/qa/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
   '/api/workspaces/qa/analytics/overview':{metrics:[],counts:{},states:{},trend:[],providers:[],campaigns:[],pendingChanges:0},'/api/workspaces/qa/analytics/settings':{version:1},'/api/workspaces/qa/analytics/failures':{categories:[],destinations:[],suppressionAudit:[]},
   '/api/workspaces/qa/billing/entitlements':{methods:{DOMAIN:{name:'Domain Sending',active:true,sources:[{kind:'STANDALONE',product:'DOMAIN'}]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:true,sources:[{kind:'INCLUDED',product:'DOMAIN'}]}}},'/api/workspaces/qa/deliverability/domains':{items:[]},'/api/workspaces/qa/deliverability/diagnostics':{items:[]},'/api/workspaces/qa/deliverability/alerts':{items:[],total:0,page:1,pageSize:25},'/api/workspaces/qa/deliverability/reputation':{domains:[],reports:[],limitations:[]},'/api/company/context':{enabled:false,isPlatformStaff:false,companies:[]},
  };
  if(!(p in replies))throw Error('Unexpected UI fixture route: '+p);return route.fulfill({json:replies[p]});
 });
 return log;
}
const shots=process.env.UI_SHOTS_DIR;
const shot=async(page:Page,name:string)=>{if(!shots)return;await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.screenshot({path:`${shots}/${name}.png`});};
const noOverflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
const nav=(page:Page,label:string)=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:label,exact:true}).click();
const SECTION_OF:Record<string,[string,string]>={'Audience intelligence':['Audience','Intelligence'],'Audience segments':['Audience','Segments'],'Email verification':['Audience','Email verification'],'Import history':['Audience','Import history'],Tags:['Audience','Tags'],Contacts:['Audience','Contacts'],Experiments:['Campaigns','Experiments / A/B'],Optimization:['Campaigns','Optimization'],'Sending infrastructure':['Getting started','Sending infrastructure'],'Deliverability center':['Analytics','Deliverability center'],'Health alerts':['Analytics','Health alerts'],'Suppression list':['Sender reputation','Suppression list']};
// Sidebar sections; pages that moved into a section are opened through its horizontal tabs.
async function openPage(page:Page,name:string){const [section,tab]=SECTION_OF[name]||[name,''];if((page.viewportSize()?.width??1440)<=800)await page.getByRole('button',{name:'Open navigation'}).click();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:new RegExp('^'+section)}).click();if(tab)await page.getByRole('navigation',{name:section+' sections'}).getByRole('button',{name:tab,exact:true}).click();}
async function inViewport(page:Page,l:Locator){const b=(await l.boundingBox())!,v=page.viewportSize()!;expect(b.x).toBeGreaterThanOrEqual(0);expect(b.y).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(v.width+1);expect(b.y+b.height).toBeLessThanOrEqual(v.height+1);return b;}
async function openCampaigns(page:Page,theme='light',width=1280){await page.setViewportSize({width,height:900});const log=await fixture(page,{theme});await page.goto('/#campaigns');await expect(page.locator('.campaign-name').filter({hasText:'Bravo launch'})).toBeVisible();return log;}
const names=async(page:Page)=>[...new Set(await page.locator('.campaign-list .campaign-name strong').allInnerTexts())];

// ---------- Themed select: Campaigns sort ----------
test('Campaigns sort: mouse selection keeps API values and sorts results; ARIA reflects state',async({page})=>{
 const log=await openCampaigns(page);const sort=page.getByRole('combobox',{name:'Sort campaigns'});
 await expect(sort).toHaveText('Recently updated');await expect(sort).toHaveAttribute('aria-expanded','false');await expect(sort).toHaveAttribute('aria-haspopup','listbox');
 await sort.click();const list=page.getByRole('listbox',{name:'Sort campaigns'});await expect(list).toBeVisible();await expect(sort).toHaveAttribute('aria-expanded','true');expect(await sort.getAttribute('aria-controls')).toBe(await list.getAttribute('id'));
 await expect(list.getByRole('option')).toHaveText(['Recently updated','Newest first','Name A–Z','Scheduled time']);await expect(list.getByRole('option',{name:'Recently updated'})).toHaveAttribute('aria-selected','true');
 const tb=(await sort.boundingBox())!,lb=await inViewport(page,list);expect(lb.width).toBeGreaterThanOrEqual(tb.width-1);expect(lb.y>=tb.y+tb.height-1||lb.y+lb.height<=tb.y+1).toBe(true); // opens below, or flips above when space is short
 await list.getByRole('option',{name:'Name A–Z'}).click();await expect(list).toHaveCount(0);await expect(sort).toHaveText('Name A–Z');await expect(sort).toBeFocused();
 await expect.poll(()=>log.campaignSorts.at(-1)).toBe('name:asc');await expect.poll(()=>names(page)).toEqual(['Alpha digest','Bravo launch','Charlie promo']);
});

test('Campaigns sort: keyboard (Enter/Space/arrows/Home/End/type-ahead), Escape and click-outside',async({page})=>{
 const log=await openCampaigns(page,'dark');const sort=page.getByRole('combobox',{name:'Sort campaigns'});await sort.focus();
 await page.keyboard.press('ArrowDown');const list=page.getByRole('listbox');await expect(list).toBeVisible();
 const active=async()=>{const id=await sort.getAttribute('aria-activedescendant');return id?page.locator('#'+id).innerText():null;};
 expect(await active()).toBe('Recently updated');await page.keyboard.press('ArrowDown');expect(await active()).toBe('Newest first');await page.keyboard.press('End');expect(await active()).toBe('Scheduled time');await page.keyboard.press('Home');expect(await active()).toBe('Recently updated');
 await page.keyboard.press('Escape');await expect(list).toHaveCount(0);await expect(sort).toHaveText('Recently updated');await expect(sort).toBeFocused();const before=log.campaignSorts.length;
 await page.keyboard.press('Enter');await expect(list).toBeVisible();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(sort).toHaveText('Scheduled time');await expect.poll(()=>log.campaignSorts.at(-1)).toBe('scheduledAt:asc');expect(log.campaignSorts.length).toBeGreaterThan(before);
 await page.keyboard.press(' ');await expect(list).toBeVisible();await page.keyboard.type('n');expect(await active()).toBe('Newest first');await page.keyboard.press(' ');await expect(sort).toHaveText('Newest first');await expect.poll(()=>log.campaignSorts.at(-1)).toBe('createdAt:desc');
 await sort.click();await expect(list).toBeVisible();await page.mouse.click(5,890);await expect(list).toHaveCount(0);await expect(sort).toHaveText('Newest first');
 await sort.click();await page.keyboard.press('Tab');await expect(list).toHaveCount(0);
});

for(const theme of ['light','dark'])for(const width of [375,768,1280,1440])test(`Campaigns sort OPEN ${theme} ${width}px: themed panel inside viewport, no page overflow`,async({page})=>{
 await openCampaigns(page,theme,width);const sort=page.getByRole('combobox',{name:'Sort campaigns'});await sort.click();const list=page.getByRole('listbox');await expect(list).toBeVisible();await page.keyboard.press('ArrowDown');
 await inViewport(page,list);expect(await noOverflow(page)).toBe(true);
 const bg=await list.evaluate(e=>getComputedStyle(e).backgroundColor);expect(bg).toBe(theme==='light'?'rgb(255, 255, 255)':'rgb(26, 39, 60)');
 const opt=list.getByRole('option').nth(1);await expect(opt).toHaveClass(/is-active/);expect(await opt.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(theme==='light'?'rgb(233, 240, 251)':'rgb(38, 55, 90)');
 const center=await list.getByRole('option').first().boundingBox();expect(await page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('[role=option]'),[center!.x+center!.width/2,center!.y+center!.height/2])).toBe(true);
 await shot(page,`sort-open-${theme}-${width}`);
});

// ---------- Themed select: Audience intelligence ----------
async function openAudience(page:Page,theme='light',width=1280){await page.setViewportSize({width,height:900});const log=await fixture(page,{theme});await page.goto('/#campaigns');await openPage(page,'Audience intelligence');await expect(page.getByRole('combobox',{name:'Rule field'}).first()).toBeVisible();return log;}
async function choose(page:Page,combo:Locator,option:string){await combo.click();await page.getByRole('listbox').getByRole('option',{name:option,exact:true}).click();await expect(page.getByRole('listbox')).toHaveCount(0);}

test('Audience rules: field/operator/value/logic selections produce the exact preview filter',async({page})=>{
 const log=await openAudience(page);const field=page.getByRole('combobox',{name:'Rule field'}).first(),operator=page.getByRole('combobox',{name:'Rule operator'}).first();
 await expect(field).toHaveText('status');await expect(operator).toHaveText('equals');await expect(page.getByRole('combobox',{name:'Rule value'}).first()).toHaveText('SUBSCRIBED');
 await choose(page,page.getByRole('combobox',{name:'Rule value'}).first(),'BOUNCED');await page.getByRole('button',{name:'Preview audience'}).click();
 await expect.poll(()=>log.previews.length).toBe(1);expect(log.previews[0].filter).toEqual({logic:'AND',conditions:[{field:'status',operator:'equals',value:'BOUNCED'}]});
 await choose(page,field,'company');await expect(operator).toHaveText('equals');await operator.click();await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['equals','contains','not_equals','starts_with']);
 await page.keyboard.press('End');await page.keyboard.press('Enter');await expect(operator).toHaveText('starts_with');await page.getByLabel('Rule value').first().fill('Acme');
 await choose(page,page.getByRole('combobox',{name:'Group logic at depth 1'}),'Any rule · OR');await page.getByRole('button',{name:'Preview audience'}).click();
 await expect.poll(()=>log.previews.length).toBe(2);expect(log.previews[1].filter).toEqual({logic:'OR',conditions:[{field:'company',operator:'starts_with',value:'Acme'}]});
 await choose(page,operator,'not_equals');await page.getByRole('button',{name:'Preview audience'}).click();await expect.poll(()=>log.previews.length).toBe(3);expect(log.previews[2].filter.conditions[0].operator).toBe('not_equals');
 expect(log.writes).toEqual([]);
});

test('Audience rules: long field list scrolls inside the panel; boolean, static and membership selects keep values',async({page})=>{
 const log=await openAudience(page,'dark');const field=page.getByRole('combobox',{name:'Rule field'}).first();await field.click();const list=page.getByRole('listbox');
 expect(await list.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);expect(await list.evaluate(e=>e.clientHeight)).toBeLessThanOrEqual(322);await inViewport(page,list);
 await page.keyboard.press('End');await expect(list.getByRole('option',{name:'automationActivity'})).toBeInViewport();await page.keyboard.press('Escape');await expect(field).toHaveText('status');
 await choose(page,field,'suppressed');await expect(page.getByRole('combobox',{name:'Rule value'}).first()).toHaveText('Choose evidence');await choose(page,page.getByRole('combobox',{name:'Rule value'}).first(),'No · observed false');
 await choose(page,field,'staticSegment');await expect(page.getByRole('combobox',{name:'Rule operator'}).first()).toHaveText('member');await choose(page,page.getByRole('combobox',{name:'Static audience'}),'VIP static');
 await page.getByRole('button',{name:'Preview audience'}).click();await expect.poll(()=>log.previews.length).toBe(1);expect(log.previews[0].filter.conditions[0]).toEqual({field:'staticSegment',operator:'member',value:'s1'});
 const membership=page.getByRole('combobox',{name:'Membership'});await expect(membership).toHaveText('Dynamic · recalculated rules');await choose(page,membership,'Static · managed contacts');await expect(membership).toHaveText('Static · managed contacts');
});

for(const theme of ['light','dark'])for(const width of [375,1280])test(`Audience selects OPEN ${theme} ${width}px: field, operator and value panels`,async({page})=>{
 await openAudience(page,theme,width);
 for(const [label,name] of [['Rule field','field'],['Rule operator','operator'],['Rule value','value']] as const){const combo=page.getByRole('combobox',{name:label}).first();await combo.scrollIntoViewIfNeeded();await combo.click();const list=page.getByRole('listbox');await expect(list).toBeVisible();await page.keyboard.press('ArrowDown');await inViewport(page,list);expect(await noOverflow(page)).toBe(true);await shot(page,`audience-${name}-open-${theme}-${width}`);await page.keyboard.press('Escape');await expect(list).toHaveCount(0);}
});

// ---------- Add domain dialog ----------
async function openAddDomain(page:Page,theme='light',width=1280){await page.setViewportSize({width,height:900});const log=await fixture(page,{theme});await page.goto('/#sending');await page.getByRole('tab',{name:'Domain Management',exact:true}).click();await page.getByRole('button',{name:'Add domain',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Add domain'});await expect(dialog).toBeVisible();return {log,dialog};}

for(const theme of ['light','dark'])test(`Add domain ${theme}: labels above full-width controls, separate DKIM help, field errors, save and cancel`,async({page})=>{
 const {log,dialog}=await openAddDomain(page,theme);const domain=dialog.getByLabel('Domain name',{exact:true}),dkim=dialog.getByLabel('DKIM selector',{exact:true});
 const lab=(await dialog.locator('label[for="add-domain-name"]').boundingBox())!,inp=(await domain.boundingBox())!,dk=(await dkim.boundingBox())!,help=(await dialog.locator('#add-domain-dkim-help').boundingBox())!;
 expect(lab.y+lab.height).toBeLessThanOrEqual(inp.y+1);expect(Math.abs(inp.width-dk.width)).toBeLessThan(1);expect(Math.abs(inp.x-dk.x)).toBeLessThan(1);expect(inp.height).toBeGreaterThanOrEqual(40);expect(help.y).toBeGreaterThanOrEqual(dk.y+dk.height);expect(Math.abs(help.width-dk.width)).toBeLessThan(1);
 await expect(dialog.locator('#add-domain-dkim-help')).toContainText('Use the selector supplied by your sending provider.');await expect(dkim).toHaveAttribute('aria-describedby',/add-domain-dkim-help/);
 expect(await domain.evaluate(e=>getComputedStyle(e).borderTopColor)).toBe(theme==='light'?'rgb(125, 138, 159)':'rgb(91, 108, 136)');
 await shot(page,`add-domain-${theme}-1280`);
 await dialog.getByRole('button',{name:'Save configuration',exact:true}).click();await expect(dialog.locator('#add-domain-name-error')).toBeVisible();await expect(domain).toHaveAttribute('aria-invalid','true');await expect(domain).toBeFocused();await expect(domain).toHaveAttribute('aria-describedby',/add-domain-name-error/);expect(log.domains).toHaveLength(0);
 await shot(page,`add-domain-error-${theme}-1280`);
 await domain.fill('news.acme.test');await expect(dialog.locator('#add-domain-name-error')).toHaveCount(0);await expect(domain).not.toHaveAttribute('aria-invalid','true');
 await dkim.fill('');await dialog.getByRole('button',{name:'Save configuration',exact:true}).click();await expect(dialog.locator('#add-domain-dkim-error')).toBeVisible();await dkim.fill('resend');
 await dialog.getByRole('button',{name:'Save configuration',exact:true}).click();await expect(dialog).toHaveCount(0);expect(log.domains).toEqual([{domain:'news.acme.test',dkimSelector:'resend'}]);
 await page.getByRole('button',{name:'Add domain',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);expect(log.domains).toHaveLength(1);expect(log.writes).toEqual([]);
});

for(const theme of ['light','dark'])test(`Add domain ${theme} 375px: stacked layout, sticky actions, no overflow`,async({page})=>{
 await page.setViewportSize({width:375,height:640});const {dialog}=await openAddDomain(page,theme,375);await page.setViewportSize({width:375,height:640});
 await inViewport(page,dialog.getByRole('button',{name:'Save configuration',exact:true}));await inViewport(page,dialog.getByRole('button',{name:'Close dialog'}));expect(await noOverflow(page)).toBe(true);expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
 await shot(page,`add-domain-${theme}-375`);
});

// ---------- Sidebar scrolling ----------
for(const theme of ['light','dark'])for(const height of [600,768,900])test(`Sidebar ${theme} ${height}px: navigation scrolls independently with a visible scrollbar`,async({page})=>{
 await page.setViewportSize({width:1280,height});await fixture(page,{theme});await page.goto('/#campaigns');await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
 // One scroll area holds both navigation groups (Main and Company); neither group scrolls on its own.
 const list=page.locator('.sidebar-scroll');await expect(list.getByRole('navigation')).toHaveCount(2);
 for(const nav of await page.locator('.sidebar nav').all())expect(await nav.evaluate(e=>getComputedStyle(e).overflowY)).toBe('visible');
 expect(await page.locator('.sidebar').evaluate(e=>[...e.querySelectorAll('*')].filter(x=>/auto|scroll/.test(getComputedStyle(x).overflowY)&&x.scrollHeight>x.clientHeight+1).length)).toBeLessThanOrEqual(1);
 const company=page.getByRole('navigation',{name:'Company'}).getByRole('button',{name:'Company Campaigns',exact:true});await expect(company).toBeVisible();expect(await company.locator('span').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true); // short label, not clipped
 const m=await list.evaluate((e:HTMLElement)=>({overflowY:getComputedStyle(e).overflowY,scroll:e.scrollHeight,client:e.clientHeight,bar:e.offsetWidth-e.clientWidth,wide:e.scrollWidth<=e.clientWidth+1}));expect(m.overflowY).toBe('auto');expect(m.wide).toBe(true);
 const footer=page.locator('.sidebar-bottom');await inViewport(page,footer);await inViewport(page,page.locator('.sidebar-workspace'));
 if(m.scroll>m.client){expect(m.bar).toBeGreaterThan(0);
  const box=(await list.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,600);await expect.poll(()=>list.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);expect(await page.evaluate(()=>scrollY)).toBe(0);
  const last=list.getByRole('button').last();await expect(last).toBeInViewport();await list.evaluate(e=>e.scrollTo(0,0));
  await list.getByRole('button').last().focus();await expect(list.getByRole('button').last()).toBeInViewport();}
 await list.evaluate(e=>e.scrollTo(0,0));await shot(page,`sidebar-${theme}-${height}`);
});

test('Sidebar: collapsed and mobile drawer navigation stay reachable without nested scrolling',async({page})=>{
 await page.setViewportSize({width:1280,height:600});await fixture(page,{theme:'dark'});await page.goto('/#campaigns');await page.getByRole('button',{name:'Collapse sidebar'}).click();
 const list=page.getByRole('navigation',{name:'Main navigation'});await list.getByRole('button').last().focus();await expect(list.getByRole('button').last()).toBeInViewport();await page.getByRole('button',{name:'Expand sidebar'}).click();
 await page.setViewportSize({width:375,height:640});await page.getByRole('button',{name:'Open navigation'}).click();const drawer=page.getByRole('dialog',{name:'Workspace navigation'});await expect(drawer).toBeVisible();
 const last=drawer.getByRole('navigation').getByRole('button').last();await last.scrollIntoViewIfNeeded();await expect(last).toBeInViewport();expect(await drawer.evaluate(e=>e.scrollHeight<=e.clientHeight+1)).toBe(true);await last.click();await expect(drawer).toHaveCount(0);
});
