import { HttpException, Injectable } from '@nestjs/common';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { requireAdmin, requireCompanyFeature, type CompanyContext } from './company-access';
import { CompanyService } from './company.service';
import { companyCopy } from './copy';
import { BLOCKER_TEXT, PURPOSE_TEXT, STATUS_TEXT, explainBlocker, explainCheck, itInstructions, simpleStatus, usableStatus, type SimpleStatus } from './domain-catalogue';
import { PREVIEW_LIMITS } from './entitlement';
import { bad, body, uuid } from './validate';

type StepState = 'done' | 'waiting' | 'fix' | 'couldnt_check' | 'locked';
const groupState = (g?: string): StepState => g === 'ok' ? 'done' : g === 'needs_fixing' ? 'fix' : g === 'couldnt_check' ? 'couldnt_check' : 'waiting';

/** Company-wide items that are not about one domain (permission, approval, pauses). */
function companyItems(settings: any) {
  const codes: string[] = [];
  if (!settings.configured) codes.push('METHOD_NOT_ENABLED');
  if (!settings.smtpEnabled) codes.push('WORKSPACE_NOT_AUTHORIZED');
  if (!settings.platformApproved) codes.push('PLATFORM_APPROVAL_REQUIRED');
  if (settings.platformSuspended) codes.push('SENDING_PAUSED_PLATFORM');
  if (settings.suspended) codes.push('SENDING_PAUSED_WORKSPACE');
  return codes.map(code => ({ code, ...BLOCKER_TEXT[code] }));
}

// Domain Connection: admin-only, plan-gated wrappers over the existing managed-domain engine
// (DomainOnboardingService). OD-13: company domains use only EmailGenZ's managed sending account.
@Injectable()
export class CompanyDomainsService {
  constructor(private readonly db: Database, private readonly setup: SendingSetupService, private readonly company: CompanyService) {}

