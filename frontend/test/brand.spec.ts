import {test,expect,type Page} from '@playwright/test';

// Campaign Genz rebrand: official gradient G icon + live-text wordmark on auth screens, the
// workspace shell (sidebar expanded/collapsed/mobile), loading state, metadata and favicon.
// Mocked APIs only; nothing leaves the browser.
const OLD=/campaign\s?os/i;
const tokens={light:{campaign:'rgb(11, 21, 52)',from:'rgb(11, 107, 245)',to:'rgb(160, 32, 240)'},dark:{campaign:'rgb(248, 250, 252)',from:'rgb(56, 189, 248)',to:'rgb(200, 77, 255)'}} as const;
type Theme=keyof typeof tokens;

async function fixture(page:Page,{theme,signedIn}:{theme:Theme;signedIn:boolean}){
 const writes:string[]=[];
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

/** The lockup inside `scope`: loaded official icon, "Campaign Genz" text, theme colours and Genz gradient. */
async function expectLockup(page:Page,scope:string,theme:Theme){
 const root=page.locator(scope).first(),icon=root.locator('img.brand-icon'),word=root.locator('.brand-wordmark');
 await expect(icon).toBeVisible();await expect(word).toBeVisible();await expect(word).toHaveText('Campaign Genz');
 const info=await root.evaluate(el=>{const img=el.querySelector('img.brand-icon') as HTMLImageElement,c=getComputedStyle(el.querySelector('.brand-word-campaign')!),g=getComputedStyle(el.querySelector('.brand-word-genz')!),ib=img.getBoundingClientRect(),wb=el.querySelector('.brand-wordmark')!.getBoundingClientRect();
  return {src:img.getAttribute('src'),natural:img.naturalWidth,complete:img.complete,alt:img.alt,hidden:img.getAttribute('aria-hidden'),w:ib.width,h:ib.height,campaign:c.color,fill:g.webkitTextFillColor,bg:g.backgroundImage,clip:g.backgroundClip||(g as any).webkitBackgroundClip,iconMid:ib.top+ib.height/2,wordMid:wb.top+wb.height/2,gap:wb.left-ib.right};});
 expect(info.src).toBe('/brand/campaign-genz-icon.png');expect(info.complete).toBe(true);expect(info.natural).toBe(160);
 expect(info.alt).toBe('');expect(info.hidden).toBe('true'); // decorative next to the visible name
 expect(Math.round(info.w)).toBe(Math.round(info.h));expect(info.w).toBeGreaterThanOrEqual(30);
 expect(info.campaign).toBe(tokens[theme].campaign);
 expect(info.fill).toBe('rgba(0, 0, 0, 0)');expect(info.clip).toBe('text');expect(info.bg).toContain(tokens[theme].from);expect(info.bg).toContain(tokens[theme].to);
 expect(Math.abs(info.iconMid-info.wordMid)).toBeLessThanOrEqual(3);expect(info.gap).toBeGreaterThanOrEqual(6);expect(info.gap).toBeLessThanOrEqual(16);
}
async function expectNoOldBrand(page:Page){
 expect(await page.title()).not.toMatch(OLD);expect(await page.locator('body').innerText()).not.toMatch(OLD);
 expect(await page.evaluate(()=>[...document.querySelectorAll('[alt],[title],[aria-label],[placeholder]')].map(e=>['alt','title','aria-label','placeholder'].map(a=>e.getAttribute(a)||'').join(' ')).join(' '))).not.toMatch(OLD);
}

for(const theme of ['light','dark'] as const)for(const width of [390,1280]){
 test(`auth screens ${theme} ${width}px: Campaign Genz lockup, copy and title`,async({page})=>{
  await page.setViewportSize({width,height:900});const writes=await fixture(page,{theme,signedIn:false});
  for(const [path,heading] of [['/auth/login',''],['/auth/signup',''],['/auth/forgot-password',''],['/auth/reset-password','']] as const){
   await page.goto(path);await expect(page.locator('.auth-card')).toBeVisible();if(heading)await expect(page.getByRole('heading',{name:heading})).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
   await expectLockup(page,'.auth-brand',theme);await expect(page.locator('.auth-brand')).toHaveAccessibleName('Campaign Genz');
   await expectNoOldBrand(page);expect(await page.title()).toBe('Campaign Genz | Audience workspace');expect(await noOverflow(page)).toBe(true);
   await shot(page,`brand-auth-${path.split('/').pop()}-${theme}-${width}`);
  }
  await page.goto('/auth/login');const note=page.locator('.auth-password-note');await expect(note).toHaveText("Use your Campaign Genz password to sign in. Your Gmail password isn't needed.");await expect(note).toHaveCSS('color',theme==='light'?'rgb(94, 107, 128)':'rgb(154, 169, 190)');await expect(note).toHaveCSS('font-size','12px');{const n=(await note.boundingBox())!,l=(await page.getByRole('button',{name:'Resend verification email'}).boundingBox())!,card=(await page.locator('.auth-card').boundingBox())!;expect(n.y-(l.y+l.height)).toBeGreaterThanOrEqual(16);expect(n.y+n.height).toBeLessThanOrEqual(card.y+card.height-16);}await expect(page.getByText(/Campaign Genz account access/)).toBeVisible();
  expect(writes).toEqual([]);
 });
}

for(const theme of ['light','dark'] as const){
 test(`workspace shell ${theme}: sidebar lockup, collapsed icon, footer, no old brand`,async({page})=>{
  await page.setViewportSize({width:1280,height:860});const writes=await fixture(page,{theme,signedIn:true});await page.goto('/');
  const sidebar=page.getByRole('complementary',{name:'Workspace navigation'});await expect(sidebar).toBeVisible();
  await expectLockup(page,'.sidebar .brand-row',theme);
  await expect(page.locator('.app-footer')).toContainText('Campaign Genz');
  await expectNoOldBrand(page);await shot(page,`brand-sidebar-${theme}-1280`);
  for(const section of ['campaigns','sending']){await page.goto('/#'+section);await page.reload();await expect(sidebar).toBeVisible();await expect(page.locator('.app-shell')).toBeVisible();await expectNoOldBrand(page);}
  await page.getByRole('button',{name:'Collapse sidebar'}).click();
  const icon=page.locator('.sidebar .brand-row img.brand-icon');await expect(icon).toBeVisible();await expect(page.locator('.sidebar .brand-wordmark')).toHaveCount(0);
  await expect(icon).toHaveAttribute('alt','Campaign Genz');expect(await icon.getAttribute('aria-hidden')).toBeNull();
  const ib=(await icon.boundingBox())!,sb=(await sidebar.boundingBox())!;expect(ib.x).toBeGreaterThanOrEqual(sb.x);expect(ib.x+ib.width).toBeLessThanOrEqual(sb.x+sb.width);
  await shot(page,`brand-sidebar-collapsed-${theme}`);
  await page.getByRole('button',{name:'Expand sidebar'}).click();await expectLockup(page,'.sidebar .brand-row',theme);
  expect(writes).toEqual([]);
 });

 test(`mobile drawer ${theme} 390px: lockup visible and fits`,async({page})=>{
  await page.setViewportSize({width:390,height:844});await fixture(page,{theme,signedIn:true});await page.goto('/');
  await page.getByRole('button',{name:'Open navigation'}).click();await expect(page.locator('.sidebar.mobile-open')).toBeVisible();
  await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));
  await expectLockup(page,'.sidebar .brand-row',theme);
  const row=(await page.locator('.sidebar .brand-row').boundingBox())!;expect(row.x).toBeGreaterThanOrEqual(0);expect(row.x+row.width).toBeLessThanOrEqual(391);
  expect(await noOverflow(page)).toBe(true);await expectNoOldBrand(page);await shot(page,`brand-mobile-drawer-${theme}`);
 });
}

