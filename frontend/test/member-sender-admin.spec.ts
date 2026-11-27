import { test, expect, type Page } from '@playwright/test';

// Phase 3B: Contributors member administration and Sender identities access controls.
// Mocked APIs only: every write is recorded and answered locally; nothing leaves the browser.
type Write = { method: string; path: string; body: any };
const NOTE = 'CEO approved shared use of the team inbox in writing.';
const people = {
  owner: { id: 'u-owner', email: 'owner@example.test', displayName: 'QA owner' },
  admin: { id: 'u-admin', email: 'admin@example.test', displayName: 'Ada Admin' },
  manager: { id: 'u-mgr', email: 'manager@example.test', displayName: 'Max Manager' },
  editor: { id: 'u-ed', email: 'editor@example.test', displayName: 'Eve Editor' },
  analyst: { id: 'u-an', email: 'analyst@example.test', displayName: null },
};
const ROLES: Record<string, string> = { owner: 'OWNER', admin: 'ADMIN', manager: 'CAMPAIGN_MANAGER', editor: 'EDITOR', analyst: 'ANALYST' };
const members = Object.entries(people).map(([k, user]) => ({ id: 'm-' + k, role: ROLES[k], status: k === 'analyst' ? 'SUSPENDED' : 'ACTIVE', user }));
function overview(actor: 'owner' | 'admin') {
  const assignable = actor === 'owner' ? ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'] : ['CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'];
  return { actorRole: ROLES[actor], assignableRoles: assignable, invitations: [{ id: 'i-editor', email: 'newhire@example.test', role: 'EDITOR', expiresAt: '2026-12-04T10:00:00Z', createdAt: '2026-11-27T10:00:00Z', revocable: true }, { id: 'i-admin', email: 'admin2@example.test', role: 'ADMIN', expiresAt: '2026-12-04T10:00:00Z', createdAt: '2026-11-27T10:00:00Z', revocable: actor === 'owner' }],
    members: members.map(m => ({ id: m.id, userId: m.user.id, email: m.user.email, displayName: m.user.displayName, role: m.role, status: m.status, joinedAt: '2026-11-01T10:00:00Z', self: m.user.id === (people as any)[actor].id, manageable: m.user.id !== (people as any)[actor].id && assignable.includes(m.role), activeSenderGrants: m.id === 'm-manager' ? 1 : 0, personalSenders: m.id === 'm-manager' ? 1 : 0, googleConnections: m.id === 'm-editor' ? 1 : 0 })) };
}
const relay = { id: 'r1', label: 'Company SMTP', mode: 'SMTP', version: 1 };
const identity = (o: any) => ({ replyTo: '', postalAddress: '1 Market Street', verificationStatus: 'MAILBOX_CONFIRMED', verifiedAt: '2026-11-20T10:00:00Z', disabledAt: null, version: 1, relay, confirmation: { available: true, reason: null }, mailboxType: null, assignedUserId: null, classifiedEmail: null, ownerConfirmedByUserId: null, ownerConfirmedEmail: null, ownerConfirmedAt: null, ...o });
function identities(admin: boolean) {
  return [
    identity({ id: 's-legacy', email: 'legacy@news.qa.test', displayName: 'Legacy sender' }),
    identity({ id: 's-personal', email: 'max.sales@news.qa.test', displayName: 'Max at QA', mailboxType: 'PERSONAL', assignedUserId: 'u-mgr', classifiedEmail: 'max.sales@news.qa.test' }),
    identity({ id: 's-shared', email: 'team@news.qa.test', displayName: 'QA team', mailboxType: 'SHARED', classifiedEmail: 'team@news.qa.test', ownerConfirmedEmail: 'team@news.qa.test', ownerConfirmedAt: '2026-11-25T10:00:00Z', ...(admin ? { classificationNote: NOTE } : {}) }),
  ];
}
const grants = [{ id: 'g-mgr', kind: 'SHARED', senderAddressId: 's-shared', userId: 'u-mgr', grantedAt: '2026-11-26T10:00:00Z', membership: { role: 'CAMPAIGN_MANAGER', status: 'ACTIVE', user: people.manager } }];
const diagnostics = { enforced: false, checkedJobs: 2, wouldBlock: 1, items: [{ jobId: 'abcdef12-0000-4000-8000-000000000001', campaignId: 'c1', state: 'QUEUED', mode: 'SMTP', senderId: 's-legacy', actorUserId: 'u-mgr', authorized: false, issues: ['SENDER_CLASSIFICATION_REQUIRED', 'SENDER_NOT_AUTHORIZED_FOR_ACTOR'] }, { jobId: 'abcdef12-0000-4000-8000-000000000002', campaignId: 'c2', state: 'RUNNING', mode: 'SMTP', senderId: 's-shared', actorUserId: 'u-mgr', authorized: true, issues: [] }] };

