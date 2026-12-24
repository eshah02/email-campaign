// Managed Sending (owner decision 2026-12-24): a customer without a domain of their own sends campaigns from an
// address on EmailGenZ's shared sending subdomain (MANAGED_SENDING_DOMAIN), with their own display name and a
// reply-to address that is a verified account email of the workspace's Owner or an Admin.
//
// Pieces:
//  * PlatformSendingDomain: the shared subdomain, registered in EmailGenZ's campaign Resend account by a platform
//    administrator (setupPlatformDomain). A background refresh rechecks it; its sending key is restricted to this one
//    domain, stored encrypted, and read at submission time. It is never copied into a customer connection.
//  * ManagedSenderIdentity: one sender per workspace. Setup (setupManagedSender) creates a Resend-mode connection
//    whose credentials only name the platform domain, the sender address, the sender's grant to the Owner, and the
//    identity row, in one transaction.
//  * Dispatch: jobs on such a connection are billed as MANAGED and pass every usual check (consent, suppression,
//    unsubscribe, billing, plan and account limits, approval, suspensions, kill switch). The customer-domain checks
//    are replaced by managedSendingProblems() below, which checks the shared domain and the identity instead.
//  * Abuse protection: stricter workspace thresholds still apply, and a complaint guard can suspend the whole shared
//    domain (all Managed Sending only; Domain and Google Sending are unaffected).
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { managedSendingConfigured, managedSendingEnabled, managedSharedDomain } from '../billing/catalog';
import { billingEnforced, resolveBillingEntitlements } from '../billing/entitlements';
import { domainCapacity } from '../billing/domain-capacity';
import { publicDnsRecords } from './domain-onboarding-guidance';
import { ManagedProvider, ManagedProviderError, providerUuid } from './managed-provider';
import { recordSharedWebhook, sharedWebhook, WebhookSecretError } from './managed-webhook-secret';
import { managedWebhookEndpoint, managedWebhookInventory } from './managed-webhook-recovery';
import { resendEvents } from './resend-campaign';
import { clean, decryptCredentials, encryptCredentials, fail, mailbox, object } from './security';

export const PLATFORM_SCOPE = 'platform';
const keyScope = (domain: string) => 'platform-sending-domain:' + domain;
/** Statuses of the shared domain. Only VERIFIED (and not suspended) can send. */
export const PLATFORM_DOMAIN_STATUSES = ['PENDING', 'VERIFIED', 'RECHECK_REQUIRED'] as const;
/** The shared domain must have been confirmed with Resend within this window to send. */
export const PLATFORM_DOMAIN_FRESH_MS = 24 * 3600000;

