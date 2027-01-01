import { test, expect, type Page, type Request } from '@playwright/test';
import { LEGAL_VERSION } from '../lib/legal';

// Signup, verification, resend and reset screens against a production build with mocked APIs (no network).
const ORIGIN = 'http://127.0.0.1:3105';
const TOKEN = 'a'.repeat(43);
type Reply = { status?: number; json: unknown };

async function mockApi(page: Page, replies: Record<string, Reply | ((request: Request) => Reply)>) {
  const seen: { path: string; body: any }[] = [];
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) throw Error('Unexpected external request ' + url.origin);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    seen.push({ path: url.pathname, body: request.postDataJSON() });
    if (url.pathname === '/api/auth/config') return route.fulfill({ json: { legalVersion: LEGAL_VERSION, registrationMode: 'open', emailDeliveryAvailable: true } });
    const reply = replies[`${request.method()} ${url.pathname}`];
    if (!reply) return route.fulfill({ status: 404, json: { message: 'Not mocked' } });
    const value = typeof reply === 'function' ? reply(request) : reply;
    return route.fulfill({ status: value.status ?? 201, json: value.json });
  });
  return { seen, errors };
}

test('verification success shows the message, then moves to sign in with a banner', async ({ page }) => {
  const { errors } = await mockApi(page, { 'POST /api/auth/verify-email': { json: { status: 'VERIFIED', message: 'Email verified successfully. You can now sign in.' } } });
  await page.goto('/auth/verify-email#token=' + TOKEN);
  await page.getByRole('button', { name: 'Confirm email verification' }).click();
  await expect(page.getByRole('status')).toContainText('Email verified successfully. You can now sign in.');
  await expect(page.getByRole('status')).toContainText('Taking you to sign in…');
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/auth/login');
  await page.waitForURL(/\/auth\/login/, { timeout: 10000 });
  await expect(page.getByRole('status')).toHaveText('Email verified successfully. You can now sign in.');
  await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('an already-used link says the email is already verified and offers sign in (no expired error, no redirect)', async ({ page }) => {
  await mockApi(page, { 'POST /api/auth/verify-email': { json: { status: 'ALREADY_VERIFIED', message: 'Your email is already verified.' } } });
  await page.goto('/auth/verify-email#token=' + TOKEN);
  await page.getByRole('button', { name: 'Confirm email verification' }).click();
  await expect(page.getByRole('status')).toHaveText('Your email is already verified.');
  await expect(page.locator('.form-error')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  await page.waitForTimeout(3500);
  await expect(page).toHaveURL(ORIGIN + '/auth/verify-email');
});

test('an expired link explains it and resends to the entered address, with a visible cooldown', async ({ page }) => {
  const { seen } = await mockApi(page, {
    'POST /api/auth/verify-email': { status: 410, json: { message: 'This verification link has expired. Request a new verification email.', code: 'LINK_EXPIRED' } },
    'POST /api/auth/resend-verification': { json: { status: 'SENT', message: 'If this email has an account waiting for verification, a new verification link is on its way.' } },
  });
  await page.goto('/auth/verify-email#token=' + TOKEN);
  await page.getByRole('button', { name: 'Confirm email verification' }).click();
  await expect(page.locator('.form-error')).toHaveText('This verification link has expired. Request a new verification email.');
  const resend = page.getByRole('button', { name: 'Resend verification email' });
  await expect(resend).toBeDisabled();
  await page.getByLabel('Email address', { exact: true }).fill('person@example.test');
  await resend.click();
  await expect(page.getByRole('status')).toContainText('a new verification link is on its way');
  await expect(resend).toBeDisabled();
  await expect(page.locator('.auth-cooldown')).toContainText(/You can request another email in (60|59|58)s\./);
  expect(seen.filter(r => r.path === '/api/auth/resend-verification').map(r => r.body)).toEqual([{ email: 'person@example.test' }]);
  for (const width of [390, 1280]) { await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true); }
});

test('duplicate signup shows the existing-account message with Sign in and Forgot password', async ({ page }) => {
  await mockApi(page, { 'POST /api/auth/signup': { status: 409, json: { message: "An account with this email already exists. Please sign in or reset your password if you've forgotten it.", code: 'ACCOUNT_EXISTS' } } });
  await page.goto('/auth/signup');
  await page.getByLabel('Email address', { exact: true }).fill('taken@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByLabel('Confirm password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByRole('checkbox', { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.locator('.form-error')).toHaveText("An account with this email already exists. Please sign in or reset your password if you've forgotten it.");
  const actions = page.locator('.auth-actions');
  await expect(actions.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/auth/login');
  await expect(actions.getByRole('link', { name: 'Forgot password?', exact: true })).toHaveAttribute('href', '/auth/forgot-password');
  await expect(page.getByRole('button', { name: 'Resend verification email' })).toHaveCount(0);
});

test('signup success hides the form and starts the resend cooldown; a cooldown answer is shown clearly', async ({ page }) => {
  await mockApi(page, {
    'POST /api/auth/signup': { json: { status: 'CREATED', message: 'Account created. We sent a verification link to new@example.test. Open it within 24 hours, then sign in.' } },
  });
  await page.goto('/auth/signup');
  await page.getByLabel('Email address', { exact: true }).fill('new@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByLabel('Confirm password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByRole('checkbox', { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Account created. We sent a verification link to new@example.test.');
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resend verification email' })).toBeDisabled();
  await expect(page.locator('.auth-cooldown')).toBeVisible();
});

test('login shows the not-verified answer and keeps resend available; reset success returns to sign in', async ({ page }) => {
  await mockApi(page, {
    'POST /api/auth/login': { status: 403, json: { message: 'Verify your email before signing in. Check your inbox or resend the verification email.', code: 'EMAIL_NOT_VERIFIED' } },
    'POST /api/auth/resend-verification': { json: { status: 'ALREADY_VERIFIED', message: 'This email is already verified. You can sign in.' } },
    'POST /api/auth/reset-password': { json: { status: 'PASSWORD_RESET', message: 'Password updated. Sign in with your new password. Other devices have been signed out.' } },
  });
  await page.goto('/auth/login');
  await page.getByLabel('Email address', { exact: true }).fill('person@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Synthetic passphrase');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('.form-error')).toContainText('Verify your email before signing in.');
  await page.getByRole('button', { name: 'Resend verification email' }).click();
  await expect(page.getByRole('status')).toHaveText('This email is already verified. You can sign in.');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible(); // the login form stays

  await page.goto('/auth/reset-password#token=' + TOKEN);
  await page.getByLabel('New password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByLabel('Confirm password', { exact: true }).fill('Synthetic new passphrase');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByRole('status')).toContainText('Password updated.');
  await page.waitForURL(/\/auth\/login/, { timeout: 10000 });
  await expect(page.getByRole('status')).toHaveText('Password updated. Sign in with your new password.');
});