async function fixture(page: Page, actor: 'owner' | 'admin' | 'editor', { legacyApi = false }: { legacyApi?: boolean } = {}) {
  const log = { requests: [] as string[], writes: [] as Write[], errors: [] as string[] };
  page.on('pageerror', e => log.errors.push(e.message));
  const role = ROLES[actor], admin = ['owner', 'admin'].includes(actor);
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1:3105') throw Error('External request blocked in member/sender fixture');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const m = request.method(), p = url.pathname; log.requests.push(m + ' ' + p);
    if (m !== 'GET') { log.writes.push({ method: m, path: p, body: request.postDataJSON() }); return route.fulfill({ status: 201, json: { ok: true, removed: true, revokedGrants: 0, revokedSenderGrants: 0, googleDisconnectFailures: 0 } }); }
    if (p === '/api/auth/me') return route.fulfill({ json: { user: (people as any)[actor] } });
    if (p === '/api/workspaces') return route.fulfill({ json: [{ role, workspace: { id: 'qa', name: 'QA workspace', slug: 'qa' } }] });
    const rest = p.replace(/^\/api\/workspaces\/qa/, '');
    const forbidden = { status: 403, json: { message: 'Only workspace Owners and Admins can manage members.' } };
    const replies: Record<string, unknown> = {
      '': { workspace: { id: 'qa', name: 'QA workspace', slug: 'qa' }, role },
      '/summary': { members: 4, contacts: 2, subscribed: 1, unsubscribed: 1, segments: 1, campaigns: 1, recentImports: 0, recentContacts: [], recentImportJobs: [] },
      '/members': members, '/contacts': { items: [], total: 0 }, '/tags': [], '/segments': [], '/contacts/imports': [], '/suppressions': { items: [], total: 0 },
      '/sending/settings': { configured: true, smtpEnabled: true, perDay: 500, perMinute: 20, publicOrigin: 'https://app.example.test' },
      '/sending/domains': { items: [{ id: 'd1', domain: 'news.qa.test', status: 'VERIFIED' }] }, '/sending/relays': { items: [] }, '/sending/identities': { items: identities(admin) },
      '/sending/health': { jobs: [], events: [], observability: 'Provider acceptance is not confirmed delivery.' },
    };
    if (legacyApi && ['/member-admin', '/sending/sender-grants', '/sending/sender-grants/diagnostics'].includes(rest)) return route.fulfill({ status: 404, json: { message: 'Cannot GET' } });
    if (admin) Object.assign(replies, { '/member-admin': overview(actor as 'owner' | 'admin'), '/sending/sender-grants': { enforced: false, items: grants }, '/sending/sender-grants/diagnostics': diagnostics });
    else if (['/member-admin', '/sending/sender-grants', '/sending/sender-grants/diagnostics'].includes(rest)) return route.fulfill(forbidden);
    if (rest in replies) return route.fulfill({ json: replies[rest] });
    return route.fulfill({ status: 404, json: { message: 'Not available in member/sender fixture' } });
  });
  return log;
}
const row = (page: Page, text: string) => page.locator('.member-admin-table tbody tr').filter({ hasText: text });
const card = (page: Page, email: string) => page.locator('.sending-domain-card').filter({ has: page.getByText(email, { exact: true }) });
async function openSenders(page: Page) { await page.goto('/#sending'); await page.getByRole('tab', { name: 'Sender identities' }).click(); }
async function noHorizontalScroll(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0); }

