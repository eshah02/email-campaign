import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// Requests go to the isolated PostgreSQL test schema on :4011. No test records
// are created in the public development workspace. The override also supplies
// the already-allowed local Origin for this separate :3001 preview.
test.beforeEach(async({page})=>{
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    const response=await route.fetch({url:`http://127.0.0.1:4011${url.pathname}${url.search}`,headers:{...route.request().headers(),origin:'http://localhost:3000'}});
    await route.fulfill({response});
  });
  await page.goto('/auth/login');

  await page.getByLabel('Email address').fill('owner@example.test');
  await page.getByLabel('Password',{exact:true}).fill('TestPassword!123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Overview',exact:true})).toBeVisible();
});

test('desktop audience workflows, theme persistence and dialog keyboard access',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  fs.mkdirSync('test-results/evidence',{recursive:true});
  await expect(page.locator('.stat-card > strong').first()).not.toHaveText('—');
  await page.screenshot({path:'test-results/evidence/overview-dark.png',fullPage:true});
  await page.getByRole('button',{name:'Switch to light theme'}).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator('.stat-card > strong').first()).not.toHaveText('—');
  await page.screenshot({path:'test-results/evidence/overview-light.png',fullPage:true});
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:/^Audience/}).click();
  await expect(page.getByRole('heading',{name:'Contacts',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Add contact',exact:true}).first().click();
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  await page.getByLabel('Email address',{exact:true}).fill(`browser${Date.now()}@example.test`);
  await page.getByLabel('First name',{exact:true}).fill('Browser QA');
  await page.getByRole('button',{name:'Add contact',exact:true}).last().click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Contact added',{exact:true})).toBeVisible();
  await page.screenshot({path:'test-results/evidence/contacts-light.png',fullPage:true});
  await page.getByRole('button',{name:'Add contact',exact:true}).first().click();
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(()=>document.activeElement?.closest('[role="dialog"]')!==null)).toBeTruthy();
  await page.keyboard.press('Escape');await expect(dialog).toBeHidden();
  await page.getByRole('navigation',{name:'Audience sections'}).getByRole('button',{name:'Segments',exact:true}).click();
  await page.getByRole('button',{name:'Create segment',exact:true}).click();
  const segmentName=`Browser QA ${Date.now()}`;
  await page.getByLabel('Segment name').fill(segmentName);
  await page.getByRole('button',{name:'Add rule',exact:true}).click();
  await expect(page.locator('.segment-preview strong')).not.toHaveText('—');
  await page.getByRole('button',{name:'Create segment',exact:true}).last().click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(segmentName,{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Import history',exact:true}).click();
  await page.locator('input[type=file]').setInputFiles({name:'browser-qa.csv',mimeType:'text/csv',buffer:Buffer.from(`email,company\nbrowserimport${Date.now()}@example.test,QA workspace\ninvalid,Invalid row`)});
  await page.getByRole('button',{name:'Validate & review'}).click();
  await expect(page.getByText('Review before importing')).toBeVisible();
  await page.screenshot({path:'test-results/evidence/import-review.png',fullPage:true});
  await page.getByRole('button',{name:'Confirm import',exact:true}).click();
  await expect(page.getByText('Import complete',{exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});

test('mobile drawer, theme and tables fit a 390px viewport',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole('heading',{name:'Overview',exact:true})).toBeVisible();
  await page.screenshot({path:'test-results/evidence/mobile-overview.png',fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  await page.getByRole('button',{name:'Open navigation'}).click();
  await expect(page.getByRole('dialog',{name:'Workspace navigation'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog',{name:'Workspace navigation'})).toBeHidden();
  await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:/^Audience/}).click();
  await expect(page.getByRole('heading',{name:'Contacts',exact:true})).toBeVisible();
  const overflow=await page.evaluate(()=>({width:window.innerWidth,scroll:document.documentElement.scrollWidth,elements:Array.from(document.querySelectorAll('*')).map(el=>({tag:el.tagName,cls:el.className,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right})).filter(r=>r.right>window.innerWidth+1 && r.left>=0).slice(0,12)}));
  expect(overflow.scroll,JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.width);
  await page.screenshot({path:'test-results/evidence/mobile-contacts.png',fullPage:true});
});