/** Credentials of a Managed Sending connection: only the platform domain's name. */
export const isPlatformRelay = (credentials: Record<string, string> | null | undefined) => !!credentials?.platformDomain;
export function relayPlatformDomain(relay: any): string | null {
  if (!relay?.credentials || relay.mode !== 'RESEND') return null;
  try { return decryptCredentials(relay.workspaceId, relay.id, relay.credentials).platformDomain || null; } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------
// The shared platform domain (platform administrators only)
// ---------------------------------------------------------------------------------------------------------------
function requireConfiguredDomain(env: NodeJS.ProcessEnv = process.env) {
  const domain = managedSharedDomain(env);
  if (!domain) fail('Set MANAGED_SENDING_DOMAIN to the EmailGenZ sending subdomain first (for example send.emailgenz.com).', 503);
  return domain!;
}
export function publicPlatformDomain(row: any) {
  if (!row) return null;
  return { domain: row.domain, providerDomainId: row.providerDomainId, status: row.status, records: publicDnsRecords(row.records), hasSendingKey: !!row.encryptedKey, verifiedAt: row.verifiedAt, lastCheckedAt: row.lastCheckedAt, lastError: row.lastError, suspendedAt: row.suspendedAt, suspensionReason: row.suspensionReason };
}

/** Registers the shared domain in EmailGenZ's campaign Resend account (or adopts it if it is already there), then
 *  checks it once. Idempotent: an existing row is only rechecked. */
/** One setup or refresh of the shared domain at a time, across backend instances: a lease row (no database
 *  connection is held while Resend is called). Returns null when another holder has it. */
const PLATFORM_LEASE = 'platform-sending-domain-lease';
async function withPlatformLease<T>(db: any, fn: () => Promise<T>, ms = 180000): Promise<T | null> {
  const token = 1 + Math.floor(Math.random() * 2_000_000_000), now = new Date();
  await db.sendRateBucket.createMany({ data: [{ key: PLATFORM_LEASE, count: 0, resetAt: new Date(0) }], skipDuplicates: true });
  const got = await db.sendRateBucket.updateMany({ where: { key: PLATFORM_LEASE, resetAt: { lt: now } }, data: { count: token, resetAt: new Date(now.getTime() + ms) } });
  if (!got.count) return null;
  try { return await fn(); } finally { await db.sendRateBucket.updateMany({ where: { key: PLATFORM_LEASE, count: token }, data: { count: 0, resetAt: new Date(0) } }); }
}

export async function setupPlatformDomain(db: any, provider: ManagedProvider, pause: () => Promise<void>, actor: string) {
  try {
    const result = await withPlatformLease(db, () => registerPlatformDomain(db, provider, pause, actor));
    if (!result) fail('The EmailGenZ sending domain is being checked right now. Try again in a minute.', 409);
    return result;
  } catch (e) {
    if (e instanceof ManagedProviderError) throw new HttpException({ code: e.code, message: 'Resend could not complete this step (' + e.code + '). Check the campaign Resend management key and try again.' }, e.code === 'PROVIDER_RATE_LIMITED' ? 429 : 502);
    throw e;
  }
}
async function registerPlatformDomain(db: any, provider: ManagedProvider, pause: () => Promise<void>, actor: string) {
  const domain = requireConfiguredDomain();
  let row = await db.platformSendingDomain.findUnique({ where: { domain } });
  if (!row) {
    const taken = await db.sendingDomain.findFirst({ where: { OR: [{ domain }, { domain: { endsWith: '.' + domain } }] }, select: { id: true } });
    if (taken) fail('A workspace already registered this domain or one of its subdomains in Domain Sending. Resolve that first.', 409);
    let created: any = await findProviderDomain(provider, pause, domain);
    if (!created) {
      const capacity = await domainCapacity(provider, pause, db);
      if (capacity.state !== 'OK') fail(capacity.state === 'FULL' ? 'EmailGenZ\'s Resend account has no free domain slot (RESEND_DOMAIN_CAPACITY). Free one or upgrade the Resend plan first.' : 'The free domain capacity in EmailGenZ\'s Resend account could not be confirmed. Check RESEND_DOMAIN_CAPACITY and try again.', 409);
      await pause();
      created = await provider.request('/domains', 'POST', { name: domain, capabilities: { sending: 'enabled', receiving: 'disabled' } });
    }
    if (!providerUuid(created?.id) || created.name !== domain) throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID', true);
    row = await db.platformSendingDomain.create({ data: { domain, providerDomainId: created.id, records: publicDnsRecords(created.records) as any } });
    await db.platformAuditEvent.create({ data: { actorUserId: actor, action: 'managed_sending.domain_registered', metadata: { domain, providerDomainId: created.id } } });
  }
  await refreshUnlocked(db, provider, pause);
  const webhook = await ensureSharedWebhook(db, provider, pause);
  return { ...publicPlatformDomain(await db.platformSendingDomain.findUnique({ where: { domain } })), sharedWebhook: webhook };
}

/** Events for every domain in EmailGenZ's campaign Resend account arrive on one account-level webhook (the same one
 *  Domain Sending uses). Reuses the recorded webhook; creates it only when none exists, under the same durable fence
 *  as Domain Sending (1 = creation unresolved, 2 = created), so it is never created twice. */
const SHARED_WEBHOOK_FENCE = 'managed-shared-webhook';
async function ensureSharedWebhook(db: any, provider: ManagedProvider, pause: () => Promise<void>): Promise<'EXISTING' | 'CREATED'> {
  const configured = async (client: any) => { try { await sharedWebhook(client); return true; } catch (e) { if (e instanceof WebhookSecretError && e.code === 'NOT_CONFIGURED') return false; throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH'); } };
  if (await configured(db)) return 'EXISTING';
  const endpoint = managedWebhookEndpoint();
  const existing = await db.$transaction(async (tx: any) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SHARED_WEBHOOK_FENCE}))`;
    if (await configured(tx)) return true;
    const fence = await tx.sendRateBucket.findUnique({ where: { key: SHARED_WEBHOOK_FENCE } });
    if (fence?.count === 1 && fence.resetAt > new Date()) throw new ManagedProviderError('PROVIDER_SETUP_BUSY');
    if (fence?.count) throw new ManagedProviderError('SHARED_WEBHOOK_RECONCILIATION_REQUIRED', true);
    await tx.sendRateBucket.upsert({ where: { key: SHARED_WEBHOOK_FENCE }, create: { key: SHARED_WEBHOOK_FENCE, count: 1, resetAt: new Date(Date.now() + 60000) }, update: { count: 1, resetAt: new Date(Date.now() + 60000) } });
    return false;
  });
  if (existing) return 'EXISTING';
  try {
    await pause();
    if ((await managedWebhookInventory(provider)).some((h: any) => h.endpoint === endpoint)) throw new ManagedProviderError('SHARED_WEBHOOK_RECONCILIATION_REQUIRED', true);
    await pause();
    const hook = await provider.request('/webhooks', 'POST', { endpoint, events: resendEvents, status: 'enabled' });
    if (!providerUuid(hook?.id) || !/^whsec_[A-Za-z0-9+/=]+$/.test(hook.signing_secret || '') || Buffer.from(hook.signing_secret.slice(6), 'base64').length < 24) throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID', true);
    await db.$transaction(async (tx: any) => {
      await tx.sendRateBucket.update({ where: { key: SHARED_WEBHOOK_FENCE }, data: { count: 2, resetAt: new Date(0) } });
      await recordSharedWebhook(tx, hook.id, hook.signing_secret);
    });
    return 'CREATED';
  } catch (e) {
    if (e instanceof ManagedProviderError && !e.uncertain) await db.sendRateBucket.updateMany({ where: { key: SHARED_WEBHOOK_FENCE, count: 1 }, data: { count: 0, resetAt: new Date(0) } });
    throw e;
  }
}

async function findProviderDomain(provider: ManagedProvider, pause: () => Promise<void>, domain: string) {
  let after = '';
  for (let page = 0; page < 10; page++) {
    await pause();
    const list = await provider.request('/domains?limit=100' + (after ? '&after=' + after : ''));
    const rows = Array.isArray(list?.data) ? list.data : [];
    const hit = rows.find((d: any) => d?.name === domain);
    if (hit) return hit;
    if (!list?.has_more || !rows.length || !providerUuid(rows[rows.length - 1]?.id)) return null;
    after = rows[rows.length - 1].id;
  }
  return null;
}

/** Rechecks the shared domain with Resend: records, verification (one bounded trigger when unverified) and the
 *  domain-restricted sending key (created once, after verification). Never sends anything. */
export async function refreshPlatformDomain(db: any, provider: ManagedProvider, pause: () => Promise<void>) {
  if (!managedSharedDomain()) return null;
  return withPlatformLease(db, () => refreshUnlocked(db, provider, pause));
}
async function refreshUnlocked(db: any, provider: ManagedProvider, pause: () => Promise<void>) {
  const domain = managedSharedDomain();
  if (!domain) return null;
  const row = await db.platformSendingDomain.findUnique({ where: { domain } });
  if (!row) return null;
  const now = new Date();
  try {
    await pause();
    const remote = await provider.request('/domains/' + row.providerDomainId);
    if (remote?.id !== row.providerDomainId || remote?.name !== domain) throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH');
    const verified = remote.status === 'verified' && remote.capabilities?.sending !== 'disabled';
    const data: any = { records: publicDnsRecords(remote.records) as any, lastCheckedAt: now, lastError: null };
    if (!verified) {
      await pause();
      await provider.request('/domains/' + row.providerDomainId + '/verify', 'POST');
      data.status = row.verifiedAt ? 'RECHECK_REQUIRED' : 'PENDING';
    } else {
      if (!row.encryptedKey) {
        await pause();
        const key = await provider.request('/api-keys', 'POST', { name: 'managed-sending-' + domain.slice(0, 40), permission: 'sending_access', domain_id: row.providerDomainId });
        if (!providerUuid(key?.id) || typeof key.token !== 'string' || !/^re_[A-Za-z0-9_-]{10,200}$/.test(key.token)) throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID', true);
        data.apiKeyId = key.id;
        data.encryptedKey = encryptCredentials(PLATFORM_SCOPE, keyScope(domain), { apiKey: key.token, apiKeyId: key.id });
      }
      data.status = 'VERIFIED';
      if (!row.verifiedAt) data.verifiedAt = now;
    }
    await db.platformSendingDomain.update({ where: { domain }, data });
  } catch (e) {
    const code = e instanceof ManagedProviderError ? e.code : 'CHECK_FAILED';
    // A failed check never marks the domain broken on its own: the freshness window then stops sending if it lasts.
    await db.platformSendingDomain.update({ where: { domain }, data: { lastError: code } });
  }
  return db.platformSendingDomain.findUnique({ where: { domain } });
}

/** Suspends or resumes all Managed Sending (the shared domain only). Platform administrators only. */
export async function setPlatformDomainSuspension(db: any, actor: string, raw: unknown) {
  const b = object(raw, ['suspended', 'reason']);
  if (typeof b.suspended !== 'boolean') fail('Expected suspended: true or false');
  const reason = clean(b.reason, 'reason', 500, true);
  const domain = requireConfiguredDomain();
  const row = await db.platformSendingDomain.findUnique({ where: { domain } });
  if (!row) fail('The Managed Sending domain is not registered yet', 404);
  await db.$transaction(async (tx: any) => {
    await tx.platformSendingDomain.update({ where: { domain }, data: b.suspended ? { suspendedAt: new Date(), suspensionReason: 'PLATFORM_REVIEW' } : { suspendedAt: null, suspensionReason: null } });
    await tx.platformAuditEvent.create({ data: { actorUserId: actor, action: b.suspended ? 'managed_sending.domain_suspended' : 'managed_sending.domain_resumed', metadata: { domain, reason, previousSuspendedAt: row.suspendedAt, previousReason: row.suspensionReason } } });
  });
  return publicPlatformDomain(await db.platformSendingDomain.findUnique({ where: { domain } }));
}

/** Problems that stop the shared domain from sending right now (empty when it may send). */
export function platformDomainProblems(row: any, now = Date.now()): string[] {
  if (!managedSendingEnabled()) return ['MANAGED_SENDING_DISABLED'];
  if (!row || row.domain !== managedSharedDomain()) return ['MANAGED_DOMAIN_NOT_VERIFIED'];
  const errors: string[] = [];
  if (row.status !== 'VERIFIED' || !row.encryptedKey) errors.push('MANAGED_DOMAIN_NOT_VERIFIED');
  else if (!row.lastCheckedAt || now - new Date(row.lastCheckedAt).getTime() > PLATFORM_DOMAIN_FRESH_MS) errors.push('MANAGED_DOMAIN_RECHECK_REQUIRED');
  if (row.suspendedAt) errors.push('MANAGED_DOMAIN_SUSPENDED');
  return errors;
}

/** The domain-restricted sending key, read at submission time. Throws when the domain may not send. */
export async function platformSendingKey(db: any, domain: string): Promise<string> {
  const row = await db.platformSendingDomain.findUnique({ where: { domain } });
  const problems = platformDomainProblems(row);
  if (problems.length) throw new ManagedSendingBlocked(problems[0]);
  const key = decryptCredentials(PLATFORM_SCOPE, keyScope(domain), row.encryptedKey).apiKey;
  if (!/^re_[A-Za-z0-9_-]{10,200}$/.test(key || '')) throw new ManagedSendingBlocked('MANAGED_DOMAIN_NOT_VERIFIED');
  return key;
}
export class ManagedSendingBlocked extends Error { constructor(readonly code: string) { super(code); } }

// ---------------------------------------------------------------------------------------------------------------
// Abuse protection on the shared domain
// ---------------------------------------------------------------------------------------------------------------
const intEnv = (v: string | undefined, fallback: number, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : fallback; };
/** Number of different Managed Sending workspaces with a complaint in 24 hours that suspends the shared domain
 *  (default 3). A single workspace's complaints suspend that workspace (its own threshold), not everyone. */
export const domainComplaintLimit = (env: NodeJS.ProcessEnv = process.env) => intEnv(env.MANAGED_DOMAIN_COMPLAINT_LIMIT, 3, 1, 100);

/** After a complaint on a Managed Sending connection: suspends the shared domain when complaints came from at least
 *  the limit of different Managed Sending workspaces within 24 hours. Idempotent; never touches any other sending. */
export async function managedComplaintGuard(tx: any, relay: any, now = new Date()) {
  const domain = relayPlatformDomain(relay);
  if (!domain) return false;
  const identities = await tx.managedSenderIdentity.findMany({ where: { platformDomain: domain }, select: { relayId: true }, take: 10000 });
  const rows = await tx.campaignRecipient.findMany({ where: { complainedAt: { gte: new Date(now.getTime() - 86400000) }, job: { relayId: { in: identities.map((i: any) => i.relayId) } } }, distinct: ['workspaceId'], select: { workspaceId: true }, take: 1000 });
  const complaints = rows.length;
  if (complaints < domainComplaintLimit()) return false;
  const changed = await tx.platformSendingDomain.updateMany({ where: { domain, suspendedAt: null }, data: { suspendedAt: now, suspensionReason: 'COMPLAINT_THRESHOLD' } });
  if (changed.count) await tx.platformAuditEvent.create({ data: { actorUserId: null, action: 'managed_sending.domain_suspended', metadata: { domain, reason: 'COMPLAINT_THRESHOLD', automatic: true, workspacesWithComplaints: complaints } } });
  return changed.count > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Customer sender identity
// ---------------------------------------------------------------------------------------------------------------
// Each workspace chooses its own business display name and email prefix; the From address is always
// "<prefix>@<MANAGED_SENDING_DOMAIN>", built here from the saved prefix. The domain never comes from the browser.

/** Prefixes that could pass for EmailGenZ itself, a mailbox role or a system sender. Compared without hyphens,
 *  so "no-reply" and "noreply" are both refused. Never offered to a customer. */
const RESERVED = new Set(['abuse', 'account', 'accounts', 'admin', 'administrator', 'auth', 'billing', 'bounce', 'bounces', 'compliance', 'daemon', 'dkim', 'dmarc', 'donotreply', 'emailgenz', 'ftp', 'genz', 'help', 'helpdesk', 'hostmaster', 'info', 'legal', 'login', 'mail', 'mailer', 'mailerdaemon', 'noc', 'noreply', 'password', 'postmaster', 'privacy', 'root', 'security', 'signin', 'spf', 'support', 'sysadmin', 'system', 'unsubscribe', 'verification', 'verify', 'webmaster', 'www']);
export const PREFIX_RULES = 'Use 2 to 32 lowercase letters, numbers and single hyphens, starting and ending with a letter or number.';
const PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
export type PrefixProblem = 'INVALID' | 'RESERVED';
/** Normalizes a requested email prefix (trimmed, lowercase) and says why it cannot be used, if it cannot. */
export function checkPrefix(raw: unknown): { prefix: string; problem: PrefixProblem | null } {
  const prefix = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!PREFIX_PATTERN.test(prefix) || prefix.includes('--')) return { prefix, problem: 'INVALID' };
  const bare = prefix.replace(/-/g, '');
  if (RESERVED.has(bare) || bare.includes('emailgenz')) return { prefix, problem: 'RESERVED' };
  return { prefix, problem: null };
}
/** A prefix a workspace gives up is held for that workspace for exactly this many days (enforced by the database
 *  trigger on ManagedSenderIdentity; ManagedPrefixReservation). */
export const PREFIX_RESERVATION_DAYS = 15;
type PrefixRefusal = PrefixProblem | 'TAKEN' | 'HELD';
const PREFIX_MESSAGES: Record<PrefixRefusal, string> = {
  INVALID: PREFIX_RULES,
  RESERVED: 'This prefix is reserved for EmailGenZ or system mail. Choose another.',
  TAKEN: 'This prefix is already used by another sender. Choose another.',
  HELD: `This prefix was recently used by another sender and is held for them for ${PREFIX_RESERVATION_DAYS} days. Choose another.`,
};
const prefixError = (reason: PrefixRefusal) => new HttpException({ code: 'PREFIX_' + reason, message: PREFIX_MESSAGES[reason] }, reason === 'TAKEN' || reason === 'HELD' ? 409 : 400);
/** The unexpired hold on a prefix, if any. */
const activeHold = (db: any, prefix: string) => db.managedPrefixReservation.findFirst({ where: { localPart: prefix, expiresAt: { gt: new Date() } }, select: { workspaceId: true, expiresAt: true } });
/** A starting suggestion from the workspace name; the customer can change it. */
export function suggestedPrefix(name: string) {
  const slug = String(name || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '');
  return checkPrefix(slug).problem ? '' : slug;
}

/** Whether a prefix can be used by this workspace: it is valid, not reserved, not used by another workspace and
 *  not within another workspace's 15-day hold. A prefix this workspace gave up can be taken back while held. */
export async function prefixAvailability(db: any, w: string, raw: unknown) {
  const { prefix, problem } = checkPrefix(raw);
  if (problem) return { prefix, available: false, reason: problem, message: PREFIX_MESSAGES[problem] };
  const [holder, hold] = await Promise.all([db.managedSenderIdentity.findUnique({ where: { localPart: prefix }, select: { workspaceId: true } }), activeHold(db, prefix)]);
  if (holder && holder.workspaceId !== w) return { prefix, available: false, reason: 'TAKEN', message: PREFIX_MESSAGES.TAKEN };
  if (holder) return { prefix, available: true, reason: 'CURRENT', message: 'This is your current prefix.' };
  if (hold && hold.workspaceId !== w) return { prefix, available: false, reason: 'HELD', message: PREFIX_MESSAGES.HELD };
  if (hold) return { prefix, available: true, reason: 'YOURS', message: 'Your previous prefix, held for you until ' + hold.expiresAt.toISOString().slice(0, 10) + '. You can use it again.', heldUntil: hold.expiresAt };
  return { prefix, available: true, reason: null, message: 'Available.' };
}

/** Names that only claim a role or a mail system and say nothing about who is sending (letters and digits only). */
const ROLE_ONLY_NAMES = new Set(['accountsecurity', 'accountverification', 'admin', 'administrator', 'billing', 'billingdepartment', 'customerservice', 'customersupport', 'donotreply', 'emaildelivery', 'fraudprevention', 'helpdesk', 'itsupport', 'mailerdaemon', 'mailsystem', 'noreply', 'postmaster', 'security', 'securityteam', 'support', 'supportteam', 'systemadministrator', 'verification']);
const DOMAIN_LIKE = /[\p{L}\p{N}-]\.(?:com|net|org|info|biz|io|co|app|dev|me|ai|us|uk|ca|au|de|fr|in|pk|shop|store|online|site|xyz|email|link|live)(?![\p{L}\p{N}])/iu;
/** A business or brand display name: any legitimate name, 2 to 60 characters after trimming, that is not an
 *  address, a web address, a bare system role or EmailGenZ's name. Returns the name to store. */
export function checkDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') fail('Enter your business or brand name');
  // Line breaks, tabs, invisible and unassigned characters are refused outright (never silently rewritten).
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/u.test(raw as string)) fail('The name contains characters that cannot be shown in an inbox');
  const name = (raw as string).normalize('NFKC').replace(/ +/g, ' ').trim();
  if (name.length < 2 || name.length > 60) fail('Use a business or brand name of 2 to 60 characters');
  if (/[^\S ]/.test(name)) fail('The name contains characters that cannot be shown in an inbox');
  if (!/[\p{L}\p{N}]/u.test(name)) fail('The name must contain letters or numbers');
  if (/[<>"@\\]/.test(name)) fail('The name cannot contain an email address, quotes, angle brackets or backslashes');
  if (DOMAIN_LIKE.test(name) || /:\/\/|www\./i.test(name)) fail('Use your business name, not a web or email address');
  const letters = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (letters.includes('emailgenz')) fail('The name cannot use the EmailGenZ name');
  if (ROLE_ONLY_NAMES.has(letters)) fail('Use your business or brand name, not only a role such as "Support" or "Security"');
  return name;
}

/** Verified account emails of the workspace's active Owner and Admins: the only allowed reply-to addresses. */
export async function replyToOptions(db: any, w: string): Promise<string[]> {
  const rows = await db.membership.findMany({ where: { workspaceId: w, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] }, user: { emailVerifiedAt: { not: null } } }, select: { user: { select: { email: true } } }, take: 50 });
  return [...new Set<string>(rows.map((r: any) => String(r.user.email || '').toLowerCase()).filter(Boolean))].sort();
}

async function managedEntitled(db: any, w: string) {
  if (!billingEnforced()) return true;
  return (await resolveBillingEntitlements(db, w)).methods.MANAGED.active;
}

/** What the setup screen shows. Reads only. */
export async function managedSendingStatus(db: any, w: string) {
  const domain = managedSharedDomain();
  const [workspace, identity, platform, entitled, options, holds] = await Promise.all([
    db.workspace.findUnique({ where: { id: w }, select: { kind: true, name: true } }),
    db.managedSenderIdentity.findUnique({ where: { workspaceId: w }, include: { sender: { select: { id: true, email: true, displayName: true, replyTo: true, postalAddress: true, version: true, disabledAt: true } }, relay: { select: { id: true, status: true, enabled: true, lastSuccessAt: true } } } }),
    domain ? db.platformSendingDomain.findUnique({ where: { domain } }) : null,
    managedEntitled(db, w),
    replyToOptions(db, w),
    db.managedPrefixReservation.findMany({ where: { workspaceId: w, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'asc' }, select: { localPart: true, expiresAt: true }, take: 20 }),
  ]);
  const blockers: string[] = [];
  if (!managedSendingConfigured()) blockers.push('MANAGED_SENDING_NOT_AVAILABLE');
  if (workspace?.kind === 'COMPANY') blockers.push('COMPANY_WORKSPACE');
  if (!entitled) blockers.push('MANAGED_SENDING_SUBSCRIPTION_REQUIRED');
  blockers.push(...platformDomainProblems(platform).filter(c => c !== 'MANAGED_SENDING_DISABLED' || !blockers.includes('MANAGED_SENDING_NOT_AVAILABLE')));
  if (!options.length) blockers.push('VERIFIED_REPLY_TO_REQUIRED');
  return {
    available: managedSendingConfigured(), entitled, domain,
    domainReady: !platformDomainProblems(platform).length,
    reservations: holds.filter((h: any) => h.localPart !== identity?.localPart).map((h: any) => ({ prefix: h.localPart, email: domain ? h.localPart + '@' + domain : null, expiresAt: h.expiresAt })),
    reservationDays: PREFIX_RESERVATION_DAYS,
    identity: identity ? { email: identity.sender.email, prefix: identity.localPart, displayName: identity.sender.displayName, replyTo: identity.replyTo, postalAddress: identity.sender.postalAddress, senderId: identity.sender.id, version: identity.sender.version, connectionStatus: identity.relay.status, enabled: !identity.disabledAt && !identity.sender.disabledAt && identity.relay.enabled, createdAt: identity.createdAt } : null,
    replyToOptions: options,
    suggestedName: workspace?.name || '',
    suggestedPrefix: suggestedPrefix(workspace?.name || ''),
    prefixRules: PREFIX_RULES,
    blockers: [...new Set(blockers)],
  };
}

const BLOCKER_MESSAGES: Record<string, string> = {
  MANAGED_SENDING_NOT_AVAILABLE: 'Managed Sending is not available yet.',
  COMPANY_WORKSPACE: 'Managed Sending is for individual workspaces. Company workspaces send from their own domains.',
  MANAGED_SENDING_SUBSCRIPTION_REQUIRED: 'Subscribe to Managed Sending in Plans & billing first.',
  MANAGED_SENDING_DISABLED: 'Managed Sending is turned off.',
  MANAGED_DOMAIN_NOT_VERIFIED: 'EmailGenZ\'s sending domain is not ready yet. Try again later.',
  MANAGED_DOMAIN_RECHECK_REQUIRED: 'EmailGenZ is rechecking its sending domain. Try again shortly.',
  MANAGED_DOMAIN_SUSPENDED: 'Managed Sending is paused by EmailGenZ to protect deliverability.',
  VERIFIED_REPLY_TO_REQUIRED: 'Verify your account email address first: replies go to it.',
};

/** A unique-index conflict on the prefix (two workspaces claiming it at the same moment). */
const prefixConflict = (e: unknown) => (e as any)?.code === 'P2002' && JSON.stringify((e as any)?.meta?.target ?? '').includes('localPart');
/** The database trigger refused a prefix held for another workspace (it raced past the check below). */
const prefixHeld = (e: unknown) => /MANAGED_PREFIX_RESERVED/.test(String((e as any)?.message ?? '') + JSON.stringify((e as any)?.meta ?? ''));
const prefixWriteError = (e: unknown) => prefixHeld(e) ? prefixError('HELD') : prefixConflict(e) ? prefixError('TAKEN') : e;

/** Creates or updates the workspace's Managed Sending sender identity. Callers have checked Owner access.
 *  The From address is built from the saved prefix and MANAGED_SENDING_DOMAIN; the request cannot name a domain. */
export async function setupManagedSender(db: any, w: string, actor: string, raw: unknown, afterCreate: (relayId: string) => Promise<void>) {
  const b = object(raw, ['displayName', 'emailPrefix', 'replyTo', 'postalAddress', 'authorized', 'version']);
  const displayName = checkDisplayName(b.displayName);
  const postalAddress = clean(b.postalAddress, 'postal address', 300, true);
  const replyTo = mailbox(b.replyTo);
  const status = await managedSendingStatus(db, w);
  const blocking = status.blockers.filter(c => c !== 'VERIFIED_REPLY_TO_REQUIRED');
  if (blocking.length) throw new HttpException({ code: blocking[0], message: BLOCKER_MESSAGES[blocking[0]] || 'Managed Sending is not available.' }, 409);
  if (!status.replyToOptions.includes(replyTo)) throw new HttpException({ code: 'REPLY_TO_NOT_VERIFIED', message: 'Replies must go to the verified account email of this workspace\'s Owner or an Admin.' }, 400);
  const domain = status.domain!;
  const platform = await db.platformSendingDomain.findUnique({ where: { domain } });

  const existing = await db.managedSenderIdentity.findUnique({ where: { workspaceId: w }, include: { sender: true } });
  // The prefix: required when creating, optional when updating (kept as saved). A changed prefix must be valid,
  // not reserved and free; the unique index decides between two workspaces asking at the same moment.
  const requested = b.emailPrefix === undefined && existing ? { prefix: existing.localPart, problem: null } : checkPrefix(b.emailPrefix);
  if (requested.problem && requested.prefix !== existing?.localPart) throw prefixError(requested.problem);
  const prefix = requested.prefix, email = prefix + '@' + domain;
  // Friendly checks; the unique index and the reservation trigger are what actually decide.
  const refusal = async (tx: any): Promise<'TAKEN' | 'HELD' | null> => {
    const holder = await tx.managedSenderIdentity.findUnique({ where: { localPart: prefix }, select: { workspaceId: true } });
    if (holder && holder.workspaceId !== w) return 'TAKEN';
    const hold = holder ? null : await activeHold(tx, prefix);
    return hold && hold.workspaceId !== w ? 'HELD' : null;
  };

  if (existing) {
    if (b.version !== existing.sender.version) fail('Sender changed. Reload before saving.', 409);
    const previousEmail = existing.sender.email, prefixChanged = prefix !== existing.localPart;
    try {
      await db.$transaction(async (tx: any) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'managed-sender:' + w}))`;
        const refused = prefixChanged ? await refusal(tx) : null;
        if (refused) throw prefixError(refused);
        // A new address keeps the sender's classification, owner confirmation and grants bound to it, so sender
        // authorization keeps working; the version bump makes queued jobs and approvals of the old identity stop.
        const changed = await tx.senderAddress.updateMany({ where: { id: existing.senderAddressId, workspaceId: w, version: existing.sender.version }, data: { displayName, postalAddress, replyTo, version: { increment: 1 }, ...(prefixChanged ? { email, classifiedEmail: email, ...(existing.sender.ownerConfirmedEmail ? { ownerConfirmedEmail: email } : {}) } : {}) } });
        if (!changed.count) fail('Sender changed. Reload before saving.', 409);
        if (prefixChanged) await tx.senderGrant.updateMany({ where: { workspaceId: w, senderAddressId: existing.senderAddressId, revokedAt: null, senderEmail: previousEmail }, data: { senderEmail: email } });
        await tx.managedSenderIdentity.update({ where: { workspaceId: w }, data: { replyTo, ...(prefixChanged ? { localPart: prefix } : {}) } });
        await tx.auditEvent.create({ data: { workspaceId: w, actorUserId: actor, action: 'sending.managed-sender-updated', metadata: { senderId: existing.senderAddressId, displayName, ...(prefixChanged ? { previousEmail, email, previousPrefixHeldDays: PREFIX_RESERVATION_DAYS } : {}) } } });
      });
    } catch (e) { throw prefixWriteError(e); }
    return managedSendingStatus(db, w);
  }

  if (b.authorized !== true) fail('Confirm that you will only send to people who agreed to receive your email.');
  const relayId = randomUUID(), senderId = randomUUID(), now = new Date();
  try {
    await db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'managed-sender:' + w}))`;
      if (await tx.managedSenderIdentity.findUnique({ where: { workspaceId: w } })) fail('Managed Sending is already set up for this workspace. Reload.', 409);
      const refused = await refusal(tx);
      if (refused) throw prefixError(refused);
      await tx.smtpRelayConnection.create({ data: { id: relayId, workspaceId: w, label: 'Managed Sending', host: 'api.resend.com', port: 443, tlsMode: 'HTTPS', mode: 'RESEND', credentials: encryptCredentials(w, relayId, { platformDomain: domain }), allowedDomains: [domain], providerReference: platform.providerDomainId, webhookProvider: 'resend' } });
      await tx.senderAddress.create({ data: { id: senderId, workspaceId: w, email, displayName, replyTo, postalAddress, relayId, verificationStatus: 'MAILBOX_CONFIRMED', verifiedAt: now, confirmedRelayVersion: 1, mailboxType: 'PERSONAL', assignedUserId: actor, classifiedEmail: email, classifiedByUserId: actor, classifiedAt: now, classificationNote: 'Managed Sending address on the EmailGenZ sending domain', ownerConfirmedByUserId: actor, ownerConfirmedEmail: email, ownerConfirmedAt: now } });
      await tx.senderGrant.create({ data: { workspaceId: w, senderAddressId: senderId, userId: actor, kind: 'PERSONAL', senderEmail: email, grantedByUserId: actor } });
      await tx.managedSenderIdentity.create({ data: { workspaceId: w, platformDomain: domain, localPart: prefix, senderAddressId: senderId, relayId, replyTo } });
      await tx.workspaceSendingSetting.upsert({ where: { workspaceId: w }, create: { workspaceId: w, smtpEnabled: true }, update: { smtpEnabled: true } });
      await tx.auditEvent.create({ data: { workspaceId: w, actorUserId: actor, action: 'sending.managed-sender-created', metadata: { senderId, relayId, email, displayName, consentConfirmed: true } } });
    });
  } catch (e) { throw prefixWriteError(e); }
  await afterCreate(relayId);
  return managedSendingStatus(db, w);
}

/** The Managed Sending identity behind a connection, if it is one. */
export async function managedIdentityForRelay(tx: any, workspaceId: string, relayId: string) {
  return tx.managedSenderIdentity.findFirst({ where: { workspaceId, relayId } });
}

/** Dispatch checks for a Managed Sending job, in place of the customer-domain checks. */
export async function managedSendingProblems(tx: any, job: any, identity: any): Promise<string[]> {
  const errors: string[] = [];
  const platform = await tx.platformSendingDomain.findUnique({ where: { domain: identity.platformDomain } });
  errors.push(...platformDomainProblems(platform));
  const email = String(job.sender?.email || '').toLowerCase();
  // The From name on the shared domain is the one set up (and checked) for this sender, never free text from a campaign.
  if (job.snapshot?.sender?.name !== undefined && job.snapshot.sender.name !== job.sender?.displayName) errors.push('MANAGED_SENDER_NAME_CHANGED');
  if (identity.disabledAt || job.sender?.id !== identity.senderAddressId || email !== identity.localPart + '@' + identity.platformDomain || !job.relay?.allowedDomains?.includes(identity.platformDomain) || job.relay?.allowedDomains?.length !== 1 || relayPlatformDomain(job.relay) !== identity.platformDomain || platform && job.relay?.providerReference !== platform.providerDomainId) errors.push('MANAGED_IDENTITY_INVALID');
  // Replies must still reach a verified Owner/Admin account email (a changed or unverified address stops sending).
  const options = await replyToOptions(tx, job.workspaceId);
  const replyTo = String(job.snapshot?.sender?.replyTo || identity.replyTo || '').toLowerCase();
  if (!options.includes(identity.replyTo) || !options.includes(replyTo)) errors.push('MANAGED_REPLY_TO_CHANGED');
  if ((await tx.workspace.findUnique({ where: { id: job.workspaceId }, select: { kind: true } }))?.kind === 'COMPANY') errors.push('MANAGED_SENDING_INDIVIDUAL_ONLY');
  return errors;
}

/** Shared webhook secrets for events on a Managed Sending connection (current first, retired within grace). */
export async function platformWebhookSecrets(db: any) { return (await sharedWebhook(db)).secrets; }
