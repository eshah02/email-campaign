import {test,expect,type Page} from '@playwright/test';

// Secondary (muted) text on auth and account-security screens uses the theme token --text-secondary
// (previously an undefined --muted variable, which rendered at full text strength). Errors stay red.
// Mocked APIs only; nothing leaves the browser.
const C={light:{secondary:'rgb(94, 107, 128)',red:'rgb(213, 77, 85)'},dark:{secondary:'rgb(154, 169, 190)',red:'rgb(239, 115, 121)'}} as const;
type Theme=keyof typeof C;
const shots=process.env.UI_SHOTS_DIR;
const shot=async(page:Page,name:string)=>{if(!shots)return;await page.evaluate(()=>Promise.all(document.getAnimations().map(x=>x.finished.catch(()=>undefined))));await page.screenshot({path:`${shots}/${name}.png`,fullPage:true});};
async function fixture(page:Page,theme:Theme,{signedIn=false}={}){
 const writes:string[]=[];
 await page.addInitScript(t=>localStorage.setItem('campaignos-theme',t),theme);
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked');if(!url.pathname.startsWith('/api/'))return route.continue();
  const p=url.pathname;if(request.method()!=='GET'){writes.push(p);return route.fulfill({status:500,json:{message:'Unexpected write'}});}
  if(p==='/api/auth/config')return route.fulfill({json:{registrationMode:'closed',emailDeliveryAvailable:true,mfaAvailable:true,workspaceMfaPolicyAvailable:false}});
  if(!signedIn)return route.fulfill({status:401,json:{message:'Authentication required'}});
  if(p==='/api/auth/me')return route.fulfill({json:{user:{email:'browser@example.test',emailVerified:true,mfaEnabled:false}}});
  if(p==='/api/auth/sessions')return route.fulfill({json:{sessions:[{id:'s1',current:true,createdAt:'2026-11-20T10:00:00Z',lastSeenAt:'2026-11-23T09:00:00Z'},{id:'s2',current:false,userAgent:'Synthetic browser',createdAt:'2026-11-18T10:00:00Z',lastSeenAt:'2026-11-19T09:00:00Z'}]}});
  if(p==='/api/auth/security')return route.fulfill({json:{events:[]}});
  if(p==='/api/workspaces')return route.fulfill({json:[]});
  return route.fulfill({status:404,json:{message:'Not available in fixture'}});
 });
 return writes;
}
const style=(page:Page,selector:string)=>page.locator(selector).first().evaluate(e=>{const s=getComputedStyle(e);return {color:s.color,size:s.fontSize,line:s.lineHeight};});

for(const theme of ['light','dark'] as const)for(const width of [390,1280]){
 test(`login ${theme} ${width}px: registration note and field hint use the secondary text colour`,async({page})=>{
  await page.setViewportSize({width,height:900});const writes=await fixture(page,theme);await page.goto('/auth/login');
  const note=page.locator('.auth-links span');await expect(note).toHaveText('Public registration is currently unavailable.');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
  expect(await style(page,'.auth-links span')).toMatchObject({color:C[theme].secondary,size:'13px'});
  const hint=page.locator('.auth-security-card small').filter({hasText:'(if enabled)'});await expect(hint).toBeVisible();
  expect(await hint.evaluate(e=>getComputedStyle(e).color)).toBe(C[theme].secondary);expect(await hint.evaluate(e=>getComputedStyle(e).fontSize)).toBe('12px');
  // Links keep the accent colour and the layout does not overflow on mobile.
  expect(await style(page,'.auth-links a')).not.toMatchObject({color:C[theme].secondary});
  const b=(await note.boundingBox())!;expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await shot(page,`muted-login-${theme}-${width}`);expect(writes).toEqual([]);
 });

 test(`account security ${theme} ${width}px: descriptions and session details are secondary; errors stay red`,async({page})=>{
  await page.setViewportSize({width,height:900});const writes=await fixture(page,theme,{signedIn:true});await page.goto('/account/security');
  const intro=page.locator('.account-security p:not([class])').filter({hasText:'Manage email verification'});await expect(intro).toBeVisible();
  expect(await intro.evaluate(e=>getComputedStyle(e).color)).toBe(C[theme].secondary);
  expect(await intro.evaluate(e=>{const s=getComputedStyle(e);return Math.abs(parseFloat(s.lineHeight)/parseFloat(s.fontSize)-1.6)<0.01;})).toBe(true);
  const session=page.locator('.auth-session-list small').first();await expect(session).toContainText('Signed in');
  expect(await session.evaluate(e=>getComputedStyle(e).color)).toBe(C[theme].secondary);expect(await session.evaluate(e=>getComputedStyle(e).fontSize)).toBe('12px');
  // Every plain paragraph is secondary; headings remain primary text.
  const plain=await page.locator('.account-security p:not([class])').evaluateAll(es=>es.map(e=>getComputedStyle(e).color));expect(plain.length).toBeGreaterThan(2);expect(new Set(plain)).toEqual(new Set([C[theme].secondary]));
  expect(await page.locator('.account-security h3').first().evaluate(e=>getComputedStyle(e).color)).not.toBe(C[theme].secondary);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await shot(page,`muted-account-${theme}-${width}`);expect(writes).toEqual([]);
 });
}

for(const theme of ['light','dark'] as const)test(`account security ${theme}: error alerts are red, not muted`,async({page})=>{
 // A mocked failing action (the fixture answers every write with HTTP 500; nothing leaves the browser).
 await page.setViewportSize({width:1280,height:900});const writes=await fixture(page,theme,{signedIn:true});await page.goto('/account/security');
 page.once('dialog',d=>void d.accept());await page.getByRole('button',{name:'Sign out all devices'}).click();
 const alert=page.locator('.account-security .form-error[role="alert"]').first();await expect(alert).toBeVisible();
 expect(await alert.evaluate(e=>getComputedStyle(e).color)).toBe(C[theme].red);expect(writes).toEqual(['/api/auth/logout-all']);
 await expect(page).toHaveURL(/\/account\/security$/);
});
