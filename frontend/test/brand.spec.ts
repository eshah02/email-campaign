import {test,expect,type Page} from '@playwright/test';

// EmailGenZ brand: approved envelope logo on auth screens, the workspace shell (sidebar
// expanded/collapsed/mobile), loading state, favicon, app icons, metadata and manifest.
// Mocked APIs only; nothing leaves the browser.
const OLD=/campaign\s?os|campaign\s?gen\s?z|\bCGz\b/i;
const TITLE='EmailGenZ — Email Marketing & Campaign Automation';
const DESCRIPTION='Create, manage, automate and track email campaigns with EmailGenZ, a modern email marketing platform designed for businesses.';
type Theme='light'|'dark';
type Variant='full'|'horizontal'|'icon';
const ART:Record<Variant,{file:string;width:number;height:number}>={full:{file:'emailgenz-logo',width:480,height:326},horizontal:{file:'emailgenz-horizontal',width:656,height:128},icon:{file:'emailgenz-icon',width:320,height:177}};
async function fixture(page:Page,{theme,signedIn}:{theme:Theme;signedIn:boolean}){
 const writes:string[]=[];
 if(signedIn)await page.context().addCookies([{name:'saas_session',value:'qa-fixture',url:'http://127.0.0.1:3105'}]); // signed-in browser: / opens the application, not the public landing page
 await page.addInitScript(t=>localStorage.setItem('campaignos-theme',t),theme);
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked in brand fixture');if(!url.pathname.startsWith('/api/'))return route.continue();
  const p=url.pathname,m=request.method();
  if(m!=='GET'){writes.push(m+' '+p);return route.fulfill({status:500,json:{message:'Unexpected write in brand fixture: '+p}});}
  if(p==='/api/auth/config')return route.fulfill({json:{registrationMode:'open',emailDeliveryAvailable:true,mfaAvailable:false,workspaceMfaPolicyAvailable:false}});
  if(!signedIn)return route.fulfill({status:401,json:{message:'Authentication required'}});
  const replies:Record<string,unknown>={
   '/api/auth/me':{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner',emailVerified:true,mfaEnabled:false}},
   '/api/workspaces':[{role:'OWNER',workspace:{id:'qa',name:'QA workspace',slug:'qa'}}],
   '/api/workspaces/qa/summary':{members:1,contacts:3,subscribed:2,unsubscribed:1,segments:0,campaigns:0,recentImports:0,recentContacts:[],recentImportJobs:[]},
   '/api/workspaces/qa/members':[{id:'qa-member',role:'OWNER',status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
   '/api/workspaces/qa/segments':[],'/api/workspaces/qa/suppressions':{items:[],total:0},'/api/workspaces/qa/tags':[],'/api/workspaces/qa/contacts/imports':[],'/api/workspaces/qa/contacts':{items:[],total:0},
   '/api/workspaces/qa/campaigns':{items:[],total:0,page:1,pageSize:20,counts:{}},
   '/api/workspaces/qa/campaigns/senders':{items:[]},'/api/workspaces/qa/campaigns/settings':{campaignSeparationOfDuties:false,personalizationTokens:[]},
   '/api/workspaces/qa/sending/settings':{configured:true,smtpEnabled:true,perDay:500,perMinute:20,publicOrigin:'https://app.example.test'},
   '/api/workspaces/qa/sending/domains':{items:[]},'/api/workspaces/qa/sending/relays':{items:[]},'/api/workspaces/qa/sending/identities':{items:[]},'/api/workspaces/qa/sending/health':{jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'},
  };
  if(!(p in replies))return route.fulfill({status:404,json:{message:'Not available in brand fixture'}});
  return route.fulfill({json:replies[p]});
 });
 return writes;
}
const shots=process.env.UI_SHOTS_DIR;
const shot=async(page:Page,name:string)=>{if(!shots)return;await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.screenshot({path:`${shots}/${name}.png`});};
const noOverflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);

/** The logo inside `scope`: the theme's artwork file, loaded, proportional, announced once. */
async function expectLogo(page:Page,scope:string,theme:Theme,variant:Variant,size:{width?:number;height?:number},alt='EmailGenZ'){
 const logo=page.locator(scope).first().locator('.brand-logo-'+variant);await expect(logo).toHaveCount(1);
 const shown=logo.locator('img.brand-art:visible');await expect(shown).toHaveCount(1);
 const a=ART[variant],src='/brand/'+a.file+(theme==='dark'?'-dark':'')+'.png';
 await expect(shown).toHaveAttribute('src',src);await expect(shown).toHaveAttribute('alt',alt);
 await expect.poll(()=>shown.evaluate((i:HTMLImageElement)=>i.complete&&i.naturalWidth)).toBe(a.width);
 expect(await logo.locator('img.brand-art').evaluateAll(els=>els.filter(e=>getComputedStyle(e).display==='none').length)).toBe(1);
 const box=(await shown.boundingBox())!;
 if(size.width)expect(Math.abs(box.width-size.width)).toBeLessThanOrEqual(1);
 if(size.height)expect(Math.abs(box.height-size.height)).toBeLessThanOrEqual(1);
 expect(Math.abs(box.width/box.height-a.width/a.height)).toBeLessThanOrEqual(.03); // no stretching
 await expect(page.locator(scope).first().locator('.brand-wordmark')).toHaveCount(0); // wordmark is in the artwork
}
async function expectNoOldBrand(page:Page){
 expect(await page.title()).not.toMatch(OLD);expect(await page.locator('body').innerText()).not.toMatch(OLD);
 expect(await page.evaluate(()=>[...document.querySelectorAll('[alt],[title],[aria-label],[placeholder]')].map(e=>['alt','title','aria-label','placeholder'].map(a=>e.getAttribute(a)||'').join(' ')).join(' '))).not.toMatch(OLD);
 expect(await page.evaluate(()=>[...document.images].map(i=>i.getAttribute('src')).join(' '))).not.toMatch(/campaign-genz|brand-icon/);
}
const pngSize=(b:Buffer)=>[b.readUInt32BE(16),b.readUInt32BE(20)];

for(const theme of ['light','dark'] as const)for(const width of [375,390,768,1280,1440]){
 test(`auth screens ${theme} ${width}px: EmailGenZ logo, copy and title`,async({page})=>{
  await page.setViewportSize({width,height:900});const writes=await fixture(page,{theme,signedIn:false});
  for(const path of ['/auth/login','/auth/signup','/auth/forgot-password','/auth/reset-password']){
   await page.goto(path);await expect(page.locator('.auth-card')).toBeVisible();
   await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
   await expectLogo(page,'.auth-brand',theme,'full',{width:160});await expect(page.locator('.auth-brand')).toHaveAccessibleName('EmailGenZ');
   {const logo=(await page.locator('.auth-brand .brand-art:visible').boundingBox())!,card=(await page.locator('.auth-card').boundingBox())!;expect(logo.y+logo.height).toBeLessThanOrEqual(card.y-16);expect(logo.y).toBeGreaterThanOrEqual(16);expect(logo.height).toBeLessThanOrEqual(112); /* compact: supports the form */expect(Math.abs((logo.x+logo.width/2)-(card.x+card.width/2))).toBeLessThanOrEqual(2);}
   await expectNoOldBrand(page);expect(await page.title()).toBe(TITLE);expect(await noOverflow(page)).toBe(true);
   await shot(page,`brand-auth-${path.split('/').pop()}-${theme}-${width}`);
  }
  await page.goto('/auth/login');const note=page.locator('.auth-password-note');await expect(note).toHaveText("Use your EmailGenZ password to sign in. Your Gmail password isn't needed.");await expect(note).toHaveCSS('color',theme==='light'?'rgb(94, 107, 128)':'rgb(154, 169, 190)');await expect(note).toHaveCSS('font-size','12px');{const n=(await note.boundingBox())!,l=(await page.getByRole('button',{name:'Resend verification email'}).boundingBox())!,card=(await page.locator('.auth-card').boundingBox())!;expect(n.y-(l.y+l.height)).toBeGreaterThanOrEqual(16);expect(n.y+n.height).toBeLessThanOrEqual(card.y+card.height-16);}await expect(page.getByText(/EmailGenZ account access/)).toBeVisible();await expect(page.getByText('Sign in to your EmailGenZ workspace.')).toBeVisible();
  expect(writes).toEqual([]);
 });
}

for(const theme of ['light','dark'] as const){
 test(`workspace shell ${theme}: horizontal logo, collapsed envelope icon, footer, no old brand`,async({page})=>{
  await page.setViewportSize({width:1280,height:860});const writes=await fixture(page,{theme,signedIn:true});await page.goto('/');
  const sidebar=page.getByRole('complementary',{name:'Workspace navigation'});await expect(sidebar).toBeVisible();
  await expectLogo(page,'.sidebar .brand-row',theme,'horizontal',{height:30});
  {const l=(await page.locator('.sidebar .brand-row .brand-art:visible').boundingBox())!,sb=(await sidebar.boundingBox())!;expect(l.x+l.width).toBeLessThanOrEqual(sb.x+sb.width-12);}
  await expect(page.locator('.app-footer')).toContainText('EmailGenZ · Audience workspace');
  await expectNoOldBrand(page);await shot(page,`brand-sidebar-${theme}-1280`);
  for(const section of ['campaigns','sending']){await page.goto('/#'+section);await page.reload();await expect(sidebar).toBeVisible();await expect(page.locator('.app-shell')).toBeVisible();await expectNoOldBrand(page);}
  await page.getByRole('button',{name:'Collapse sidebar'}).click();await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.waitForTimeout(250);
  await expectLogo(page,'.sidebar .brand-row',theme,'icon',{width:42});await expect(page.locator('.sidebar .brand-logo-horizontal')).toHaveCount(0);
  {const ib=(await page.locator('.sidebar .brand-row .brand-art:visible').boundingBox())!,sb=(await sidebar.boundingBox())!;expect(ib.x).toBeGreaterThanOrEqual(sb.x);expect(ib.x+ib.width).toBeLessThanOrEqual(sb.x+sb.width);}
  await shot(page,`brand-sidebar-collapsed-${theme}`);
  await page.getByRole('button',{name:'Expand sidebar'}).click();await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.waitForTimeout(250);await expectLogo(page,'.sidebar .brand-row',theme,'horizontal',{height:30});
  expect(writes).toEqual([]);
 });

 test(`mobile drawer ${theme} 390px: logo visible and fits`,async({page})=>{
  await page.setViewportSize({width:390,height:844});await fixture(page,{theme,signedIn:true});await page.goto('/');
  await page.getByRole('button',{name:'Open navigation'}).click();await expect(page.locator('.sidebar.mobile-open')).toBeVisible();
  await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));
  await expectLogo(page,'.sidebar .brand-row',theme,'horizontal',{height:30});
  const row=(await page.locator('.sidebar .brand-row').boundingBox())!;expect(row.x).toBeGreaterThanOrEqual(0);expect(row.x+row.width).toBeLessThanOrEqual(391);
  expect(await noOverflow(page)).toBe(true);await expectNoOldBrand(page);await shot(page,`brand-mobile-drawer-${theme}`);
 });
}

