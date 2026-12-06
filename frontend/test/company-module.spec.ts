import {test,expect,type Page} from '@playwright/test';

// Company Campaign Sending (Phase A) smoke tests against a production build with mocked APIs only.
// Nothing leaves the browser; every write is recorded and answered by the fixture.
type Company={id:string;name:string;role:'OWNER'|'ADMIN'|'EMPLOYEE';isAdmin:boolean;createdAt:string;access:any};
type State={enabled:boolean;staff:boolean;companies:Company[];workspaces:{id:string;name:string;kind:'INDIVIDUAL'|'COMPANY'}[];writes:{method:string;path:string;body:any}[];errors:string[]};
const NO_ACCESS={active:false,source:'NONE',features:[],maxEmployees:null,maxDomains:null,dailySendLimit:null,monthlySendLimit:null,expiresAt:null};
const PREVIEW={active:true,source:'INTERNAL_PREVIEW',features:['company.access'],maxEmployees:25,maxDomains:3,dailySendLimit:null,monthlySendLimit:null,expiresAt:'2027-01-06T00:00:00Z'};
const CID='11111111-1111-4111-8111-111111111111';

async function fixture(page:Page,init:Partial<State>={}){
 const s:State={enabled:true,staff:false,companies:[],workspaces:[{id:'ws1',name:'My workspace',kind:'INDIVIDUAL'}],writes:[],errors:[],...init};
 page.on('pageerror',e=>s.errors.push(e.message));
 let version=1,profile={legalName:'Acme Ltd',website:'https://acme.example',postalAddress:'1 Main Street',defaultReplyTo:'hello@acme.example'};
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked');if(!url.pathname.startsWith('/api/'))return route.continue();
  const m=r.method(),p=url.pathname,body=r.postData()?JSON.parse(r.postData()!):undefined;
  if(m!=='GET')s.writes.push({method:m,path:p,body});
  if(p==='/api/auth/me')return route.fulfill({json:{user:{id:'u1',email:'owner@example.test',displayName:'Owner'}}});
  if(p==='/api/workspaces')return route.fulfill({json:s.workspaces.map(w=>({role:'OWNER',workspace:{...w,slug:w.id,createdAt:'2026-12-01T00:00:00Z'}}))});
  if(p==='/api/company/context')return route.fulfill({json:{enabled:s.enabled,isPlatformStaff:s.staff,companies:s.enabled?s.companies:[]}});
  if(p==='/api/company'&&m==='POST'){const c:Company={id:CID,name:body.name,role:'OWNER',isAdmin:true,createdAt:'2026-12-07T00:00:00Z',access:NO_ACCESS};s.companies.push(c);profile={legalName:body.legalName||body.name,website:body.website||'',postalAddress:body.postalAddress||'',defaultReplyTo:body.defaultReplyTo||''};return route.fulfill({status:201,json:{company:c}});}
  const detail=p.match(/^\/api\/company\/([^/]+)$/);
  if(detail){const c=s.companies.find(x=>x.id===detail[1]);if(!c)return route.fulfill({status:404,json:{message:'We could not find this company, or you are no longer a member of it.'}});
   return route.fulfill({json:{company:{id:c.id,name:c.name,createdAt:c.createdAt},profile:c.isAdmin?{...profile,version}:{legalName:profile.legalName,website:profile.website},me:{role:c.role,isAdmin:c.isAdmin,isOwner:c.role==='OWNER'},access:c.access,counts:c.isAdmin?{members:1,admins:1,domains:0}:undefined}});}
  if(/^\/api\/company\/[^/]+\/profile$/.test(p)&&m==='PATCH'){if(body.version!==version)return route.fulfill({status:409,json:{message:'Someone else changed this while you were editing. Reload the page and try again.',code:'VERSION_CONFLICT'}});version++;const c=s.companies[0];if(body.name)c.name=body.name;profile={...profile,...body};return route.fulfill({json:{}});}
  if(p==='/api/platform/company-grants'&&m==='GET')return route.fulfill({json:{grants:[]}});
  if(p==='/api/platform/company-grants'&&m==='POST'){s.companies[0].access=PREVIEW;return route.fulfill({status:201,json:{grant:{id:'g1'}}});}
  if(p.endsWith('/summary'))return route.fulfill({json:{members:1,contacts:0,subscribed:0,unsubscribed:0,segments:0,recentImports:0,recentContacts:[],recentImportJobs:[]}});
  if(p.endsWith('/members'))return route.fulfill({json:[]});
  return route.fulfill({status:404,json:{message:'Not available in the company fixture'}});
 });
 return s;
}
const companyNav=(page:Page)=>page.getByRole('navigation',{name:'Company'});

