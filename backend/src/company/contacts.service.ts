import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Database } from '../database';
import { importEmail, parseImportFile } from '../import-file';
import { SendingService } from '../sending/sending.service';
import { CAMPAIGN_USE_ROLES, sharedContactOwners } from '../sending/company-rules';
import { can, requireAdmin, requireCapability, requireCompanyFeature, type CompanyContext } from './company-access';
import { CompanyService } from './company.service';
import { companyCopy } from './copy';
import { bad, body, text, uuid } from './validate';
import { LIST_TAG_PREFIX, PERSON_CONTACT_CAP, activeMemberOrGone, manualListTag, suggestMapping, transferContacts } from './contact-lists';
export { LIST_TAG_PREFIX, PERSON_CONTACT_CAP, manualListTag, suggestMapping, transferContacts };

// Company contacts (Phase A completion). Every company contact is private to the member who added it:
// Contact.ownerKey = that member's user id. Employees only ever read or change their own contacts.
// Admins have the same personal contacts, plus a read-only view of everyone's contacts (oversight).
// Recipient lists are always limited to one member's contacts (rule `owner = <user id>`), and the
// sending engine refuses a company list without that rule (COMPANY_LIST_UNSCOPED).
// The do-not-email list (Suppression) is company-wide: one entry stops every member's campaigns. Its addresses
// are shown only within each person's own scope (D-C7, see suppressions()).

const PAGE = 50;
// Phase B: writes for one member queue on a per-member lock. Prisma's defaults (2 s to start, 5 s to run)
// turned a burst of adds into server errors; waiting a little longer gives every request a real answer.
const CONTACT_TX = { maxWait: 15000, timeout: 20000 };
const NAME_MAX = 100;
export const CONTACT_STATUS_TEXT: Record<string, string> = {
  SUBSCRIBED: 'Can receive your emails', PENDING: 'Has not agreed yet', UNSUBSCRIBED: 'Unsubscribed',
  BOUNCED: 'Email address does not work', COMPLAINED: 'Marked your email as spam',
};
export const SUPPRESSION_REASON_TEXT: Record<string, string> = {
  manual: 'Added by your company', unsubscribed: 'Unsubscribed', hard_bounce: 'Email address does not work', complaint: 'Marked an email as spam',
};
export const DO_NOT_EMAIL_TEXT = 'On the company do-not-email list';
const statusFor = (reason: string) => reason === 'complaint' ? 'COMPLAINED' : reason === 'hard_bounce' ? 'BOUNCED' : 'UNSUBSCRIBED';

type Problem = { row: number; email?: string; problem: string };

@Injectable()
export class CompanyContactsService {
  constructor(private readonly db: Database, private readonly sending: SendingService, private readonly company: CompanyService) {}