test('owner manages members: role change, suspend, remove with consequences, revoke invitation', async ({ page }) => {
  const log = await fixture(page, 'owner'); await page.goto('/#contributors');
  await expect(page.getByRole('heading', { name: 'Workspace contributors' })).toBeVisible();
  const self = row(page, 'owner@example.test'); await expect(self).toContainText('(you)'); await expect(self.getByRole('button')).toHaveCount(0); await expect(self.getByRole('combobox')).toHaveCount(0);
  await page.getByLabel('Role for editor@example.test').selectOption('ANALYST'); await row(page, 'editor@example.test').getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => log.writes.find(w => w.path.endsWith('/members/m-editor/role'))?.body).toEqual({ role: 'ANALYST' });
  await row(page, 'manager@example.test').getByRole('button', { name: 'Suspend' }).click(); await expect.poll(() => log.writes.some(w => w.path.endsWith('/members/m-manager/suspend'))).toBe(true);
  await expect(row(page, 'analyst@example.test').getByRole('button', { name: 'Reactivate' })).toBeVisible();
  await row(page, 'editor@example.test').getByRole('button', { name: 'Remove' }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog.getByRole('heading', { name: 'Remove editor@example.test?' })).toBeVisible();
  await expect(dialog).toContainText('1 Google connection(s) they connected are disconnected.'); await expect(dialog).toContainText('cannot be resumed on their behalf');
  const confirm = dialog.getByRole('button', { name: 'Remove member' }); await expect(confirm).toBeDisabled();
  await dialog.getByLabel('I understand and want to remove this member.').check(); await confirm.click();
  await expect.poll(() => log.writes.find(w => w.path.endsWith('/members/m-editor/remove'))?.body).toEqual({ confirm: true });
  await page.locator('.member-admin-table tbody tr').filter({ hasText: 'newhire@example.test' }).getByRole('button', { name: 'Revoke' }).click();
  await expect.poll(() => log.writes.some(w => w.path.endsWith('/invitations/i-editor/revoke'))).toBe(true);
  expect(log.errors).toEqual([]);
});

test('admin cannot manage owners or admins and cannot assign those roles', async ({ page }) => {
  const log = await fixture(page, 'admin'); await page.goto('/#contributors');
  await expect(page.getByLabel('Role for editor@example.test')).toBeVisible(); await expect(row(page, 'owner@example.test')).toBeVisible();
  for (const email of ['owner@example.test', 'admin@example.test']) { await expect(row(page, email).getByRole('combobox')).toHaveCount(0); await expect(row(page, email).getByRole('button')).toHaveCount(0); }
  const options = await page.getByLabel('Role for editor@example.test').locator('option').allTextContents(); expect(options).toEqual(['Editor', 'Campaign manager', 'Analyst']);
  await expect(page.locator('.member-admin-table tbody tr').filter({ hasText: 'admin2@example.test' }).getByRole('button', { name: 'Revoke' })).toHaveCount(0);
  await expect(page.getByText('Only an Owner can manage Owners and Admins.', { exact: false })).toBeVisible(); expect(log.errors).toEqual([]);
});

test('ordinary members see the read-only contributor list and no sender administration', async ({ page }) => {
  const log = await fixture(page, 'editor'); await page.goto('/#contributors');
  await expect(page.getByRole('heading', { name: 'Workspace contributors' })).toBeVisible(); await expect(page.locator('.member-admin')).toHaveCount(0); await expect(page.getByRole('cell', { name: 'manager@example.test' })).toBeVisible();
  await openSenders(page); await expect(page.getByRole('heading', { name: 'QA team', exact: true })).toBeVisible();
  await expect(page.locator('.sender-access')).toHaveCount(0); await expect(page.locator('.sender-diagnostics')).toHaveCount(0); await expect(page.getByText(NOTE)).toHaveCount(0);
  expect(log.requests.filter(r => /member-admin|sender-grants/.test(r))).toEqual([]); expect(log.writes).toEqual([]); expect(log.errors).toEqual([]);
});