  /** Runs an engine call and turns configuration outages into plain language. Other engine messages pass through. */
  private async engine<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 503) bad(companyCopy.domainServiceUnavailable, 503, 'DOMAIN_SERVICE_UNAVAILABLE');
      throw e;
    }
  }

  private async owned(c: CompanyContext, id: unknown) {
    const domainId = uuid(id, companyCopy.domainNotFound);
    const d = await this.db.sendingDomain.findFirst({ where: { id: domainId, workspaceId: c.workspaceId } });
    if (!d) bad(companyCopy.domainNotFound, 404);
    return d;
  }

  private limit(c: CompanyContext) { return c.entitlement.maxDomains ?? PREVIEW_LIMITS.maxDomains; }

  async list(c: CompanyContext) {
    requireAdmin(c);
    const [domains, settings, inUse] = await Promise.all([
      this.setup.domains(c.workspaceId),
      this.setup.settings(c.workspaceId),
      this.db.senderAddress.groupBy({ by: ['sendingDomainId'], where: { workspaceId: c.workspaceId, disabledAt: null }, _count: { _all: true } }),
    ]);
    const items = domains.map((d: any) => {
      const status = simpleStatus({ disabled: !!d.disabledAt, stage: d.setup?.stage || 'NEEDS_ACTION', domainAuthenticated: !!d.setup?.domainAuthenticated, lastCheckedAt: d.lastCheckedAt });
      return { id: d.id, domain: d.domain, status, statusText: STATUS_TEXT[status], usable: usableStatus(status), lastCheckedAt: d.lastCheckedAt, createdAt: d.createdAt, addresses: inUse.find((x: any) => x.sendingDomainId === d.id)?._count._all || 0 };
    });
    const used = items.filter((d: any) => d.status !== 'DISCONNECTED').length;
    return { domains: items, limits: { maxDomains: this.limit(c), used }, companyItems: companyItems(settings), canAdd: c.entitlement.active && c.entitlement.features.includes('company.domains') && used < this.limit(c) };
  }

  async add(c: CompanyContext, input: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.domains');
    const b = body(input, ['domain']);
    // One add at a time per company, so two simultaneous adds cannot pass the limit check together.
    await this.setup.limit('company-domain-add:' + c.workspaceId, 1, 5000);
    const used = await this.db.sendingDomain.count({ where: { workspaceId: c.workspaceId, disabledAt: null } });
    if (used >= this.limit(c)) bad(companyCopy.domainLimitReached, 409, 'DOMAIN_LIMIT_REACHED');
    const status: any = await this.engine(() => this.setup.onboarding.start(c.workspaceId, c.userId, { domain: b.domain }));
    await this.company.audit(this.db, c.workspaceId, c.userId, 'domain.added', { domainId: status.id, domain: status.domain });
    return this.present(c, status);
  }

  async detail(c: CompanyContext, id: unknown) {
    requireAdmin(c);
    const d = await this.owned(c, id);
    if (d.disabledAt) return this.presentDisconnected(c, d);
    return this.present(c, await this.engine(() => this.setup.onboarding.status(c.workspaceId, d.id)));
  }

  async check(c: CompanyContext, id: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.domains');
    const d = await this.owned(c, id);
    if (d.disabledAt) bad(companyCopy.domainAlreadyDisconnected, 409, 'DOMAIN_DISCONNECTED');
    const status: any = await this.engine(() => this.setup.onboarding.check(c.workspaceId, d.id, c.userId));
    await this.company.audit(this.db, c.workspaceId, c.userId, 'domain.checked', { domainId: d.id, domain: d.domain, stage: status.stage });
    return this.present(c, status);
  }

  async disconnect(c: CompanyContext, id: unknown) {
    requireAdmin(c);
    const d = await this.owned(c, id);
    if (d.disabledAt) bad(companyCopy.domainAlreadyDisconnected, 409, 'DOMAIN_DISCONNECTED');
    // OD-10: blocked while any active company address uses the domain.
    const addresses = await this.db.senderAddress.count({ where: { workspaceId: c.workspaceId, sendingDomainId: d.id, disabledAt: null } });
    if (addresses) bad(companyCopy.domainInUse, 409, 'DOMAIN_IN_USE');
    await this.setup.domainAction(c.workspaceId, d.id, c.userId, { enabled: false });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'domain.disconnected', { domainId: d.id, domain: d.domain });
    return this.detail(c, d.id);
  }

  async reconnect(c: CompanyContext, id: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.domains');
    const d = await this.owned(c, id);
    if (!d.disabledAt) bad(companyCopy.domainAlreadyConnected, 409, 'DOMAIN_CONNECTED');
    // Security review L1: the same one-at-a-time guard as adding, so two reconnects (or an add and a reconnect)
    // sent together cannot both pass the domain limit check.
    await this.setup.limit('company-domain-add:' + c.workspaceId, 1, 5000);
    const used = await this.db.sendingDomain.count({ where: { workspaceId: c.workspaceId, disabledAt: null } });
    if (used >= this.limit(c)) bad(companyCopy.domainLimitReached, 409, 'DOMAIN_LIMIT_REACHED');
    await this.setup.domainAction(c.workspaceId, d.id, c.userId, { enabled: true });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'domain.reconnected', { domainId: d.id, domain: d.domain });
    return this.detail(c, d.id);
  }

  /** The admin's explicit confirmation that the company sends through EmailGenZ (the engine's sending authorization). */
  async allowSending(c: CompanyContext, input: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.domains');
    const b = body(input, ['confirm']);
    if (b.confirm !== true) bad(companyCopy.confirmSendingRequired);
    const settings = await this.setup.settings(c.workspaceId);
    if (!settings.smtpEnabled) {
      await this.setup.updateSettings(c.workspaceId, c.userId, { smtpEnabled: true, authorized: true });
      await this.company.audit(this.db, c.workspaceId, c.userId, 'sending.allowed', {});
    }
    return { companyItems: companyItems(await this.setup.settings(c.workspaceId)) };
  }

  private async presentDisconnected(c: CompanyContext, d: any) {
    const status: SimpleStatus = 'DISCONNECTED';
    const addresses = await this.db.senderAddress.count({ where: { workspaceId: c.workspaceId, sendingDomainId: d.id, disabledAt: null } });
    return { id: d.id, domain: d.domain, status, statusText: STATUS_TEXT[status], usable: false, lastCheckedAt: d.lastCheckedAt, addresses, steps: [], records: [], problems: [], companyItems: companyItems(await this.setup.settings(c.workspaceId)), provider: null, spf: [], itInstructions: '', technical: { status: d.status } };
  }

  private async present(c: CompanyContext, s: any) {
    const status = simpleStatus({ disabled: false, stage: s.stage, domainAuthenticated: !!s.domainAuthenticated, lastCheckedAt: s.lastCheckedAt });
    const checks: Record<string, { group: string; code: string }> = s.checks || {};
    const records = (s.records || []).map((r: any) => {
      const check = checks[r.key];
      const purposeText = r.key === 'ownership' ? PURPOSE_TEXT.ownership : r.key === 'dmarc' ? PURPOSE_TEXT.dmarc : PURPOSE_TEXT[r.purpose] || PURPOSE_TEXT['Email authentication'];
      return { key: r.key, type: r.type, host: r.host, relativeHost: r.relativeHost, value: r.value, priority: r.priority ?? null, purposeText, state: groupState(check?.group), explanation: check ? explainCheck(check.code) : null };
    });
    const providerChecks = Object.entries(checks).filter(([k]) => k.startsWith('provider-')).map(([, v]) => v);
    const emailState: StepState = !providerChecks.length ? (checks.ownership?.group === 'ok' ? 'waiting' : 'locked')
      : providerChecks.some(x => x.group === 'needs_fixing') ? 'fix' : providerChecks.some(x => x.group === 'couldnt_check') ? 'couldnt_check' : providerChecks.every(x => x.group === 'ok') ? 'done' : 'waiting';
    const steps = [
      { key: 'ownership', state: groupState(checks.ownership?.group), title: 'Prove you own the domain', explanation: checks.ownership ? explainCheck(checks.ownership.code) : null },
      { key: 'email', state: emailState, title: 'Add the email records', explanation: emailState === 'locked' ? { title: 'Available after step 1', detail: 'The email records appear after your ownership is confirmed.' } : null },
      { key: 'policy', state: groupState(checks.dmarc?.group), title: 'Check your email policy', explanation: checks.dmarc ? explainCheck(checks.dmarc.code) : null },
      { key: 'connected', state: (usableStatus(status) ? 'done' : 'waiting') as StepState, title: 'Connected', explanation: { title: STATUS_TEXT[status].title, detail: STATUS_TEXT[status].detail } },
    ];
    const blockers: { code: string; group: string }[] = s.blockers || [];
    const problems = blockers.filter(b => b.group === 'domain').map(b => ({ code: b.code, ...explainBlocker(b.code) }));
    const provider = s.provider ? { name: s.provider.name, url: s.provider.url } : { name: 'Your DNS provider', url: null };
    const addresses = await this.db.senderAddress.count({ where: { workspaceId: c.workspaceId, sendingDomainId: s.id, disabledAt: null } });
    return {
      id: s.id, domain: s.domain, status, statusText: STATUS_TEXT[status], usable: usableStatus(status), lastCheckedAt: s.lastCheckedAt, addresses,
      steps, records, problems, companyItems: companyItems(await this.setup.settings(c.workspaceId)),
      provider, spf: s.spf || [],
      itInstructions: itInstructions(s.domain, records, provider),
      technical: { stage: s.stage, state: s.state, phase: s.phase, lastError: s.lastError, checks, blockers: blockers.map(b => b.code) },
    };
  }
}