test('every user sees the tab; company workspaces are hidden from the regular switcher; the main menu is unchanged',async({page})=>{
 const s=await fixture(page,{enabled:false,workspaces:[{id:'ws1',name:'My workspace',kind:'INDIVIDUAL'},{id:CID,name:'Acme company',kind:'COMPANY'}]});
 await page.goto('/');
 await expect(companyNav(page).getByRole('button',{name:'Company Campaign Sending'})).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Select workspace'}).locator('option')).toHaveText(['My workspace']);
 await expect(page.getByRole('navigation',{name:'Main navigation'}).getByRole('button')).toHaveCount(7);
 await companyNav(page).getByRole('button',{name:'Company Campaign Sending'}).click();
 await expect(page).toHaveURL(/#company$/);
 await expect(page.getByRole('heading',{name:'Company Campaign Sending'})).toBeVisible();
 await expect(page.getByText('This feature is not available yet.')).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('landing, create-company wizard, locked state and versioned settings for an owner',async({page})=>{
 const s=await fixture(page);
 await page.goto('/#company');
 await expect(page.getByRole('heading',{name:'Send campaigns as a company'})).toBeVisible();
 await page.getByRole('button',{name:'Set up your company'}).click();
 await expect(page.getByText('Step 1 of 3')).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue'})).toBeDisabled();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();
 await page.getByLabel('Website (optional)').fill('https://acme.example');await page.getByLabel('Mailing address (optional)').fill('1 Main Street');await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText('Check the details below.')).toBeVisible();await page.getByRole('button',{name:'Create company'}).click();
 await expect(page.getByText('Acme is ready. You are the company owner.')).toBeVisible();
 expect(s.writes[0]).toEqual({method:'POST',path:'/api/company',body:{name:'Acme',website:'https://acme.example',postalAddress:'1 Main Street'}});
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 await expect(page.getByText('Sending features are locked')).toBeVisible();
 await expect(page.getByText('Connect your company domain')).toBeVisible();
 await page.getByRole('button',{name:'Company settings'}).click();
 await page.getByLabel('Legal company name').fill('Acme Limited');await page.getByRole('button',{name:'Save changes'}).click();
 await expect(page.getByText('Your changes have been saved.')).toBeVisible();
 expect(s.writes[1]).toMatchObject({method:'PATCH',path:`/api/company/${CID}/profile`,body:{legalName:'Acme Limited',version:1}});
 expect(s.errors).toEqual([]);
});

test('an employee sees the plain locked message and read-only settings',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'EMPLOYEE',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:NO_ACCESS}]});
 await page.goto('/#company');
 await expect(page.getByText('Your company does not have access to sending features yet. Please contact your company admin.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Getting started'})).toHaveCount(0);
 await page.getByRole('button',{name:'Company settings'}).click();
 await expect(page.getByText('Only company admins can change these details.')).toBeVisible();
 await expect(page.getByLabel('Company name',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save changes'})).toHaveCount(0);
 await expect(page.getByLabel('Mailing address')).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('a user with only company memberships reaches the module without an individual workspace',async({page})=>{
 const s=await fixture(page,{workspaces:[{id:CID,name:'Acme',kind:'COMPANY'}],companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page.goto('/');
 await expect(page.getByRole('heading',{name:'Create a workspace'})).toBeVisible();
 await page.getByRole('button',{name:'Company Campaign Sending'}).click();
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 await expect(page.locator('.company-header').getByText('Early access',{exact:true})).toBeVisible();
 await expect(page.getByText('Sending features are locked')).toHaveCount(0);
 await page.getByRole('button',{name:'Back to my workspace'}).click();
 await expect(page.getByRole('heading',{name:'Create a workspace'})).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('platform staff can give early access from the module',async({page})=>{
 const s=await fixture(page,{staff:true,companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:NO_ACCESS}]});
 await page.goto('/#company');
 await page.getByRole('button',{name:'Early access (staff)'}).click();
 await page.getByLabel('Reason').fill('Named pilot customer');await page.getByLabel('Number of days (1 to 90)').fill('14');
 await page.getByRole('button',{name:'Give early access'}).click();
 await expect(page.getByText('Early access given.')).toBeVisible();
 expect(s.writes).toEqual([{method:'POST',path:'/api/platform/company-grants',body:{companyId:CID,reason:'Named pilot customer',days:14}}]);
 expect(s.errors).toEqual([]);
});