test('owner classifies senders, sees confirmation state and diagnostics, grants and revokes access', async ({ page }) => {
  const log = await fixture(page, 'owner'); await openSenders(page);
  const diag = page.getByRole('region', { name: 'Sender authorization diagnostics' }); await expect(diag).toContainText('Sender-grant enforcement is off (shadow mode).'); await expect(diag).toContainText('2 active job(s) checked, 1 would be blocked.'); await expect(diag).toContainText('Sender not classified · Dispatcher has no access grant'); await expect(diag).toContainText('Max Manager (manager@example.test)');
  const legacy = card(page, 'legacy@news.qa.test'); await expect(legacy.locator('.sender-access')).toContainText('Unclassified'); await expect(legacy).toContainText('keeps sending while sender-grant enforcement is off');
  await legacy.getByRole('button', { name: 'Classify sender' }).click(); let dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Personal mailbox/).check(); await dialog.getByLabel('Assigned employee').selectOption('u-ed'); await dialog.getByRole('button', { name: 'Save classification' }).click();
  await expect.poll(() => log.writes.find(w => w.path.endsWith('/identities/s-legacy/classification'))?.body).toEqual({ mailboxType: 'PERSONAL', assignedUserId: 'u-ed' });
  log.writes.length = 0; await legacy.getByRole('button', { name: 'Classify sender' }).click(); dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Shared company mailbox/).check(); await expect(dialog).toContainText('a new mailbox confirmation must be accepted by whoever controls the mailbox');
  await dialog.getByRole('button', { name: 'Save classification' }).click(); expect(log.writes).toEqual([]);
  await dialog.getByLabel('Company authorization').fill('Approved by the CEO on 27 November.'); await dialog.getByLabel(/I confirm this is a company-controlled mailbox/).check(); await dialog.getByRole('button', { name: 'Save classification' }).click();
  await expect.poll(() => log.writes.find(w => w.path.endsWith('/identities/s-legacy/classification'))?.body).toEqual({ mailboxType: 'SHARED', confirmShared: true, note: 'Approved by the CEO on 27 November.' });
  const personal = card(page, 'max.sales@news.qa.test'); await expect(personal).toContainText('Assigned to Max Manager (manager@example.test). Waiting for them to confirm'); await expect(personal).toContainText('An administrator cannot confirm on their behalf.'); await expect(personal).toContainText('Access can be granted after the mailbox confirmation is completed.'); await expect(personal.getByRole('button', { name: 'Grant access' })).toHaveCount(0);
  await personal.getByRole('button', { name: 'Change classification' }).click(); await expect(page.getByRole('dialog')).toContainText('revokes every current access grant'); await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  const shared = card(page, 'team@news.qa.test'); await expect(shared).toContainText('Shared use confirmed'); await expect(shared).toContainText(NOTE); await expect(shared.locator('.sender-grants li')).toContainText('Max Manager (manager@example.test)');
  log.writes.length = 0; await shared.locator('.sender-grants li').getByRole('button', { name: 'Revoke' }).click(); await expect.poll(() => log.writes.find(w => w.path.endsWith('/sender-grants/g-mgr/revoke'))?.body?.reason).toBe('Revoked in Sending infrastructure');
  const grant = shared.getByRole('button', { name: 'Grant access' }); await expect(grant).toBeDisabled(); await shared.getByLabel('Member to grant access to team@news.qa.test').selectOption('u-admin');
  await shared.getByLabel('I authorize this member to send from this shared mailbox.').check(); await grant.click();
  await expect.poll(() => log.writes.find(w => w.path.endsWith('/identities/s-shared/grants'))?.body).toEqual({ userId: 'u-admin', kind: 'SHARED', confirmShared: true });
  const options = await shared.getByLabel('Member to grant access to team@news.qa.test').locator('option').allTextContents(); expect(options.join(' ')).not.toMatch(/Editor|editor@|analyst@|manager@/);
  expect(log.errors).toEqual([]);
});

for (const [device, width, height] of [['desktop', 1440, 1000], ['phone', 390, 844]] as const) test(`${device} layout: contributors and sender access fit without horizontal scrolling`, async ({ page }) => {
  await page.setViewportSize({ width, height }); const log = await fixture(page, 'owner');
  await page.goto('/#contributors'); await expect(row(page, 'editor@example.test')).toBeVisible(); await noHorizontalScroll(page); await page.screenshot({ path: `test-results/member-sender-admin/${device}-contributors.png`, fullPage: true });
  await openSenders(page); await expect(card(page, 'team@news.qa.test').locator('.sender-access')).toBeVisible(); await noHorizontalScroll(page); await page.screenshot({ path: `test-results/member-sender-admin/${device}-senders.png`, fullPage: true });
  await card(page, 'legacy@news.qa.test').getByRole('button', { name: 'Classify sender' }).click(); await expect(page.getByRole('dialog')).toBeVisible(); await noHorizontalScroll(page);
  expect(log.errors).toEqual([]);
});

test('staged deployment: an older API without the new endpoints keeps Contributors and Sending infrastructure working', async ({ page }) => {
  const log = await fixture(page, 'owner', { legacyApi: true }); await page.goto('/#contributors');
  await expect(page.getByRole('cell', { name: 'editor@example.test' })).toBeVisible(); await expect(page.getByText('Member management is unavailable right now')).toBeVisible(); await expect(page.locator('.invite-form')).toBeVisible();
  await openSenders(page); await expect(page.getByRole('heading', { name: 'QA team', exact: true })).toBeVisible(); await expect(page.locator('.sender-access')).toHaveCount(0); await expect(page.locator('.sender-diagnostics')).toHaveCount(0);
  expect(log.writes).toEqual([]); expect(log.errors).toEqual([]);
});
