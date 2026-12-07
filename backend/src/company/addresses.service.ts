import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { SenderGrants, effectiveMailboxType, personalOwnerConfirmed, sharedMailboxConfirmed } from '../sending/sender-authorization';
import { requireAdmin, requireCompanyFeature, type CompanyContext } from './company-access';
import { CompanyService } from './company.service';
import { companyCopy } from './copy';
import { simpleStatus, usableStatus } from './domain-catalogue';
import { bad, body, optionalEmail, text, uuid } from './validate';

export type AddressStatus = 'READY' | 'WAITING_FOR_CONFIRMATION' | 'NEEDS_CONFIRMATION' | 'OFF';
export const ADDRESS_STATUS_TEXT: Record<AddressStatus, { title: string; detail: string }> = {
  READY: { title: 'Ready', detail: 'This address is confirmed and can be used by the people who have it.' },
  WAITING_FOR_CONFIRMATION: { title: 'Waiting for confirmation', detail: 'We sent a confirmation email to this address. Someone with access to the mailbox must open it and confirm.' },
  NEEDS_CONFIRMATION: { title: 'Needs confirmation', detail: 'Send a confirmation email so we know your company controls this mailbox.' },
  OFF: { title: 'Turned off', detail: 'Nobody can send from this address.' },
};

const SENDER_SELECT = { id: true, email: true, displayName: true, replyTo: true, version: true, disabledAt: true, verificationStatus: true, verifiedAt: true, confirmationHash: true, confirmationExpiresAt: true, mailboxType: true, assignedUserId: true, classifiedEmail: true, ownerConfirmedByUserId: true, ownerConfirmedEmail: true, sendingDomainId: true, createdAt: true, relay: { select: { mode: true } }, sendingDomain: { select: { domain: true } } } as const;

/** Address status in plain terms. "Ready" uses the same confirmation rules the sending engine enforces. */
export function addressStatus(s: any, now = new Date()): AddressStatus {
  if (s.disabledAt) return 'OFF';
  const type = effectiveMailboxType(s);
  const mailboxConfirmed = s.verificationStatus === 'MAILBOX_CONFIRMED' && !!s.verifiedAt;
  const ready = mailboxConfirmed && (type === 'SHARED' ? sharedMailboxConfirmed(s) : type === 'PERSONAL' ? personalOwnerConfirmed(s, s.assignedUserId) : false);
  if (ready) return 'READY';
  if (s.confirmationHash && s.confirmationExpiresAt && new Date(s.confirmationExpiresAt) > now) return 'WAITING_FOR_CONFIRMATION';
  return 'NEEDS_CONFIRMATION';
}

// Sender addresses (A3): a catalogue over the existing identity, classification, confirmation and
// sender-grant services. Company addresses are always on EmailGenZ's managed sending connection for
// a connected company domain; Gmail never appears (OD-9, OD-13).
@Injectable()
export class CompanyAddressesService {
  private readonly grants: SenderGrants;
  constructor(private readonly db: Database, private readonly setup: SendingSetupService, private readonly company: CompanyService) { this.grants = new SenderGrants(db); }

  private async sender(c: CompanyContext, id: unknown) {
    const senderId = uuid(id, companyCopy.addressNotFound);
    const s = await this.db.senderAddress.findFirst({ where: { id: senderId, workspaceId: c.workspaceId }, select: SENDER_SELECT });
    if (!s || s.relay?.mode === 'GMAIL') bad(companyCopy.addressNotFound, 404);
    return s;
  }

