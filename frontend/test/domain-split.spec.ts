import { test, expect, type Page } from '@playwright/test';
import { HOSTS } from '../playwright.domains.config';

// Domain split: marketing website, customer workspace and the old (legacy) host. Mocked APIs only.
const M = 'http://' + HOSTS.marketing, W = 'http://' + HOSTS.workspace, L = 'http://' + HOSTS.legacy;
const ALLOWED = new Set([M, W, L]);

async function fixture(page: Page, { signedIn = false } = {}) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!ALLOWED.has(url.origin)) throw Error('External request blocked in domain fixture: ' + url.origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/auth/me') return signedIn
      ? route.fulfill({ json: { user: { id: 'qa-owner', email: 'owner@example.test', displayName: 'QA owner', emailVerified: true } } })
      : route.fulfill({ status: 401, json: { message: 'Authentication required' } });
    if (url.pathname === '/api/auth/config') return route.fulfill({ json: { registrationMode: 'open', emailDeliveryAvailable: true } });
    if (url.pathname === '/api/workspaces') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: { message: 'Not in domain fixture' } });
  });
  return errors;
}

/** One request without following redirects. Host header picks the site; the socket goes to the test server. */
async function raw(page: Page, host: string, path: string, cookie?: string) {
  const response = await page.request.get('http://127.0.0.1:3107' + path, { maxRedirects: 0, headers: { host, ...(cookie ? { cookie } : {}) } });
  return { status: response.status(), location: response.headers()['location'] || '', robots: response.headers()['x-robots-tag'] || '' };
}

test('marketing domain: always the website; app pages move to the workspace', async ({ page }) => {
  const errors = await fixture(page);
  const response = await page.goto(M + '/');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['x-robots-tag']).toBeUndefined();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Email Marketing.');
  const header = page.locator('header');
  await expect(header.getByRole('link', { name: 'Login', exact: true }).first()).toHaveAttribute('href', W + '/auth/login');
  await expect(header.getByRole('link', { name: 'Get Started', exact: true }).first()).toHaveAttribute('href', W + '/auth/signup');
  await page.getByRole('link', { name: 'Get Started Free' }).click();
  await expect(page).toHaveURL(W + '/auth/signup');
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible();
  // An old application hash link opens in the workspace.
  await page.goto(M + '/#billing');
  await expect(page).toHaveURL(W + '/#billing');
  expect(errors).toEqual([]);

  for (const [path, location] of [
    ['/auth/login', W + '/auth/login'], ['/auth/reset-password', W + '/auth/reset-password'],
    ['/billing/pay?_ptxn=txn_qa', W + '/billing/pay?_ptxn=txn_qa'], ['/account/security', W + '/account/security'],
    ['/?google_result=connected', W + '/?google_result=connected'], ['/home', M + '/'],
  ]) expect(await raw(page, HOSTS.marketing, path), path).toMatchObject({ status: 307, location });
  expect((await raw(page, HOSTS.marketing, '/legal/terms')).status).toBe(200);
  expect((await raw(page, HOSTS.marketing, '/privacy')).status).toBe(200);
  expect((await raw(page, HOSTS.marketing, '/#pricing')).status).toBe(200);
});

test('workspace domain: always the application, not indexed, logo opens the website', async ({ page }) => {
  let errors = await fixture(page);
  const response = await page.goto(W + '/');
  expect(response?.headers()['x-robots-tag']).toBe('noindex');
  // Signed out: the application's own sign-in screen, never the marketing page.
  await expect(page.locator('.auth-card')).toBeVisible();
  await expect(page.locator('.mk')).toHaveCount(0);
  await page.goto(W + '/auth/login');
  await expect(page.locator('a.auth-brand')).toHaveAttribute('href', M + '/');
  expect(errors).toEqual([]);
  expect(await raw(page, HOSTS.workspace, '/home')).toMatchObject({ status: 307, location: M + '/' });
  expect((await raw(page, HOSTS.workspace, '/legal/privacy')).status).toBe(200);
  expect((await raw(page, HOSTS.workspace, '/privacy')).status).toBe(200);

  await page.unrouteAll(); errors = await fixture(page, { signedIn: true });
  await page.context().addCookies([{ name: 'saas_session', value: 'signed-in-fixture', url: W }]);
  await page.goto(W + '/');
  const logo = page.locator('a.brand-home-link').first();
  await expect(logo).toHaveAttribute('href', M + '/');
  await expect(logo).toHaveAttribute('target', '_blank');
  expect(errors).toEqual([]);
});

test('legacy host: pages redirect, API and static files stay', async ({ page }) => {
  for (const [path, location, cookie] of [
    ['/', M + '/'], ['/', W + '/', 'saas_session=x'], ['/?google_result=connected', W + '/?google_result=connected'],
    ['/home', M + '/'], ['/legal/privacy', M + '/legal/privacy'], ['/privacy', M + '/privacy'],
    ['/auth/login', W + '/auth/login'], ['/auth/verify-email', W + '/auth/verify-email'],
    ['/billing/pay?_ptxn=txn_qa', W + '/billing/pay?_ptxn=txn_qa'],
  ] as [string, string, string?][]) expect(await raw(page, HOSTS.legacy, path, cookie), path).toMatchObject({ status: 307, location });
  // Never redirected: API proxy (webhooks, unsubscribe, OAuth callbacks) and static files.
  for (const path of ['/api/health', '/api/public/unsubscribe?token=x', '/api/webhooks/billing/paddle'])
    expect((await raw(page, HOSTS.legacy, path)).status, path).not.toBe(307);
  for (const path of ['/favicon.ico', '/googlec56484beef530ab2.html'])
    expect((await raw(page, HOSTS.legacy, path)).status, path).toBe(200);
  // Reset and verification tokens sit in the fragment, which the browser keeps across the redirect.
  // (The reset page then removes the token from the address bar, so record the navigations.)
  await fixture(page);
  const seen: string[] = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) seen.push(frame.url()); });
  await page.goto(L + '/auth/reset-password#token=qa-reset-token');
  await expect(page.locator('.auth-card')).toBeVisible();
  expect(seen).toContain(W + '/auth/reset-password#token=qa-reset-token');
});
