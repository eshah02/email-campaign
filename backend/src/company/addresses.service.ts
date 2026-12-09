import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { SenderGrants, effectiveMailboxType, personalOwnerConfirmed, sharedMailboxConfirmed } from '../sending/sender-authorization';
import { companyRole, requireAdmin, requireCompanyFeature, roleCan, type CompanyContext } from './company-access';
import { CompanyService } from './company.service';
import { companyCopy } from './copy';
import { staffSenderConfirmation } from './entitlement';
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
    return rows.map((m: any) => ({ userId: m.userId, name: m.user.displayName || m.user.email, email: m.user.email, role: companyRole(m.role), canSend: roleCan(companyRole(m.role), 'campaigns.send') }));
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
      // Phase C: Editors and Analysts never send, so they never get a sender address.
      if (!roleCan(companyRole(member.role), 'campaigns.send')) bad(companyCopy.addressRoleCannotSend, 409, 'ROLE_CANNOT_SEND');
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
    const member = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId } } });
    if (member && !roleCan(companyRole(member.role), 'campaigns.send')) bad(companyCopy.addressRoleCannotSend, 409, 'ROLE_CANNOT_SEND');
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

  /**
   * Staging only (usability sessions): an EmailGenZ staff member records the mailbox confirmation of a
   * company sender address instead of a confirmation email, so no email leaves the server. It is off
   * unless COMPANY_STAFF_SENDER_CONFIRMATION=true AND campaign sending is suspended on this server
   * (CAMPAIGN_SENDING_SUSPENDED=true). It writes the same fields the emailed confirmation writes, bound
   * to the current relay version and classification, and is audited for the company and the platform.
   */
  async staffConfirm(actor: string, id: unknown, input: unknown) {
    const mode = staffSenderConfirmation();
    if (mode === 'PRODUCTION') bad(companyCopy.staffConfirmationProduction, 403, 'STAFF_CONFIRMATION_PRODUCTION_BLOCKED');
    if (mode !== 'ALLOWED') bad(companyCopy.staffConfirmationOff, 403, 'STAFF_CONFIRMATION_OFF');
    if (process.env.CAMPAIGN_SENDING_SUSPENDED !== 'true') bad(companyCopy.staffConfirmationNeedsHold, 409, 'SENDING_SUSPENSION_REQUIRED');
    const senderId = uuid(id, companyCopy.addressNotFound);
    const b = body(input, ['reason']);
    const reason = text(b.reason, companyCopy.staffConfirmationReason, 500, { required: true });
    if (reason.length < 10) bad(companyCopy.staffConfirmationReason);
    return this.db.$transaction(async (tx: any) => {
      const s = await tx.senderAddress.findUnique({ where: { id: senderId }, include: { relay: true, sendingDomain: true, workspace: { select: { kind: true, name: true } } } });
      if (!s) bad(companyCopy.addressNotFound, 404);
      if (s.workspace?.kind !== 'COMPANY') bad(companyCopy.staffConfirmationNotCompany, 409, 'NOT_A_COMPANY');
      if (addressStatus(s) === 'READY') bad(companyCopy.staffConfirmationDone, 409, 'ALREADY_CONFIRMED');
      const type = effectiveMailboxType(s), address = s.email.trim().toLowerCase();
      if (s.disabledAt || !type || !s.relay || !s.sendingDomain || s.relay.mode === 'GMAIL' || s.relay.mode === 'CAPTURE' || s.sendingDomain.status !== 'VERIFIED' || s.sendingDomain.disabledAt) bad(companyCopy.staffConfirmationNotReady, 409, 'ADDRESS_NOT_READY');
      if (type === 'PERSONAL') {
        const owner = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: s.workspaceId, userId: s.assignedUserId } } });
        if (!owner || owner.status !== 'ACTIVE') bad(companyCopy.staffConfirmationOwnerInactive, 409, 'OWNER_INACTIVE');
      }
      const now = new Date();
      // Conditional on the state that was checked, so a concurrent change cannot be confirmed.
      const updated = await tx.senderAddress.updateMany({
        where: { id: s.id, version: s.version, disabledAt: null, relayId: s.relayId, mailboxType: type, classifiedEmail: address, assignedUserId: type === 'PERSONAL' ? s.assignedUserId : null },
        data: { verifiedAt: now, verificationStatus: 'MAILBOX_CONFIRMED', confirmedRelayVersion: s.relay.version, confirmationHash: null, confirmationExpiresAt: null, confirmationUserId: null, version: { increment: 1 }, ownerConfirmedByUserId: type === 'PERSONAL' ? s.assignedUserId : null, ownerConfirmedEmail: address, ownerConfirmedAt: now },
      });
      if (!updated.count) bad(companyCopy.staffConfirmationNotReady, 409, 'ADDRESS_CHANGED');
      const meta = { senderId: s.id, email: address, kind: type, ownerUserId: type === 'PERSONAL' ? s.assignedUserId : null, relayVersion: s.relay.version, reason, method: 'platform_staff' };
      await tx.auditEvent.create({ data: { workspaceId: s.workspaceId, actorUserId: actor, action: 'company.address.staff_confirmed', metadata: { ...meta, platformAdministrator: true } } });
      await tx.platformAuditEvent.create({ data: { actorUserId: actor, action: 'company.address.staff_confirmed', metadata: { ...meta, workspaceId: s.workspaceId, companyName: s.workspace.name } } });
      return { confirmed: true, senderId: s.id, email: address, kind: type, confirmedAt: now };
    });
  }

  private async one(c: CompanyContext, id: string) {
    const all: any = await this.list(c);
    return all.addresses.find((a: any) => a.id === id);
  }
}
