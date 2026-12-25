import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Public landing page at /. Mocked APIs only (the API proxy points at a closed port); nothing leaves the machine.
const ORIGIN = 'http://127.0.0.1:3105';
const THEME_KEY = 'emailgenz-site-theme';

async function fixture(page: Page, { signedIn = false }: { signedIn?: boolean } = {}) {
  const log = { errors: [] as string[], api: [] as string[] };
  page.on('pageerror', e => log.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/status of 401/.test(m.text())) log.errors.push(m.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) throw Error('External request blocked in landing fixture: ' + url.origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    log.api.push(route.request().method() + ' ' + url.pathname);
    if (url.pathname === '/api/auth/me') return signedIn
      ? route.fulfill({ json: { user: { id: 'qa-owner', email: 'owner@example.test', displayName: 'QA owner', emailVerified: true } } })
      : route.fulfill({ status: 401, json: { message: 'Authentication required' } });
    if (url.pathname === '/api/auth/config') return route.fulfill({ json: { registrationMode: 'open', emailDeliveryAvailable: true } });
    if (url.pathname === '/api/workspaces') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: { message: 'Not in landing fixture' } });
  });
  return log;
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test('visitors without a session get the public landing page, not the application', async ({ page }) => {
  const log = await fixture(page);
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  // Server-rendered: the landing page is in the HTML itself.
  const html = await response!.text();
  expect(html).toContain('Email Marketing.');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Email Marketing.');
  for (const name of ['Home', 'Features', 'How It Works', 'Sending Solutions', 'Pricing', 'FAQ'])
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true })).toBeVisible();
  for (const id of ['features', 'how-it-works', 'solutions', 'pricing', 'faq']) await expect(page.locator('#' + id)).toBeAttached();
  await expect(page.locator('.app-shell, .auth-card')).toHaveCount(0);
  // Only the session check runs; no workspace or campaign data is requested.
  await page.waitForTimeout(400);
  expect(log.api.filter(r => r !== 'GET /api/auth/me')).toEqual([]);
  expect(log.errors).toEqual([]);
});

test('Login and Get Started open the existing login and signup screens', async ({ page }) => {
  await fixture(page);
  await page.goto('/');
  const header = page.locator('.mk-header');
  await expect(header.getByRole('link', { name: 'Login', exact: true })).toHaveAttribute('href', '/auth/login');
  await expect(header.getByRole('link', { name: 'Get Started', exact: true })).toHaveAttribute('href', '/auth/signup');
  await header.getByRole('link', { name: 'Login', exact: true }).click();
  await expect(page).toHaveURL(ORIGIN + '/auth/login');
  await expect(page.locator('.auth-card')).toBeVisible();
  await expect(page.getByLabel('Email address')).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: 'Get Started Free' }).click();
  await expect(page).toHaveURL(ORIGIN + '/auth/signup');
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Get Started Today' })).toHaveAttribute('href', '/auth/signup');
  // The auth screen's logo still leads home, which is now the landing page.
  await page.goto('/auth/login');
  await page.locator('.auth-brand').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Email Marketing.');
});

test('a browser with a session cookie gets the application; an expired session shows the existing sign-in screen', async ({ page }) => {
  await fixture(page);
  await page.context().addCookies([{ name: 'saas_session', value: 'expired-fixture', url: ORIGIN }]);
  const html = await (await page.goto('/'))!.text();
  expect(html).not.toContain('mk-hero');
  await expect(page.locator('.auth-card')).toBeVisible();
  await expect(page.locator('.mk')).toHaveCount(0);
});

test('signed-in visitors whose cookie the server cannot see still reach the application', async ({ page }) => {
  await fixture(page, { signedIn: true });
  await page.goto('/');
  await expect(page.locator('.mk')).toHaveCount(0);
  await expect(page.locator('.auth-card')).toHaveCount(0);
});