test('switching theme swaps the logo artwork without reloading',async({page})=>{
 await page.setViewportSize({width:1280,height:860});await fixture(page,{theme:'dark',signedIn:true});await page.goto('/');
 await expectLogo(page,'.sidebar .brand-row','dark','horizontal',{height:30});
 await page.getByRole('button',{name:'Switch to light theme'}).click();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme)).toBe('light');
 await expectLogo(page,'.sidebar .brand-row','light','horizontal',{height:30});
});

test('loading state, account security page, favicon, app icons, metadata and manifest',async({page,request})=>{
 await page.setViewportSize({width:1280,height:800});await fixture(page,{theme:'dark',signedIn:true});
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 await page.route('**/api/auth/me',async route=>{await gate;await route.fallback();});
 await page.goto('/');const loading=page.locator('.auth-loading');await expect(loading).toContainText('Loading EmailGenZ…');
 await expectLogo(page,'.auth-loading','dark','icon',{width:96},''); // decorative beside the loading text
 await shot(page,'brand-loading-dark');release();await expect(page.locator('.app-shell')).toBeVisible();
 await page.goto('/account/security');await expectLogo(page,'.standalone-security .auth-brand','dark','full',{width:140});await expectNoOldBrand(page);await shot(page,'brand-account-security-dark');
 const icons=await page.locator('link[rel="icon"]').evaluateAll(l=>l.map(e=>e.getAttribute('href')));
 expect(icons).toEqual(['/favicon.ico','/brand/icon-192.png']);
 expect(await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')).toBe('/brand/apple-touch-icon.png');
 {const r=await request.get('/favicon.ico');expect(r.status()).toBe(200);const b=await r.body();expect(b.readUInt16LE(2)).toBe(1);expect(b.readUInt16LE(4)).toBe(3);expect([...[0,1,2].map(k=>b[6+16*k])]).toEqual([16,32,48]);}
 for(const [href,size] of [['/brand/apple-touch-icon.png',180],['/brand/icon-192.png',192],['/brand/icon-512.png',512]] as const){const r=await request.get(href);expect(r.status()).toBe(200);expect(r.headers()['content-type']).toBe('image/png');expect(pngSize(await r.body())).toEqual([size,size]);}
 for(const v of Object.values(ART))for(const s of ['','-dark']){const r=await request.get('/brand/'+v.file+s+'.png');expect(r.status()).toBe(200);expect(pngSize(await r.body())).toEqual([v.width,v.height]);}
 for(const old of ['/brand/campaign-genz-icon.png','/icon.png','/apple-icon.png'])expect((await request.get(old)).status()).toBe(404);
 expect(await page.locator('meta[name="application-name"]').getAttribute('content')).toBe('EmailGenZ');
 const meta=(sel:string)=>page.locator(sel).first().getAttribute('content');
 expect(await meta('meta[name="description"]')).toBe(DESCRIPTION);expect(await page.title()).toBe(TITLE);
 expect(await meta('meta[property="og:title"]')).toBe(TITLE);expect(await meta('meta[property="og:description"]')).toBe(DESCRIPTION);expect(await meta('meta[property="og:site_name"]')).toBe('EmailGenZ');expect(await meta('meta[name="twitter:title"]')).toBe(TITLE);
 expect(await page.content()).not.toMatch(/AI-Powered|intelligent email/i);
 const manifestHref=await page.locator('link[rel="manifest"]').getAttribute('href');expect(manifestHref).toBe('/manifest.webmanifest');
 const manifest=await (await request.get(manifestHref!)).json();
 expect(manifest).toMatchObject({name:'EmailGenZ',short_name:'EmailGenZ',description:DESCRIPTION,start_url:'/',display:'standalone'});
 expect(manifest.icons).toEqual([{src:'/brand/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/brand/icon-512.png',sizes:'512x512',type:'image/png'}]);
});
