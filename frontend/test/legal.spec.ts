import { test, expect, type Page } from '@playwright/test';
import { LEGAL_PAGES, LEGAL_VERSION } from '../lib/legal';

// Public legal pages, signup acceptance and the in-app acceptance banner, against a production build with mocked APIs.
const ORIGIN = 'http://127.0.0.1:3105';

async function mockApi(page: Page, replies: Record<string, unknown>, seen: { path: string; method: string; body: any }[] = []) {
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) throw Error('Unexpected external request ' + url.origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    seen.push({ path: url.pathname, method: request.method(), body: request.postDataJSON() });
    const key = `${request.method()} ${url.pathname}`;
    const data = key in replies ? replies[key] : replies[url.pathname];
    if (data === undefined) return route.fulfill({ status: 404, json: { message: 'Not mocked: ' + key } });
    return typeof data === 'function' ? route.fulfill(await (data as any)(request)) : route.fulfill({ json: data });
  });
}

for (const { slug, title } of LEGAL_PAGES) {
  test(`legal page /legal/${slug} is public and links to every other legal page`, async ({ page }) => {
    const seen: any[] = [];
    await mockApi(page, {}, seen);
    await page.goto(`/legal/${slug}`);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByText(`Version ${LEGAL_VERSION}`)).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Legal documents' });
    for (const other of LEGAL_PAGES) await expect(nav.getByRole('link', { name: other.title, exact: true })).toHaveAttribute('href', `/legal/${other.slug}`);
    await expect(nav.getByRole('link', { name: title, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('body')).not.toContainText(/undefined|null|lorem/i);
    expect(seen, 'legal pages need no sign-in and no API').toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

test('/privacy is public and documents Google user data handling', async ({ page }) => {
  const seen: any[] = [];
  await mockApi(page, {}, seen);
  const response = await page.goto('/privacy');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  const body = page.locator('.legal-article');
  for (const text of ['https://www.googleapis.com/auth/gmail.send', 'Limited Use requirements', 'Google API Services User Data Policy',
    'We do not offer “Sign in with Google”', 'Resend', 'Data retention and account deletion', 'Third-party service providers',
    'Roots Multimedia (SMC-Private) Limited', 'does not currently offer self-service account deletion', 'To have a key removed, email'])
    await expect(body).toContainText(text);
  await expect(body.getByRole('link', { name: 'Google API Services User Data Policy' })).toHaveAttribute('href', 'https://developers.google.com/terms/api-services-user-data-policy');
  await expect(body.getByRole('link', { name: 'support@rootsmultimedia.com' }).first()).toHaveAttribute('href', 'mailto:support@rootsmultimedia.com');
  await expect(page.locator('body')).not.toContainText(/undefined|null|lorem/i);
  expect(seen, 'the privacy policy needs no sign-in and no API').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  // /legal/privacy shows the same policy.
  await page.goto('/legal/privacy');
  await expect(page.locator('.legal-article')).toContainText('Limited Use requirements');
});

test('/legal redirects to the Terms of Service', async ({ page }) => {
  await mockApi(page, {});
  await page.goto('/legal');
  await expect(page).toHaveURL(/\/legal\/terms$/);
});

test('signup requires accepting the legal terms and sends the version that was shown', async ({ page }) => {
  const seen: { path: string; method: string; body: any }[] = [];
  await mockApi(page, {
    '/api/auth/config': { legalVersion: LEGAL_VERSION, registrationMode: 'open', emailDeliveryAvailable: true, mfaAvailable: false, workspaceMfaPolicyAvailable: false },
    'POST /api/auth/signup': { message: 'Check your email.' },
  }, seen);
  await page.goto('/auth/signup');
  const legal = page.getByRole('navigation', { name: 'Legal' });
  for (const { slug, title } of LEGAL_PAGES) await expect(legal.getByRole('link', { name: title, exact: true })).toHaveAttribute('href', `/legal/${slug}`);
  await page.getByLabel('Email address', { exact: true }).fill('new@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByLabel('Confirm password', { exact: true }).fill('Synthetic new passphrase');
  const box = page.getByRole('checkbox', { name: /I agree to the Terms of Service/ });
  await expect(box).not.toBeChecked();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.locator('.form-error')).toHaveText('Accept the Terms of Service, Privacy Policy and Acceptable Use Policy to create an account.');
  expect(seen.filter(r => r.path === '/api/auth/signup')).toHaveLength(0);
  await box.check();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Check your email.');
  const sent = seen.filter(r => r.path === '/api/auth/signup');
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toMatchObject({ email: 'new@example.test', acceptTerms: true, legalVersion: LEGAL_VERSION });
});

test('sign-in page links to the legal pages', async ({ page }) => {
  await mockApi(page, { '/api/auth/config': { legalVersion: LEGAL_VERSION, registrationMode: 'open', emailDeliveryAvailable: true } });
  await page.goto('/auth/login');
  await expect(page.getByRole('navigation', { name: 'Legal' }).getByRole('link', { name: 'Privacy Policy', exact: true })).toHaveAttribute('href', '/legal/privacy');
});

test('an existing user who has not accepted the current terms sees a banner and can accept them', async ({ page }) => {
  const seen: { path: string; method: string; body: any }[] = [];
  const legal = (accepted: boolean) => ({ currentVersion: LEGAL_VERSION, acceptedVersion: accepted ? LEGAL_VERSION : null, acceptedAt: accepted ? '2026-12-20T10:00:00.000Z' : null, acceptanceRequired: !accepted });
  await mockApi(page, {
    '/api/auth/me': { user: { id: 'qa-owner', email: 'owner@example.test', displayName: 'QA owner', legal: legal(false) } },
    '/api/auth/config': { legalVersion: LEGAL_VERSION, registrationMode: 'closed', emailDeliveryAvailable: false, mfaAvailable: false, workspaceMfaPolicyAvailable: false },
    '/api/workspaces': [{ role: 'OWNER', workspace: { id: 'qa', name: 'QA workspace', slug: 'qa' } }],
    '/api/workspaces/qa/summary': { members: 1, contacts: 0, subscribed: 0, unsubscribed: 0, segments: 0, recentImports: 0, recentContacts: [], recentImportJobs: [] },
    'POST /api/auth/legal/accept': { legal: legal(true) },
  }, seen);
  await page.goto('/#overview');
  const banner = page.getByRole('region', { name: 'Updated terms' });
  await expect(banner).toContainText('Please review our legal terms.');
  await banner.getByRole('button', { name: 'I agree' }).click();
  await expect(banner).toHaveCount(0);
  const accepted = seen.filter(r => r.path === '/api/auth/legal/accept');
  expect(accepted).toHaveLength(1);
  expect(accepted[0].body).toEqual({ acceptTerms: true, legalVersion: LEGAL_VERSION });
  await expect(page.getByRole('navigation', { name: 'Legal' }).getByRole('link', { name: 'Terms of Service', exact: true })).toBeVisible();
});

test('a user who already accepted the current terms sees no banner', async ({ page }) => {
  await mockApi(page, {
    '/api/auth/me': { user: { id: 'qa-owner', email: 'owner@example.test', displayName: 'QA owner', legal: { currentVersion: LEGAL_VERSION, acceptedVersion: LEGAL_VERSION, acceptedAt: '2026-12-20T10:00:00.000Z', acceptanceRequired: false } } },
    '/api/workspaces': [{ role: 'OWNER', workspace: { id: 'qa', name: 'QA workspace', slug: 'qa' } }],
    '/api/workspaces/qa/summary': { members: 1, contacts: 0, subscribed: 0, unsubscribed: 0, segments: 0, recentImports: 0, recentContacts: [], recentImportJobs: [] },
  });
  await page.goto('/#overview');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Updated terms' })).toHaveCount(0);
});