test('application deep links and OAuth returns still open the application', async ({ page }) => {
  await fixture(page);
  for (const target of ['/#billing', '/#billing?checkout=success', '/#company', '/?google_result=connected#onboarding']) {
    await page.goto(target);
    await expect(page.locator('.auth-card'), target).toBeVisible(); // signed out: the existing sign-in screen, as before
    await expect(page.locator('.mk'), target).toHaveCount(0);
  }
  // Landing anchors stay on the landing page (fresh load: the app rewrote the URL, so a goto would only change the hash).
  await page.goto('about:blank');
  await page.goto('/#pricing');
  await expect(page.locator('#pricing')).toBeVisible();
  await expect(page.locator('.auth-card')).toHaveCount(0);
});

test('plan names and prices match the billing catalog; only Managed Sending is marked coming soon', async ({ page }) => {
  await fixture(page);
  await page.goto('/#pricing');
  const catalog = fs.readFileSync(path.join(__dirname, '../../backend/src/billing/catalog.ts'), 'utf8');
  const plans = [...catalog.matchAll(/(\w+): \{ product: '\w+', name: '([^']+)'.*?expectedMonthlyCents: (\d+)/g)].map(m => ({ key: m[1], name: m[2], price: Number(m[3]) / 100 }));
  expect(plans.map(p => p.key)).toEqual(['GOOGLE', 'DOMAIN', 'MANAGED', 'COMPANY_STANDARD', 'COMPANY_UNLIMITED']);
  for (const plan of plans) {
    const card = page.locator('.mk-plan', { has: page.getByRole('heading', { name: plan.name, exact: true }) });
    await expect(card, plan.name).toHaveCount(1);
    await expect(card.locator('.mk-plan-price strong')).toHaveText('$' + plan.price);
  }
  await expect(page.locator('.mk-plan .mk-badge-soon')).toHaveCount(1);
  for (const name of ['Managed Sending']) {
    const card = page.locator('.mk-plan', { has: page.getByRole('heading', { name, exact: true }) });
    await expect(card.locator('.mk-badge-soon')).toHaveText('Coming soon');
    await expect(card.getByRole('link')).toHaveCount(0); // no subscribe link for a plan that cannot be used yet
  }
  for (const name of ['Google Sending', 'Domain Sending', 'Company Standard', 'Company Unlimited']) {
    const card = page.locator('.mk-plan', { has: page.getByRole('heading', { name, exact: true }) });
    await expect(card.getByRole('link', { name: 'Get started' })).toHaveAttribute('href', '/auth/signup');
  }
});

test('footer uses the existing legal pages and FAQ answers open', async ({ page }) => {
  await fixture(page);
  await page.goto('/');
  const legal = page.getByRole('navigation', { name: 'Legal' });
  await expect(legal.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/legal/privacy');
  await expect(legal.getByRole('link', { name: 'Terms & Conditions' })).toHaveAttribute('href', '/legal/terms');
  const item = page.locator('.mk-faq-item').filter({ hasText: 'Can I use my own sending domain?' });
  await item.locator('summary').click();
  await expect(item).toContainText('publish the DNS records');
  await expect(page.locator('.mk-faq-item')).toHaveCount(10);
});

test('theme follows the system on first visit, switches instantly, persists, and leaves the app theme alone', async ({ browser }) => {
  for (const scheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    await fixture(page);
    await page.goto('/');
    await expect(page.locator('.mk')).toHaveAttribute('data-mk-theme', scheme);
    const toggle = page.locator('.mk-theme-toggle');
    await expect(toggle).toHaveAccessibleName(scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    const other = scheme === 'dark' ? 'light' : 'dark';
    await toggle.click();
    await expect(page.locator('.mk')).toHaveAttribute('data-mk-theme', other);
    expect(await page.evaluate(k => localStorage.getItem(k), THEME_KEY)).toBe(other);
    await page.reload();
    await expect(page.locator('.mk')).toHaveAttribute('data-mk-theme', other);
    // The application's theme setting and root attribute are untouched.
    expect(await page.evaluate(() => [localStorage.getItem('campaignos-theme'), document.documentElement.dataset.theme ?? null])).toEqual([null, null]);
    // The logo artwork matches the site theme.
    await expect(page.locator(`.mk-header .brand-art-on-${other}`)).toBeVisible();
    await expect(page.locator(`.mk-header .brand-art-on-${scheme}`)).toBeHidden();
    await context.close();
  }
});

test('text colours meet WCAG AA contrast in both themes', async ({ page }) => {
  await fixture(page);
  await page.goto('/');
  for (const theme of ['dark', 'light']) {
    await page.evaluate(t => { document.querySelector<HTMLElement>('.mk')!.dataset.mkTheme = t; }, theme);
    const ratios = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.mk')!);
      const rgb = (name: string) => { const probe = document.createElement('i'); probe.style.color = style.getPropertyValue(name); document.querySelector('.mk')!.appendChild(probe); const [r, g, b] = getComputedStyle(probe).color.match(/\d+/g)!.map(Number); probe.remove(); return [r, g, b]; };
      const lum = ([r, g, b]: number[]) => { const f = (c: number) => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
      const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
      const out: Record<string, number> = {};
      for (const fg of ['--mk-text', '--mk-muted', '--mk-faint', '--mk-heading', '--mk-link', '--mk-accent', '--mk-soon-text', '--mk-live-text'])
        for (const bg of ['--mk-bg', '--mk-bg-alt', '--mk-surface', '--mk-surface-2']) out[`${fg} on ${bg}`] = Math.round(ratio(rgb(fg), rgb(bg)) * 100) / 100;
      return out;
    });
    for (const [pair, value] of Object.entries(ratios)) expect(value, `${theme}: ${pair}`).toBeGreaterThanOrEqual(4.5);
  }
});

for (const theme of ['light', 'dark'] as const) for (const width of [375, 768, 1280, 1440]) {
  test(`layout ${theme} ${width}px: no horizontal overflow, menu works, no console errors`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(([k, t]) => localStorage.setItem(k, t), [THEME_KEY, theme]);
    const log = await fixture(page);
    await page.goto('/');
    await expect(page.locator('.mk')).toHaveAttribute('data-mk-theme', theme);
    expect(await noOverflow(page)).toBe(true);
    if (width < 980) {
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
      const menu = page.getByRole('button', { name: 'Open menu' });
      await menu.click();
      const mobile = page.getByRole('navigation', { name: 'Mobile' });
      await expect(mobile.getByRole('link', { name: 'Pricing' })).toBeVisible();
      await expect(page.locator('#mk-mobile-menu').getByRole('link', { name: 'Login' })).toHaveAttribute('href', '/auth/login');
      await mobile.getByRole('link', { name: 'Pricing' }).click();
      await expect(page.locator('#mk-mobile-menu')).toBeHidden();
      await page.getByRole('button', { name: 'Open menu' }).click();
      await page.keyboard.press('Escape');
      await expect(page.locator('#mk-mobile-menu')).toBeHidden();
    } else {
      await expect(page.getByRole('button', { name: 'Open menu' })).toBeHidden();
    }
    fs.mkdirSync('test-results/landing-evidence', { recursive: true });
    await page.screenshot({ path: `test-results/landing-evidence/landing-${theme}-${width}.png`, fullPage: true });
    expect(log.errors).toEqual([]);
  });
}

test('/home always shows the public website, also to signed-in visitors', async ({ page }) => {
  const log = await fixture(page, { signedIn: true });
  await page.context().addCookies([{ name: 'saas_session', value: 'signed-in-fixture', url: ORIGIN }]);
  const response = await page.goto('/home');
  expect(response?.status()).toBe(200);
  expect(await response!.text()).toContain('mk-hero');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Email Marketing.');
  await page.waitForTimeout(400);
  await expect(page.locator('.app-shell, .auth-card')).toHaveCount(0);
  expect(log.api).toEqual([]); // the website itself loads no account data
  // In-page navigation stays on /home.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pricing', exact: true }).click();
  await expect(page).toHaveURL(ORIGIN + '/home#pricing');
  await expect(page.locator('.mk')).toHaveCount(1);
  // Not indexed: / is the canonical homepage.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(log.errors).toEqual([]);
});