  private async people(c: CompanyContext) {
    const rows = await this.db.membership.findMany({ where: { workspaceId: c.workspaceId, status: 'ACTIVE' }, select: { userId: true, role: true, user: { select: { email: true, displayName: true } } }, orderBy: { joinedAt: 'asc' } });
    return rows.map((m: any) => ({ userId: m.userId, name: m.user.displayName || m.user.email, email: m.user.email, role: m.role === 'OWNER' ? 'OWNER' : m.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE' }));
  }

  async list(c: CompanyContext) {
    const where: any = { workspaceId: c.workspaceId, OR: [{ relayId: null }, { relay: { mode: { not: 'GMAIL' } } }] };
    if (!c.isAdmin) where.AND = [{ OR: [{ grants: { some: { userId: c.userId, revokedAt: null } } }, { mailboxType: 'PERSONAL', assignedUserId: c.userId }] }];
    const [senders, people] = await Promise.all([
      this.db.senderAddress.findMany({ where, select: { ...SENDER_SELECT, grants: { where: { revokedAt: null }, select: { id: true, userId: true, kind: true, senderEmail: true } } }, orderBy: { createdAt: 'asc' }, take: 500 }),
      this.people(c),
    ]);
    const nameOf = (userId: string | null) => people.find((p: any) => p.userId === userId) || null;
    const addresses = senders.map((s: any) => {
      const status = addressStatus(s), type = effectiveMailboxType(s);
      const assigned = s.grants.filter((g: any) => g.senderEmail === s.email.toLowerCase()).map((g: any) => ({ grantId: g.id, userId: g.userId, name: nameOf(g.userId)?.name || 'Former member' }));
      const mine = assigned.some((a: any) => a.userId === c.userId);
      const base = { id: s.id, email: s.email, displayName: s.displayName, replyTo: s.replyTo, domain: s.sendingDomain?.domain || s.email.split('@')[1], kind: type || 'UNCLASSIFIED', status, statusText: ADDRESS_STATUS_TEXT[status], owner: type === 'PERSONAL' ? nameOf(s.assignedUserId) : null };
      if (!c.isAdmin) return { ...base, usable: status === 'READY' && mine, waitingForMe: type === 'PERSONAL' && s.assignedUserId === c.userId && status !== 'READY' && status !== 'OFF' };
      return { ...base, version: s.version, assigned, usable: status === 'READY' };
    });
    if (!c.isAdmin) return { addresses: addresses.filter((a: any) => a.usable || a.waitingForMe) };
    const domains = await this.setup.domains(c.workspaceId);
    const connected = domains.filter((d: any) => usableStatus(simpleStatus({ disabled: !!d.disabledAt, stage: d.setup?.stage || 'NEEDS_ACTION', domainAuthenticated: !!d.setup?.domainAuthenticated, lastCheckedAt: d.lastCheckedAt }))).map((d: any) => ({ id: d.id, domain: d.domain }));
    const profile = await this.db.companyProfile.findUnique({ where: { workspaceId: c.workspaceId } });
    return { addresses, people, connectedDomains: connected, hasPostalAddress: !!profile?.postalAddress, canCreate: c.entitlement.active && c.entitlement.features.includes('company.identities') && connected.length > 0 };
  }

  async create(c: CompanyContext, input: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.identities');
    const b = body(input, ['localPart', 'domainId', 'displayName', 'replyTo', 'kind', 'ownerUserId', 'sharedReason']);
    const localPart = text(b.localPart, companyCopy.addressEmailInvalid, 64, { required: true }).toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(localPart) || localPart.includes('..')) bad(companyCopy.addressEmailInvalid);
    const domainId = uuid(b.domainId, companyCopy.addressDomainNotReady, 400);
    const kind = b.kind;
    if (kind !== 'SHARED' && kind !== 'PERSONAL') bad(companyCopy.addressKindInvalid);
    const profile = await this.db.companyProfile.findUnique({ where: { workspaceId: c.workspaceId } });
    const displayName = text(b.displayName, companyCopy.addressNameInvalid, 100, { fallback: profile?.legalName || '' }) || profile?.legalName || '';
    if (!displayName) bad(companyCopy.addressNameInvalid);
    if (!profile?.postalAddress) bad(companyCopy.addressNeedsPostalAddress, 409, 'POSTAL_ADDRESS_REQUIRED');
    const replyTo = b.replyTo === undefined || b.replyTo === '' ? profile.defaultReplyTo || undefined : optionalEmail(b.replyTo, companyCopy.invalidReplyTo);
    let ownerUserId: string | undefined, reason: string | undefined;
    if (kind === 'PERSONAL') {
      ownerUserId = uuid(b.ownerUserId, companyCopy.addressOwnerInvalid, 400);
      const member = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: ownerUserId } } });
      if (!member || member.status !== 'ACTIVE') bad(companyCopy.addressOwnerInvalid);
    } else {
      reason = text(b.sharedReason, companyCopy.addressReasonInvalid, 500, { required: true });
      if (reason.length < 10) bad(companyCopy.addressReasonInvalid);
    }
    // Only a connected company domain on EmailGenZ's managed connection.
    const domain = (await this.setup.domains(c.workspaceId)).find((d: any) => d.id === domainId);
    const ok = domain && usableStatus(simpleStatus({ disabled: !!domain.disabledAt, stage: domain.setup?.stage || 'NEEDS_ACTION', domainAuthenticated: !!domain.setup?.domainAuthenticated, lastCheckedAt: domain.lastCheckedAt }));
    const binding = ok ? await this.db.managedSendingDomain.findUnique({ where: { domain: domain.domain } }) : null;
    if (!ok || !binding?.relayId || binding.workspaceId !== c.workspaceId) bad(companyCopy.addressDomainNotReady, 409, 'DOMAIN_NOT_CONNECTED');
    const email = `${localPart}@${domain.domain}`;
    if (await this.db.senderAddress.findFirst({ where: { workspaceId: c.workspaceId, email }, select: { id: true } })) bad(companyCopy.addressExists, 409, 'ADDRESS_EXISTS');
    const created: any = await this.setup.saveIdentity(c.workspaceId, c.userId, null, { email, sendingDomainId: domain.id, relayId: binding.relayId, displayName, ...(replyTo ? { replyTo } : {}), postalAddress: profile.postalAddress, enabled: true });
    try {
      await this.grants.classify(c.workspaceId, c.userId, created.id, kind === 'PERSONAL' ? { mailboxType: 'PERSONAL', assignedUserId: ownerUserId } : { mailboxType: 'SHARED', confirmShared: true, note: reason });
    } catch (e) {
      // Never leave an unclassified address behind.
      await this.db.senderAddress.delete({ where: { id: created.id } });
      throw e;
    }
    await this.company.audit(this.db, c.workspaceId, c.userId, 'address.created', { senderId: created.id, email: created.email, kind, ownerUserId: ownerUserId || null });
    return this.one(c, created.id);
  }

  async sendConfirmation(c: CompanyContext, id: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.identities');
    const s = await this.sender(c, id);
    if (s.disabledAt) bad(companyCopy.addressAlreadyOff, 409, 'ADDRESS_OFF');
    const result: any = await this.setup.requestConfirmation(c.workspaceId, s.id, c.userId);
    await this.company.audit(this.db, c.workspaceId, c.userId, 'address.confirmation_sent', { senderId: s.id, state: result.state });
    return { ...(await this.one(c, s.id)), confirmationSent: true };
  }

  async assign(c: CompanyContext, id: unknown, input: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.identities');
    const s = await this.sender(c, id);
    const b = body(input, ['userId']);
    const userId = uuid(b.userId, companyCopy.addressPersonInvalid, 400);
    const kind = effectiveMailboxType(s);
    await this.grants.grant(c.workspaceId, c.userId, s.id, kind === 'SHARED' ? { userId, kind, confirmShared: true } : { userId, kind });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'address.assigned', { senderId: s.id, userId });
    return this.one(c, s.id);
  }

  async unassign(c: CompanyContext, id: unknown, input: unknown) {
    requireAdmin(c);
    const s = await this.sender(c, id);
    const b = body(input, ['userId']);
    const userId = uuid(b.userId, companyCopy.addressPersonInvalid, 400);
    const grant = await this.db.senderGrant.findFirst({ where: { workspaceId: c.workspaceId, senderAddressId: s.id, userId, revokedAt: null } });
    if (!grant) bad(companyCopy.addressNotAssigned, 404);
    await this.grants.revoke(c.workspaceId, c.userId, grant.id, { reason: 'Removed by a company admin' });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'address.unassigned', { senderId: s.id, userId });
    return this.one(c, s.id);
  }

  async setEnabled(c: CompanyContext, id: unknown, enabled: boolean) {
    requireAdmin(c);
    if (enabled) requireCompanyFeature(c, 'company.identities');
    const s = await this.sender(c, id);
    if (enabled === !s.disabledAt) bad(enabled ? companyCopy.addressAlreadyOn : companyCopy.addressAlreadyOff, 409, enabled ? 'ADDRESS_ON' : 'ADDRESS_OFF');
    // The engine clears the mailbox confirmation on any change, so a re-enabled address is confirmed again before use.
    await this.setup.saveIdentity(c.workspaceId, c.userId, s.id, { version: s.version, enabled });
    await this.company.audit(this.db, c.workspaceId, c.userId, enabled ? 'address.enabled' : 'address.disabled', { senderId: s.id });
    return this.one(c, s.id);
  }

  private async one(c: CompanyContext, id: string) {
    const all: any = await this.list(c);
    return all.addresses.find((a: any) => a.id === id);
  }
}
