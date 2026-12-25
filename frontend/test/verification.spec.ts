import { test,expect,Page } from '@playwright/test';
import fs from 'node:fs';

test.afterEach(async({page})=>{await page.unrouteAll({behavior:'ignoreErrors'});});
test.beforeEach(async({page})=>{
  await page.route('**/api/**',async route=>{const url=new URL(route.request().url());const response=await route.fetch({url:`http://127.0.0.1:4011${url.pathname}${url.search}`,headers:{...route.request().headers(),origin:'http://localhost:3000'}});await route.fulfill({response});});
  await page.goto('/auth/login');await page.getByLabel('Email address').fill('owner@example.test');await page.getByLabel('Password',{exact:true}).fill('TestPassword!123');await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('heading',{name:'Overview',exact:true})).toBeVisible();
  fs.mkdirSync('test-results/verification-evidence',{recursive:true});
});
const SECTION_OF:Record<string,[string,string]>={'Audience intelligence':['Audience','Intelligence'],'Audience segments':['Audience','Segments'],'Email verification':['Audience','Email verification'],'Import history':['Audience','Import history'],Tags:['Audience','Tags'],Contacts:['Audience','Contacts'],Experiments:['Campaigns','Experiments / A/B'],Optimization:['Campaigns','Optimization'],'Sending infrastructure':['Getting started','Sending infrastructure'],'Deliverability center':['Analytics','Deliverability center'],'Health alerts':['Analytics','Health alerts'],'Suppression list':['Sender reputation','Suppression list']};
// Sidebar sections; pages that moved into a section are opened through its horizontal tabs.
async function openPage(page:Page,name:string){const [section,tab]=SECTION_OF[name]||[name,''];if((page.viewportSize()?.width??1440)<=800)await page.getByRole('button',{name:'Open navigation'}).click();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:new RegExp('^'+section)}).click();if(tab)await page.getByRole('navigation',{name:section+' sections'}).getByRole('button',{name:tab,exact:true}).click();}
async function openVerification(page:Page){await openPage(page,'Email verification');await expect(page.getByRole('heading',{name:'Email verification',exact:true})).toBeVisible();await expect(page.locator('.verification-stat-processed > strong')).not.toHaveText('—');}
test('verification desktop: real syntax job, evidence drawer, filtered exports and light/dark themes',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await openVerification(page);
  const before=Number((await page.locator('.verification-stat-processed > strong').innerText()).replaceAll(',',''));
  await page.screenshot({path:'test-results/verification-evidence/dashboard-dark.png',fullPage:true});
  await page.getByRole('button',{name:'New verification',exact:true}).first().click();await page.getByLabel('Email addresses',{exact:true}).fill('invalid-browser-address\n=invalid_formula');
  await expect(page.getByRole('option',{name:'Deep · Basic + authorized SMTP'})).toBeDisabled();
  await page.screenshot({path:'test-results/verification-evidence/job-wizard.png',fullPage:true});
  await page.getByRole('button',{name:'Start verification',exact:true}).click();
  await expect(page.locator('.verification-progress .badge')).toHaveText('completed',{timeout:20000});
  await expect(page.locator('.verification-progress')).toContainText('2 / 2 checked');
  await expect(page.locator('.verification-stat-processed > strong')).toHaveText((before+2).toLocaleString());
  await page.getByLabel('Result status',{exact:true}).selectOption('INVALID');
  await expect(page.locator('.verification-workspace .table-panel tbody tr')).toHaveCount(2);
  await page.locator('.verification-workspace .table-panel').getByRole('button',{name:'Details',exact:true}).first().click();await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByText('Syntax valid',{exact:true})).toBeVisible();
  await page.screenshot({path:'test-results/verification-evidence/result-evidence.png',fullPage:true});await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toBeHidden();
  const csvDownload=page.waitForEvent('download');await page.getByRole('link',{name:'CSV',exact:true}).click();expect((await csvDownload).suggestedFilename()).toMatch(/\.csv$/);
  const excelDownload=page.waitForEvent('download');await page.getByRole('link',{name:'Excel',exact:true}).click();expect((await excelDownload).suggestedFilename()).toMatch(/\.xlsx$/);
  await page.getByRole('button',{name:'Switch to light theme'}).click();await expect(page.locator('html')).toHaveAttribute('data-theme','light');await page.screenshot({path:'test-results/verification-evidence/results-light.png',fullPage:true});expect(errors).toEqual([]);
});
for(const [name,width,height]of [['tablet',820,1180],['mobile',390,844]] as const)test(`verification ${name}: responsive dashboard and accessible wizard`,async({page})=>{
  await page.setViewportSize({width,height});await openVerification(page);
  const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,overflow:Array.from(document.querySelectorAll('*')).map(el=>({tag:el.tagName,cls:el.className,right:el.getBoundingClientRect().right,left:el.getBoundingClientRect().left})).filter(el=>el.right>innerWidth+1&&el.left>=0).slice(0,10)}));
  expect(layout.scroll,JSON.stringify(layout)).toBeLessThanOrEqual(layout.width);
  await page.screenshot({path:`test-results/verification-evidence/${name}-dashboard.png`,fullPage:true});
  await page.getByRole('button',{name:'New verification',exact:true}).first().click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('combobox',{name:'Source',exact:true}).selectOption('upload');await page.locator('input[type=file]').setInputFiles({name:'verification-ui.csv',mimeType:'text/csv',buffer:Buffer.from('address\ninvalid-ui-address')});
  await expect(page.getByRole('combobox',{name:'Email column',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toBeHidden();
});