  private settings(c: CompanyContext) { return this.db.companyMemberSettings.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } } }); }

  /** Owners and Administrators always may add contacts; Campaign Managers need "Can add and import contacts";
   *  Editors and Analysts never have contacts (Phase C). */
  private async requireAddRight(c: CompanyContext) {
    requireCompanyFeature(c, 'company.access');
    requireCapability(c, 'contacts.use');
    if (c.isAdmin) return;
    const s = await this.settings(c);
    if (!s?.canImportRecipients) bad(companyCopy.noContactPermission, 403, 'NO_CONTACT_PERMISSION');
  }

  /** Most contacts this person may keep. */
  private async limit(c: CompanyContext, db: any = this.db) {
    if (c.isAdmin) return PERSON_CONTACT_CAP;
    const policy = await db.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } });
    return Math.min(PERSON_CONTACT_CAP, policy?.personContactLimit ?? PERSON_CONTACT_CAP);
  }

  private async names(ids: string[]) {
    const users = await this.db.user.findMany({ where: { id: { in: ids.filter(Boolean) } }, select: { id: true, email: true, displayName: true } });
    return (id: string) => { const u = users.find((x: any) => x.id === id); return u ? { userId: u.id, name: u.displayName || u.email } : { userId: id, name: 'A former member' }; };
  }

  /** The member's own manual lists: internal tag -> list. */
  private async manualLists(c: CompanyContext, ownerId = c.userId) {
    const rows = await this.db.segment.findMany({ where: { workspaceId: c.workspaceId, ownerUserId: ownerId }, select: { id: true, name: true, filterJson: true } });
    const out = new Map<string, { id: string; name: string }>();
    for (const r of rows) { const tag = manualListTag(r.filterJson); if (tag) out.set(tag, { id: r.id, name: r.name }); }
    return out;
  }

  private async ownList(c: CompanyContext, id: unknown) {
    const listId = uuid(id, companyCopy.listNotFound, 404);
    const row = await this.db.segment.findFirst({ where: { id: listId, workspaceId: c.workspaceId, ownerUserId: c.userId } });
    const tag = row ? manualListTag(row.filterJson) : null;
    if (!row || !tag) bad(companyCopy.manualListOnly, 404, 'LIST_NOT_MANUAL');
    return { row, tag: tag as string };
  }

  private async tagId(tx: any, workspaceId: string, name: string) {
    const tag = await tx.tag.upsert({ where: { workspaceId_normalizedName: { workspaceId, normalizedName: name } }, create: { workspaceId, name, normalizedName: name }, update: {} });
    return tag.id as string;
  }

  /** R-14: a member explicitly shares (or stops sharing) their own private contacts. Only the member can change it. */
  async setSharing(c: CompanyContext, input: unknown) {
    requireCapability(c, 'contacts.use');
    const b = body(input, ['shared']);
    if (typeof b.shared !== 'boolean') bad(companyCopy.invalidRequest);
    const now = new Date(), key = { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } };
    const data = { contactsShared: b.shared, contactsSharedAt: b.shared ? now : null };
    // Security review L3: a missing settings row (normally created when the person joins) is created from the
    // company's sending policy, never from the table's permissive column defaults.
    // D-C6: under the members lock, so a removal decides on the sharing in effect (never a half-changed one),
    // and a person removed meanwhile cannot change anything.
    await this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const member = await tx.membership.findUnique({ where: key, select: { status: true } });
      if (!member || member.status !== 'ACTIVE') bad(companyCopy.companyNotFound, 404);
      const existing = await tx.companyMemberSettings.findUnique({ where: key, select: { userId: true } });
      const policy = existing ? null : await tx.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } });
      const terms = policy ? { canSend: policy.defaultCanSend, requiresApproval: policy.defaultRequiresApproval, canSchedule: policy.defaultCanSchedule, canImportRecipients: policy.defaultCanImport, dailyQuota: policy.defaultDailyQuota, monthlyQuota: policy.defaultMonthlyQuota } : { canSend: false, requiresApproval: true, canSchedule: false, canImportRecipients: false };
      await tx.companyMemberSettings.upsert({ where: key, create: { workspaceId: c.workspaceId, userId: c.userId, ...terms, ...data }, update: data });
      await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.sharing_changed', { shared: b.shared });
    });
    return { shared: b.shared, since: b.shared ? now : null };
  }

  /** F3: the member's campaign-use grants (who may send the member's own campaigns to which of the member's lists),
   *  the people who can be authorized, and the grants the member has received. Sharing contacts (R-14) is separate:
   *  it gives the Owner and Administrators a read-only view and never lets anyone send. */
  async campaignUse(c: CompanyContext) {
    requireCapability(c, 'contacts.use');
    const w = c.workspaceId;
    const [lists, given, received, members] = await Promise.all([
      this.db.segment.findMany({ where: { workspaceId: w, ownerUserId: c.userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.db.companyContactUseGrant.findMany({ where: { workspaceId: w, ownerUserId: c.userId }, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.db.companyContactUseGrant.findMany({ where: { workspaceId: w, granteeUserId: c.userId, revokedAt: null }, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.db.membership.findMany({ where: { workspaceId: w, status: 'ACTIVE', role: { in: CAMPAIGN_USE_ROLES }, NOT: { userId: c.userId } }, select: { userId: true } }),
    ]);
    const segIds = [...new Set([...given, ...received].map((g: any) => g.segmentId))];
    const segs = segIds.length ? await this.db.segment.findMany({ where: { workspaceId: w, id: { in: segIds } }, select: { id: true, name: true, ownerUserId: true } }) : [];
    const seg = (id: string) => segs.find((x: any) => x.id === id);
    const name = await this.names([...given.map((g: any) => g.granteeUserId), ...received.map((g: any) => g.ownerUserId), ...members.map((m: any) => m.userId)]);
    return {
      lists,
      people: members.map((m: any) => name(m.userId)).sort((a: any, b: any) => a.name.localeCompare(b.name)),
      given: given.map((g: any) => ({ id: g.id, list: { id: g.segmentId, name: seg(g.segmentId)?.name ?? 'A list that no longer exists' }, person: name(g.granteeUserId), createdAt: g.createdAt, active: !g.revokedAt, revokedAt: g.revokedAt, revokeReason: g.revokeReason })),
      // Only grants that still work: the list is still the granting member's own.
      received: received.filter((g: any) => seg(g.segmentId)?.ownerUserId === g.ownerUserId).map((g: any) => ({ id: g.id, list: { id: g.segmentId, name: seg(g.segmentId)!.name }, from: name(g.ownerUserId), createdAt: g.createdAt })),
    };
  }

  /** F3: the member explicitly lets one named colleague send the member's own campaigns to one of the member's lists.
   *  Explicit confirmation; one active grant per list and person; audited. The colleague still never sees the list. */
  async grantCampaignUse(c: CompanyContext, input: unknown) {
    requireCapability(c, 'contacts.use');
    const b = body(input, ['listId', 'userId', 'confirm']);
    if (b.confirm !== true) bad(companyCopy.campaignUseConfirmRequired, 400, 'CONFIRMATION_REQUIRED');
    const listId = uuid(b.listId, companyCopy.listNotFound, 404), userId = uuid(b.userId, companyCopy.campaignUsePersonInvalid, 400);
    if (userId === c.userId) bad(companyCopy.campaignUsePersonInvalid, 400, 'CAMPAIGN_USE_PERSON_INVALID');
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const me = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } }, select: { status: true } });
      if (me?.status !== 'ACTIVE') bad(companyCopy.companyNotFound, 404);
      const list = await tx.segment.findFirst({ where: { id: listId, workspaceId: c.workspaceId, ownerUserId: c.userId }, select: { id: true } });
      if (!list) bad(companyCopy.listNotFound, 404, 'LIST_NOT_FOUND');
      const them = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId } }, select: { status: true, role: true } });
      if (them?.status !== 'ACTIVE' || !(CAMPAIGN_USE_ROLES as string[]).includes(them.role)) bad(companyCopy.campaignUsePersonInvalid, 400, 'CAMPAIGN_USE_PERSON_INVALID');
      if (await tx.companyContactUseGrant.findFirst({ where: { workspaceId: c.workspaceId, segmentId: listId, granteeUserId: userId, revokedAt: null }, select: { id: true } })) bad(companyCopy.campaignUseExists, 409, 'CAMPAIGN_USE_EXISTS');
      const g = await tx.companyContactUseGrant.create({ data: { workspaceId: c.workspaceId, ownerUserId: c.userId, segmentId: listId, granteeUserId: userId } });
      await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.campaign_use_granted', { grantId: g.id, listId, userId });
      return { id: g.id, active: true, createdAt: g.createdAt };
    }, CONTACT_TX);
  }

  /** F3: the member withdraws a grant. Effective at once: the engine re-checks grants at every dispatch step, so
   *  scheduled and running sends that relied on it are stopped at their next step. Audited. */
  async revokeCampaignUse(c: CompanyContext, id: string) {
    requireCapability(c, 'contacts.use');
    const grantId = uuid(id, companyCopy.campaignUseNotFound, 404);
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const g = await tx.companyContactUseGrant.findFirst({ where: { id: grantId, workspaceId: c.workspaceId, ownerUserId: c.userId } });
      if (!g) bad(companyCopy.campaignUseNotFound, 404, 'CAMPAIGN_USE_NOT_FOUND');
      const now = new Date();
      const done = await tx.companyContactUseGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: now, revokedBy: c.userId, revokeReason: 'REVOKED' } });
      if (!done.count) bad(companyCopy.campaignUseRevoked, 409, 'CAMPAIGN_USE_REVOKED');
      await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.campaign_use_revoked', { grantId, listId: g.segmentId, userId: g.granteeUserId });
      return { id: grantId, active: false, revokedAt: now };
    }, CONTACT_TX);
  }

  /** Contacts screen. Employees: their own contacts only. Admins: their own by default, or (R-14, read only)
   *  `owner` = a member who explicitly shares their contacts, or "all" = everyone who shares. Private contacts of
   *  members who do not share are never returned, counted per person or searchable by anyone else. */
  async list(c: CompanyContext, q: Record<string, string> = {}) {
    requireCapability(c, 'contacts.use');
    let ownerFilter: string | null = c.userId;
    // R-14 / D-C2: Owners and Administrators see other members' contacts only while those members share them,
    // read only. Nobody, the Owner included, sees a member's private contacts otherwise.
    const shared = can(c, 'contacts.viewShared') ? (await sharedContactOwners(this.db, c.workspaceId)).filter(id => id !== c.userId) : [];
    if (q.owner && q.owner !== c.userId) {
      requireAdmin(c);
      ownerFilter = q.owner === 'all' ? null : uuid(q.owner, companyCopy.contactOwnerInvalid, 400);
      if (ownerFilter && !shared.includes(ownerFilter)) bad(companyCopy.contactsNotShared, 403, 'PRIVATE_CONTACTS_NOT_SHARED');
    }
    const page = Math.max(1, Math.min(10000, Number.parseInt(q.page || '1', 10) || 1));
    const where: any = ownerFilter ? { workspaceId: c.workspaceId, ownerKey: ownerFilter } : { workspaceId: c.workspaceId, ownerKey: { in: [c.userId, ...shared] } };
    const search = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
    if (search) where.OR = ['email', 'firstName', 'lastName'].map(f => ({ [f]: { contains: search, mode: 'insensitive' } }));
    if (q.list) {
      const listId = uuid(q.list, companyCopy.listNotFound, 404);
      const lists = await this.manualLists(c, ownerFilter ?? c.userId);
      const tag = [...lists.entries()].find(([, l]) => l.id === listId)?.[0];
      if (!tag) bad(companyCopy.manualListOnly, 404, 'LIST_NOT_MANUAL');
      where.tags = { some: { workspaceId: c.workspaceId, tag: { workspaceId: c.workspaceId, normalizedName: tag } } };
    }
    const [total, rows, mine, settings, limit] = await Promise.all([
      this.db.contact.count({ where }),
      this.db.contact.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE, include: { tags: { include: { tag: { select: { normalizedName: true } } } } } }),
      this.db.contact.count({ where: { workspaceId: c.workspaceId, ownerKey: c.userId } }),
      c.isAdmin ? null : this.settings(c),
      this.limit(c),
    ]);
    const suppressed = new Set((await this.db.suppression.findMany({ where: { workspaceId: c.workspaceId, normalizedEmail: { in: rows.map((r: any) => r.normalizedEmail) } }, select: { normalizedEmail: true } })).map((s: any) => s.normalizedEmail));
    const listsByOwner = new Map<string, Map<string, { id: string; name: string }>>();
    for (const o of new Set(rows.map((r: any) => r.ownerKey as string))) listsByOwner.set(o, await this.manualLists(c, o));
    const name = await this.names([...new Set(rows.map((r: any) => r.ownerKey as string))]);
    let people: { userId: string; name: string }[] = [];
    if (c.isAdmin && shared.length) {
      const owners = await this.db.contact.groupBy({ by: ['ownerKey'], where: { workspaceId: c.workspaceId, ownerKey: { in: shared } }, _count: { _all: true } });
      const count = new Map(owners.map((o: any) => [o.ownerKey, o._count._all]));
      const n = await this.names(shared);
      people = shared.map(id => ({ ...n(id), contacts: count.get(id) ?? 0 })).sort((a: any, b: any) => a.name.localeCompare(b.name));
    }
    // R-14: looking at someone else's shared contacts is recorded in the company's activity.
    if (ownerFilter !== c.userId && (ownerFilter || shared.length)) await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.private_viewed', ownerFilter ? { userId: ownerFilter } : { allMembers: true, members: shared.length });
    const mySettings = c.isAdmin ? await this.settings(c) : settings;
    return {
      contacts: rows.map((r: any) => {
        const lists = listsByOwner.get(r.ownerKey)!;
        const doNotEmail = suppressed.has(r.normalizedEmail);
        return {
          id: r.id, email: r.email, firstName: r.firstName ?? '', lastName: r.lastName ?? '', status: doNotEmail ? 'DO_NOT_EMAIL' : r.status,
          statusText: doNotEmail ? DO_NOT_EMAIL_TEXT : CONTACT_STATUS_TEXT[r.status] || r.status,
          canReceive: !doNotEmail && r.status === 'SUBSCRIBED', consentSource: r.consentSource ?? '', addedAt: r.createdAt,
          lists: r.tags.map((t: any) => lists.get(t.tag.normalizedName)).filter(Boolean),
          owner: name(r.ownerKey), mine: r.ownerKey === c.userId,
        };
      }),
      total, page, pageSize: PAGE, viewing: ownerFilter === null ? 'all' : ownerFilter,
      myContacts: mine, contactLimit: limit,
      canAdd: c.isAdmin || !!settings?.canImportRecipients,
      people,
      sharing: { shared: !!mySettings?.contactsShared, since: mySettings?.contactsShared ? mySettings.contactsSharedAt : null },
    };
  }

  /** A contact this person may change: only their own (D-C2: never another member's, whatever their role). */
  private async contact(c: CompanyContext, id: unknown) {
    requireCapability(c, 'contacts.use');
    const contactId = uuid(id, companyCopy.contactNotFound, 404);
    const row = await this.db.contact.findFirst({ where: { id: contactId, workspaceId: c.workspaceId, ownerKey: c.userId } });
    if (!row) bad(companyCopy.contactNotFound, 404);
    return row;
  }

  private consent(b: Record<string, any>) {
    if (b.consentConfirmed !== true) bad(companyCopy.consentRequired, 400, 'CONSENT_REQUIRED');
    const source = text(b.consentSource, companyCopy.consentSourceInvalid, 200, { required: true });
    if (source.length < 3) bad(companyCopy.consentSourceInvalid);
    return source;
  }

  private async listTags(c: CompanyContext, listIds: unknown) {
    if (listIds === undefined || listIds === null) return [] as string[];
    if (!Array.isArray(listIds) || listIds.length > 20) bad(companyCopy.manualListOnly);
    const tags: string[] = [];
    for (const id of listIds as unknown[]) tags.push((await this.ownList(c, id)).tag);
    return [...new Set(tags)];
  }

  /** Writes new contacts for this member, with their recorded agreement. Returns how many were created. */
  private async createContacts(tx: any, c: CompanyContext, entries: { email: string; firstName: string; lastName: string }[], source: string, how: string) {
    if (!entries.length) return { created: [] as { id: string; normalizedEmail: string }[], doNotEmail: 0 };
    const w = c.workspaceId, now = new Date();
    const blocked = new Map<string, string>();
    for (let i = 0; i < entries.length; i += 1000) {
      const rows = await tx.suppression.findMany({ where: { workspaceId: w, normalizedEmail: { in: entries.slice(i, i + 1000).map(e => e.email) } }, select: { normalizedEmail: true, reason: true } });
      for (const r of rows) blocked.set(r.normalizedEmail, r.reason);
    }
    const created: { id: string; normalizedEmail: string; status: string }[] = [];
    for (let i = 0; i < entries.length; i += 1000) {
      const batch = entries.slice(i, i + 1000).map(e => {
        const reason = blocked.get(e.email);
        return { workspaceId: w, ownerKey: c.userId, email: e.email, normalizedEmail: e.email, firstName: e.firstName || null, lastName: e.lastName || null, source: how,
          status: reason ? statusFor(reason) : 'SUBSCRIBED', suppressed: !!reason, consentAt: now, consentSource: source } as any;
      });
      created.push(...await tx.contact.createManyAndReturn({ data: batch, skipDuplicates: true, select: { id: true, normalizedEmail: true, status: true } }));
    }
    const proof = `Agreement confirmed by a company member when ${how === 'import' ? 'importing a file' : 'adding the contact'}.`;
    for (let i = 0; i < created.length; i += 1000) {
      await tx.consentEvent.createMany({ data: created.slice(i, i + 1000).map(r => ({ workspaceId: w, contactId: r.id, status: 'SUBSCRIBED', source, proof, occurredAt: now })) });
      const stopped = created.slice(i, i + 1000).filter(r => r.status !== 'SUBSCRIBED');
      if (stopped.length) await tx.consentEvent.createMany({ data: stopped.map(r => ({ workspaceId: w, contactId: r.id, status: r.status, source: 'company-do-not-email-list', occurredAt: now })) });
    }
    return { created, doNotEmail: created.filter(r => r.status !== 'SUBSCRIBED').length };
  }

  private async tagContacts(tx: any, workspaceId: string, contactIds: string[], tags: string[]) {
    for (const t of tags) {
      const tagId = await this.tagId(tx, workspaceId, t);
      for (let i = 0; i < contactIds.length; i += 1000) await tx.contactTag.createMany({ data: contactIds.slice(i, i + 1000).map(contactId => ({ workspaceId, contactId, tagId })), skipDuplicates: true });
    }
  }

  async add(c: CompanyContext, input: unknown) {
    await this.requireAddRight(c);
    const b = body(input, ['email', 'firstName', 'lastName', 'consentConfirmed', 'consentSource', 'listIds']);
    let email: string;
    try { email = importEmail(b.email); } catch { bad(companyCopy.contactEmailInvalid); }
    const firstName = text(b.firstName, companyCopy.contactNameInvalid, NAME_MAX), lastName = text(b.lastName, companyCopy.contactNameInvalid, NAME_MAX);
    const source = this.consent(b);
    const tags = await this.listTags(c, b.listIds);
    const result = await this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + c.workspaceId + ':' + c.userId}))`;
      // D-C6 review M1: a person removed while this waited for the lock must not add contacts the removal missed.
      await activeMemberOrGone(tx, c.workspaceId, c.userId);
      if (await tx.contact.findUnique({ where: { workspaceId_normalizedEmail_ownerKey: { workspaceId: c.workspaceId, normalizedEmail: email!, ownerKey: c.userId } } })) bad(companyCopy.contactExists, 409, 'CONTACT_EXISTS');
      if (await tx.contact.count({ where: { workspaceId: c.workspaceId, ownerKey: c.userId } }) + 1 > await this.limit(c, tx)) bad(companyCopy.contactLimitReached, 409, 'CONTACT_LIMIT_REACHED');
      const r = await this.createContacts(tx, c, [{ email: email!, firstName, lastName }], source, 'manual');
      await this.tagContacts(tx, c.workspaceId, r.created.map(x => x.id), tags);
      return r;
    }, CONTACT_TX);
    await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.added', { contactId: result.created[0]?.id, lists: tags.length });
    return { id: result.created[0]?.id, doNotEmail: result.doNotEmail > 0, message: result.doNotEmail ? companyCopy.contactAddedButBlocked : companyCopy.contactAdded };
  }

  async update(c: CompanyContext, id: unknown, input: unknown) {
    const row = await this.contact(c, id);
    const b = body(input, ['firstName', 'lastName']);
    const data: any = {};
    if (b.firstName !== undefined) data.firstName = text(b.firstName, companyCopy.contactNameInvalid, NAME_MAX) || null;
    if (b.lastName !== undefined) data.lastName = text(b.lastName, companyCopy.contactNameInvalid, NAME_MAX) || null;
    // D-C6 review L4: still the person's own (it may have been locked a moment ago).
    if (!(await this.db.contact.updateMany({ where: { id: row.id, workspaceId: c.workspaceId, ownerKey: c.userId }, data })).count) bad(companyCopy.contactNotFound, 404);
    // Activation review D2: audited like adding and deleting (field names only, never the values).
    const fields = Object.keys(data).filter(k => (data[k] ?? null) !== ((row as any)[k] ?? null));
    if (fields.length) await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.updated', { contactId: row.id, fields });
    return { ok: true };
  }

  /** Deletes the member's own contact. Past sending records are kept without the link to the contact. */
  async remove(c: CompanyContext, id: unknown) {
    const row = await this.contact(c, id);
    if (!(await this.db.contact.deleteMany({ where: { id: row.id, workspaceId: c.workspaceId, ownerKey: c.userId } })).count) bad(companyCopy.contactNotFound, 404);
    await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.removed', { contactId: row.id });
    return { ok: true };
  }

  /** Adds or removes the member's own contacts on one of their own manual lists. */
  async listMembers(c: CompanyContext, listId: unknown, input: unknown, add: boolean) {
    const { row, tag } = await this.ownList(c, listId);
    const b = body(input, ['contactIds']);
    if (!Array.isArray(b.contactIds) || !b.contactIds.length || b.contactIds.length > 500) bad(companyCopy.chooseContacts);
    const ids = (b.contactIds as unknown[]).map(x => uuid(x, companyCopy.contactNotFound, 400));
    const own = await this.db.contact.findMany({ where: { id: { in: ids }, workspaceId: c.workspaceId, ownerKey: c.userId }, select: { id: true } });
    if (own.length !== new Set(ids).size) bad(companyCopy.contactNotFound, 404);
    let changed = 0;
    await this.db.$transaction(async (tx: any) => {
      const tagId = await this.tagId(tx, c.workspaceId, tag);
      if (add) changed = (await tx.contactTag.createMany({ data: own.map((o: any) => ({ workspaceId: c.workspaceId, contactId: o.id, tagId })), skipDuplicates: true })).count;
      else changed = (await tx.contactTag.deleteMany({ where: { workspaceId: c.workspaceId, tagId, contactId: { in: own.map((o: any) => o.id) } } })).count;
    });
    await this.company.audit(this.db, c.workspaceId, c.userId, add ? 'list.contacts_added' : 'list.contacts_removed', { listId: row.id, name: row.name, count: changed });
    return { ok: true, changed };
  }

  /** Step 1 of an import: read the file and suggest which column is which. Nothing is saved. */
  async importPreview(c: CompanyContext, input: unknown) {
    await this.requireAddRight(c);
    const b = body(input, ['filename', 'file']);
    const parsed = await parseImportFile(b.filename, b.file);
    return { filename: b.filename, headers: parsed.headers, total: parsed.rows.length, sample: parsed.rows.slice(0, 5), mapping: suggestMapping(parsed.headers) };
  }

  /** Step 2: import the file as this member's private contacts, with the agreement they confirm. */
  async importFile(c: CompanyContext, input: unknown) {
    await this.requireAddRight(c);
    const b = body(input, ['filename', 'file', 'mapping', 'consentConfirmed', 'consentSource', 'listId']);
    const source = this.consent(b);
    const parsed = await parseImportFile(b.filename, b.file);
    const m = b.mapping;
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.email !== 'string' || Object.keys(m).some(k => !['email', 'firstName', 'lastName'].includes(k)) || Object.values(m).some(v => typeof v !== 'string' || !parsed.headers.includes(v as string))) bad(companyCopy.importMappingInvalid);
    const tags = b.listId === undefined || b.listId === null || b.listId === '' ? [] : await this.listTags(c, [b.listId]);
    const col = (k: string) => m[k] ? parsed.headers.indexOf(m[k]) : -1;
    const [ei, fi, li] = [col('email'), col('firstName'), col('lastName')];
    const problems: Problem[] = [], seen = new Set<string>(), entries: { email: string; firstName: string; lastName: string }[] = [];
    let invalid = 0, repeated = 0;
    parsed.rows.forEach((cells: string[], i: number) => {
      const row = i + 2, raw = (cells[ei] ?? '').trim();
      let email: string;
      try { email = importEmail(raw); } catch { invalid++; problems.push({ row, email: raw.slice(0, 254) || undefined, problem: raw ? companyCopy.importRowEmailInvalid : companyCopy.importRowEmailMissing }); return; }
      const firstName = fi >= 0 ? (cells[fi] ?? '').trim() : '', lastName = li >= 0 ? (cells[li] ?? '').trim() : '';
      if (firstName.length > NAME_MAX || lastName.length > NAME_MAX) { invalid++; problems.push({ row, email, problem: companyCopy.importRowNameTooLong }); return; }
      if (seen.has(email)) { repeated++; problems.push({ row, email, problem: companyCopy.importRowRepeated }); return; }
      seen.add(email); entries.push({ email, firstName, lastName });
    });
    const result = await this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + c.workspaceId + ':' + c.userId}))`;
      // D-C6 review M1: a person removed while this waited for the lock must not add contacts the removal missed.
      await activeMemberOrGone(tx, c.workspaceId, c.userId);
      const existing = new Map<string, string>();
      for (let i = 0; i < entries.length; i += 1000) {
        const rows = await tx.contact.findMany({ where: { workspaceId: c.workspaceId, ownerKey: c.userId, normalizedEmail: { in: entries.slice(i, i + 1000).map(e => e.email) } }, select: { id: true, normalizedEmail: true } });
        for (const r of rows) existing.set(r.normalizedEmail, r.id);
      }
      const fresh = entries.filter(e => !existing.has(e.email));
      const count = await tx.contact.count({ where: { workspaceId: c.workspaceId, ownerKey: c.userId } });
      const limit = await this.limit(c, tx); // same connection: a second pool connection here deadlocked bursts (Phase B)
      if (count + fresh.length > limit) bad(companyCopy.importOverLimit.replace('{left}', String(Math.max(0, limit - count)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')), 409, 'CONTACT_LIMIT_REACHED');
      const made = await this.createContacts(tx, c, fresh, source, 'import');
      await this.tagContacts(tx, c.workspaceId, [...made.created.map(x => x.id), ...existing.values()], tags);
      return { added: made.created.length, alreadyThere: existing.size + (fresh.length - made.created.length), doNotEmail: made.doNotEmail };
    }, { ...CONTACT_TX, timeout: 60000 });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.imported', { added: result.added, alreadyThere: result.alreadyThere, invalid, repeated, lists: tags.length });
    return { ...result, invalid, repeated, total: parsed.rows.length, problems: problems.slice(0, 50), moreProblems: Math.max(0, problems.length - 50) };
  }

  // D-C7 (2026-12-13): the do-not-email list stops every member's campaigns, but its addresses are shown only to
  // people already entitled to them: the member who typed the entry, and members who can see a contact with that
  // address (their own contacts; for Owners and Admins also contacts of members who share theirs). Unsubscribes,
  // bounces and spam reports from a member's private campaigns are therefore never shown to the Owner, Admins or
  // anyone else. Owners and Admins see counts by reason. Entries from removed members stay in force (the engine
  // reads the whole list) and become visible to nobody. Searching and removing work only inside the same scope.

  /** Contact owners whose addresses this person may see: themselves, plus sharing members for Owners and Admins. */
  private async visibleOwners(c: CompanyContext) {
    const shared = can(c, 'contacts.viewShared') ? (await sharedContactOwners(this.db, c.workspaceId)).filter(id => id !== c.userId) : [];
    return [c.userId, ...shared];
  }

  /** The do-not-email entries this person may see (SQL condition on alias s), see D-C7 above. */
  private visibleEntries(c: CompanyContext, owners: string[]) {
    return Prisma.sql`s."workspaceId" = ${c.workspaceId} AND (s."addedBy" = ${c.userId} OR EXISTS (SELECT 1 FROM "Contact" x WHERE x."workspaceId" = s."workspaceId" AND x."normalizedEmail" = s."normalizedEmail" AND x."ownerKey" = ANY(${owners}::text[])))`;
  }

  /** The company-wide do-not-email list: counts for everyone; entries only within the person's own scope. */
  async suppressions(c: CompanyContext, q: Record<string, string> = {}) {
    const total = await this.db.suppression.count({ where: { workspaceId: c.workspaceId } });
    const byReason = c.isAdmin ? Object.fromEntries((await this.db.suppression.groupBy({ by: ['reason'], where: { workspaceId: c.workspaceId }, _count: { _all: true } })).map((r: any) => [r.reason, r._count._all])) : undefined;
    if (!can(c, 'contacts.use')) return { total, ...(byReason ? { byReason } : {}), entries: [], canView: false, canRemove: false };
    const page = Math.max(1, Math.min(10000, Number.parseInt(q.page || '1', 10) || 1));
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase().slice(0, 254) : '';
    const scope = this.visibleEntries(c, await this.visibleOwners(c));
    const filter = search ? Prisma.sql`${scope} AND strpos(s."normalizedEmail", ${search}) > 0` : scope;
    const [count, rows] = await Promise.all([
      this.db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Suppression" s WHERE ${filter}`,
      this.db.$queryRaw<any[]>`SELECT s."email", s."normalizedEmail", s."reason", s."createdAt" FROM "Suppression" s WHERE ${filter} ORDER BY s."createdAt" DESC, s."id" ASC OFFSET ${(page - 1) * PAGE} LIMIT ${PAGE}`,
    ]);
    return {
      total, ...(byReason ? { byReason } : {}), matching: count[0].n, page, pageSize: PAGE, canView: true, canRemove: c.isAdmin,
      entries: rows.map((r: any) => ({ email: r.email || r.normalizedEmail, reason: r.reason, reasonText: SUPPRESSION_REASON_TEXT[r.reason] || SUPPRESSION_REASON_TEXT.manual, addedAt: r.createdAt, canRemove: c.isAdmin && r.reason === 'manual' })),
    };
  }

  /** Anyone in the company can stop an address from receiving any company email. */
  async suppress(c: CompanyContext, input: unknown) {
    // Security audit F4: an entry changes every member's matching contacts for good, so only people who work with
    // contacts (Owner, Admin, Campaign Manager) may add one. Editors and Analysts are read-only here. No plan check:
    // stopping email to someone must keep working after early access ends (Phase B B7).
    requireCapability(c, 'contacts.use');
    const b = body(input, ['email']);
    let email: string;
    try { email = importEmail(b.email); } catch { bad(companyCopy.contactEmailInvalid); }
    // D-C7: the person who typed it can see the entry later; the answer is the same whether or not it was there.
    await this.db.$transaction((tx: any) => this.sending.suppress(tx, c.workspaceId, email!, 'manual', 'company-member', null, c.userId), CONTACT_TX);
    await this.company.audit(this.db, c.workspaceId, c.userId, 'suppression.added', {});
    return { ok: true, message: companyCopy.suppressionAdded };
  }

  /** Admins can take an address off the list only if the company added it (never an unsubscribe, bounce or spam report).
   *  Contacts stay unsubscribed: the person must agree again before they receive campaigns. */
  async unsuppress(c: CompanyContext, input: unknown) {
    requireAdmin(c);
    const b = body(input, ['email']);
    let email: string;
    try { email = importEmail(b.email); } catch { bad(companyCopy.contactEmailInvalid); }
    // Phase B: same per-address lock as SendingService.suppress(), and the delete repeats the reason check,
    // so an unsubscribe, bounce or spam report arriving at the same moment is never removed.
    await this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${c.workspaceId + ':' + email!}))`;
      const row = await tx.suppression.findUnique({ where: { workspaceId_normalizedEmail: { workspaceId: c.workspaceId, normalizedEmail: email! } } });
      // D-C7: an entry outside this person's scope answers exactly like a missing one (no way to probe the list).
      const visible = row && (await tx.$queryRaw`SELECT 1 FROM "Suppression" s WHERE s."id" = ${row.id} AND ${this.visibleEntries(c, await this.visibleOwners(c))}` as any[]).length > 0;
      if (!row || !visible) bad(companyCopy.suppressionNotFound, 404);
      if (row.reason !== 'manual') bad(companyCopy.suppressionPermanent, 409, 'SUPPRESSION_PERMANENT');
      if (!(await tx.suppression.deleteMany({ where: { id: row.id, reason: 'manual' } })).count) bad(companyCopy.suppressionPermanent, 409, 'SUPPRESSION_PERMANENT');
    }, CONTACT_TX);
    await this.company.audit(this.db, c.workspaceId, c.userId, 'suppression.removed', {});
    return { ok: true, message: companyCopy.suppressionRemoved };
  }
}