test('loading state, account security page, favicon and app icon',async({page,request})=>{
 await page.setViewportSize({width:1280,height:800});await fixture(page,{theme:'dark',signedIn:true});
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 await page.route('**/api/auth/me',async route=>{await gate;await route.fallback();});
 await page.goto('/');const loading=page.locator('.auth-loading');await expect(loading).toContainText('Loading Campaign Genz…');
 await expect(loading.locator('img.brand-icon')).toBeVisible();expect(await loading.locator('img.brand-icon').evaluate((i:HTMLImageElement)=>i.naturalWidth)).toBe(160);
 await shot(page,'brand-loading-dark');release();await expect(page.locator('.app-shell')).toBeVisible();
 await page.goto('/account/security');await expectLockup(page,'.standalone-security .auth-brand','dark');await expectNoOldBrand(page);await shot(page,'brand-account-security-dark');
 const icon=await page.locator('link[rel="icon"]').first().getAttribute('href'),apple=await page.locator('link[rel="apple-touch-icon"]').first().getAttribute('href');
 expect(icon).toMatch(/^\/icon\.png/);expect(apple).toMatch(/^\/apple-icon\.png/);
 for(const href of [icon!,apple!,'/brand/campaign-genz-icon.png']){const r=await request.get(href);expect(r.status()).toBe(200);expect(r.headers()['content-type']).toBe('image/png');}
 expect(await page.locator('meta[name="application-name"]').getAttribute('content')).toBe('Campaign Genz');
});
