// Shared helpers for company contacts and lists. No service imports here (avoids circular module loading).
import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';

/** D-C6 review M1: inside a contact or list write, after its lock, the person must still be an active member.
 *  A removal that committed while the write waited has already locked or moved everything they owned. */
export async function activeMemberOrGone(tx: any, workspaceId: string, userId: string) {
  const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { status: true } });
  if (!m || m.status !== 'ACTIVE') throw new HttpException({ message: companyCopy.companyNotFound }, 404);
}

/** Hard ceiling on contacts per person, whatever the company setting says. */
export const PERSON_CONTACT_CAP = 50_000;

/** D-C6-D: who may take over a removed member's work (and receive released contacts). Editors and Analysts
 *  never hold contacts, so they are never successors. Stored role names, legacy 'EMPLOYEE' included. */
export const SUCCESSOR_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EMPLOYEE'];
export const eligibleSuccessor = (m: { status?: string; role?: string } | null | undefined) => !!m && m.status === 'ACTIVE' && SUCCESSOR_ROLES.includes(String(m.role));

/** D-C6-B: most contacts `userId` may keep (same rule as adding and importing: Owners and Admins only the hard
 *  ceiling, everyone else the company's per-person limit). Call inside the transaction, after their contacts lock. */
export async function contactLimitFor(tx: any, workspaceId: string, userId: string) {
  const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true } });
  if (m && (m.role === 'OWNER' || m.role === 'ADMIN')) return PERSON_CONTACT_CAP;
  const policy = await tx.companySendingPolicy.findUnique({ where: { workspaceId }, select: { personContactLimit: true } });
  return Math.min(PERSON_CONTACT_CAP, policy?.personContactLimit ?? PERSON_CONTACT_CAP);
}
/** Refuses (409, nothing changed) when `adding` more contacts would take `userId` over their limit. */
export async function requireContactRoom(tx: any, workspaceId: string, userId: string, adding: number, code: string) {
  if (adding <= 0) return;
  const [have, limit] = [await tx.contact.count({ where: { workspaceId, ownerKey: userId } }), await contactLimitFor(tx, workspaceId, userId)];
  if (have + adding > limit) throw new HttpException({ message: companyCopy.successorContactLimit.replace('{left}', String(Math.max(0, limit - have)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')), code }, 409);
}

/** Manual recipient lists are stored as an internal tag on each member contact. */
export const LIST_TAG_PREFIX = 'list:';

/** The internal tag a manual list uses, or null for other lists. */
export function manualListTag(filter: any): string | null {
  const conditions: any[] = Array.isArray(filter?.conditions) ? filter.conditions : [];
  const tag = conditions.find(x => x?.field === 'tag' && x.operator === 'equals' && typeof x.value === 'string' && x.value.startsWith(LIST_TAG_PREFIX));
  return tag ? tag.value : null;
}

/** Suggested column for each field, from the file's headings. */
export function suggestMapping(headers: string[]) {
  const pick = (re: RegExp) => headers.find(h => re.test(h.trim()));
  const email = pick(/^e-?mail( address)?$/i) ?? pick(/mail/i);
  const firstName = pick(/^(first|given)[ _-]?name$|^first$/i) ?? pick(/^name$/i);
  const lastName = pick(/^(last|family|sur)[ _-]?name$|^surname$|^last$/i);
  return { ...(email ? { email } : {}), ...(firstName ? { firstName } : {}), ...(lastName ? { lastName } : {}) };
}

/** Moves a departing member's contacts to the person taking over, and points their lists at them.
 *  An address the new owner already has stays with the departing member (kept for the records). */
export async function transferContacts(tx: any, workspaceId: string, from: string, to: string) {
  const moved: number = await tx.$executeRaw`UPDATE "Contact" SET "ownerKey" = ${to}, "updatedAt" = now()
    WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${from}
    AND "normalizedEmail" NOT IN (SELECT "normalizedEmail" FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${to})`;
  const lists = await tx.segment.findMany({ where: { workspaceId, ownerUserId: { not: null } }, select: { id: true, filterJson: true } });
  for (const l of lists) {
    const f: any = l.filterJson;
    if (!Array.isArray(f?.conditions) || !f.conditions.some((x: any) => x?.field === 'owner' && x.value === from)) continue;
    const next = { ...f, conditions: f.conditions.map((x: any) => x?.field === 'owner' && x.value === from ? { ...x, value: to } : x) };
    await tx.segment.update({ where: { id: l.id }, data: { filterJson: next } });
  }
  return moved;
}

// Phase B (O4): list names are unique per owner (database key Segment(workspaceId, ownerKey, name)), and
// names of lists shared with the company are unique among shared lists (checked here, under a lock).
// Checks ignore letter case so "Newsletter" and "newsletter" are never both offered.
export async function lockListNames(tx: any, workspaceId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-list-names:' + workspaceId}))`;
}
export async function ownerListNameTaken(tx: any, workspaceId: string, ownerKey: string, name: string, exceptId?: string) {
  return !!await tx.segment.findFirst({ where: { workspaceId, ownerKey, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
}
export async function sharedListNameTaken(tx: any, workspaceId: string, name: string, exceptId?: string) {
  return !!await tx.segment.findFirst({ where: { workspaceId, visibility: 'COMPANY', ownerUserId: { not: null }, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
}
/** A name the new owner does not already use: "Name", then "Name (from Tia)", then "Name (from Tia) 2", ... */
export async function freeListName(tx: any, workspaceId: string, ownerKey: string, name: string, from: string, exceptId: string) {
  const cut = (v: string) => v.slice(0, 100);
  if (!await ownerListNameTaken(tx, workspaceId, ownerKey, name, exceptId)) return name;
  const base = cut(`${name.slice(0, 80)} (from ${from.slice(0, 15)})`);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : cut(`${base} ${i}`);
    if (!await ownerListNameTaken(tx, workspaceId, ownerKey, candidate, exceptId)) return candidate;
  }
  return cut(`${name.slice(0, 60)} (${exceptId})`);
}

const REVIEWABLE = ['IN_REVIEW', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'READY_TO_SEND', 'SENDING', 'PAUSED'];

/** Phase B (O1) member removal, in one transaction: moves the member's contacts, campaigns and lists to
 *  the person taking over. Moved lists become private and are renamed if the new owner already uses the
 *  name. Every list of the new owner is marked as changed, and every campaign on those lists whose
 *  recipients are not fixed yet loses its approval (the engine also refuses older approvals). History
 *  (approvals, revisions, audit) is kept: approvals become INVALIDATED, schedules CANCELLED. */
export async function reassignMember(tx: any, workspaceId: string, from: string, to: string, fromName: string) {
  const now = new Date();
  await lockListNames(tx, workspaceId);
  // D-C6 review M1: the departing member's contact lock first, so an import or add of theirs either finishes
  // before the move (and is moved) or waits and then finds them gone.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + from}))`;
  // Phase C (O2): the heir's contact lock, taken last (members -> list names -> contacts), so a contact add by
  // the heir waits for the transfer instead of racing it.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + to}))`;
  // D-C6-B: the heir's contact limit applies to contacts they receive, as to contacts they add.
  const incoming: number = Number((await tx.$queryRaw`SELECT count(*)::int AS n FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${from}
    AND "normalizedEmail" NOT IN (SELECT "normalizedEmail" FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${to})`)[0].n);
  await requireContactRoom(tx, workspaceId, to, incoming, 'SUCCESSOR_CONTACT_LIMIT');
  const contacts = await transferContacts(tx, workspaceId, from, to);
  const campaigns = (await tx.campaign.updateMany({ where: { workspaceId, ownerUserId: from }, data: { ownerUserId: to } })).count;
  const moving = await tx.segment.findMany({ where: { workspaceId, ownerUserId: from }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } });
  const renamed: { listId: string; from: string; to: string }[] = [];
  for (const l of moving) {
    const name = await freeListName(tx, workspaceId, to, l.name, fromName, l.id);
    await tx.segment.update({ where: { id: l.id }, data: { ownerUserId: to, ownerKey: to, visibility: 'PRIVATE', name } });
    if (name !== l.name) renamed.push({ listId: l.id, from: l.name, to: name });
  }
  const heirLists = await tx.segment.findMany({ where: { workspaceId, ownerUserId: to }, select: { id: true } });
  const listIds = heirLists.map((l: any) => l.id);
  if (listIds.length) await tx.segment.updateMany({ where: { id: { in: listIds } }, data: { audienceChangedAt: now } });
  const candidates = listIds.length ? await tx.campaign.findMany({ where: { workspaceId, segmentId: { in: listIds }, status: { in: REVIEWABLE } }, select: { id: true, name: true, ownerUserId: true, status: true } }) : [];
  const cancelled: { campaignId: string; name: string; ownerUserId: string | null; status: string }[] = [];
  for (const c of candidates) {
    // A job that finished preparing has a fixed recipient list from before the move: it is not reset here (the
    // engine itself pauses it, COMPANY_LIST_NOT_ALLOWED, because the list's owner no longer matches its frozen rule).
    if (await tx.campaignSendJob.count({ where: { workspaceId, campaignId: c.id, state: { in: ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'] }, preparedAt: { not: null } } })) continue;
    // Security audit F7: marked as sending or paused, with no delivery still preparing but a finished one, means it
    // has finished (a crash can leave the campaign row behind its job): its status and history stay, it never goes
    // back to Draft. With no delivery at all its recipients were never fixed, so it is reset (Phase B B9).
    if (['SENDING', 'PAUSED'].includes(c.status) && !await tx.campaignSendJob.count({ where: { workspaceId, campaignId: c.id, state: { in: ['PREPARING', 'PAUSED'] }, preparedAt: null } })
      && await tx.campaignSendJob.count({ where: { workspaceId, campaignId: c.id, state: { notIn: ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'] } } })) continue;
    await tx.campaignSendJob.updateMany({ where: { workspaceId, campaignId: c.id, state: { in: ['PREPARING', 'PAUSED'] }, preparedAt: null }, data: { state: 'CANCELLED', reason: 'AUDIENCE_REASSIGNED', completedAt: now } });
    await tx.campaignApproval.updateMany({ where: { workspaceId, campaignId: c.id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } });
    await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: c.id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } });
    await tx.campaign.update({ where: { id: c.id }, data: { status: 'DRAFT', scheduledAt: null, approvedAt: null, approvedBy: null } });
    cancelled.push({ campaignId: c.id, name: c.name, ownerUserId: c.ownerUserId, status: c.status });
  }
  return { contacts, campaigns, lists: moving.length, renamed, cancelled };
}

// ---------------------------------------------------------------------------------------------------------
// D-C6 (owner decision 2026-12-13, Option A). A removed member who did not share their contacts keeps them
// private: the contacts and recipient lists are LOCKED instead of moving to anyone. Locked rows carry
// ownerKey = the lock id (a fresh UUID that is never a person), so every existing "own contacts only" rule
// already hides them from everyone: the Owner, Admins, the person taking over, and the former member if they
// are invited again. Nothing is deleted. Only the Owner releases them, to one named member, later.
// ---------------------------------------------------------------------------------------------------------

const ACTIVE_JOBS = ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'];

/** Lists drawing on `owner`'s contacts: owned by them, or with an owner rule naming them. */
async function listsOf(tx: any, workspaceId: string, owner: string) {
  const rows = await tx.segment.findMany({ where: { workspaceId, OR: [{ ownerUserId: owner }, { ownerKey: owner }, { ownerUserId: { not: null } }] }, select: { id: true, name: true, ownerUserId: true, ownerKey: true, filterJson: true } });
  return rows.filter((l: any) => l.ownerUserId === owner || l.ownerKey === owner || (Array.isArray(l.filterJson?.conditions) && l.filterJson.conditions.some((x: any) => x?.field === 'owner' && x.value === owner)));
}
function reowned(filter: any, from: string, to: string) {
  if (!Array.isArray(filter?.conditions)) return filter;
  return { ...filter, conditions: filter.conditions.map((x: any) => x?.field === 'owner' && x.value === from ? { ...x, value: to } : x) };
}

/** Stops every campaign that would send to the given lists: active deliveries are cancelled (queued
 *  recipients included, so a background worker has nothing left to send), approvals and schedules end, and
 *  the list is taken off campaigns that were not sent yet. Finished campaigns keep their history. */
export async function stopCampaignsUsing(tx: any, workspaceId: string, listIds: string[], reason: string) {
  if (!listIds.length) return [];
  const now = new Date();
  // D-C6 review L1/L2: campaign rows first (the engine's order: campaign, then job, then recipients), so a
  // pause, cancel or new send waits for this and no job can appear after the check below.
  const ids0 = (await tx.campaign.findMany({ where: { workspaceId, segmentId: { in: listIds } }, select: { id: true } })).map((x: any) => x.id).sort();
  if (!ids0.length) return [];
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE "workspaceId" = ${workspaceId} AND id = ANY(${ids0}::text[]) ORDER BY id FOR UPDATE`;
  const rows = await tx.campaign.findMany({ where: { workspaceId, id: { in: ids0 }, segmentId: { in: listIds } }, select: { id: true, name: true, ownerUserId: true, status: true } });
  const stopped: { campaignId: string; name: string; ownerUserId: string | null; status: string }[] = [];
  for (const c of rows) {
    const jobs = await tx.campaignSendJob.findMany({ where: { workspaceId, campaignId: c.id, state: { in: ACTIVE_JOBS } }, select: { id: true } });
    const ids = jobs.map((j: any) => j.id);
    if (ids.length) {
      await tx.campaignSendJob.updateMany({ where: { id: { in: ids } }, data: { state: 'CANCELLED', reason, completedAt: now } });
      await tx.campaignRecipient.updateMany({ where: { jobId: { in: ids }, state: { in: ['QUEUED', 'DEFERRED'] } }, data: { state: 'CANCELLED', reason, processedAt: now } });
    }
    const approvals = (await tx.campaignApproval.updateMany({ where: { workspaceId, campaignId: c.id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } })).count;
    const schedules = (await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: c.id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } })).count;
    // D-C6 review L3: only campaigns that have not started sending go back to Draft. One marked as sending or
    // paused with no active delivery has just finished (or was cancelled): its status and history stay.
    const finished = !['DRAFT', 'IN_REVIEW', 'CHANGES_REQUESTED', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'READY_TO_SEND'].includes(c.status);
    if (ids.length) await tx.campaign.update({ where: { id: c.id }, data: { status: 'CANCELLED', scheduledAt: null, approvedAt: null, approvedBy: null } });
    else if (!finished) await tx.campaign.update({ where: { id: c.id }, data: { status: 'DRAFT', segmentId: null, scheduledAt: null, approvedAt: null, approvedBy: null } });
    if (ids.length || approvals || schedules || !finished) stopped.push({ ...c, status: c.status });
  }
  return stopped;
}

/** Locks a departing member's contacts and lists (inside the removal transaction, members lock held). */
export async function lockMemberContacts(tx: any, workspaceId: string, from: string, removedBy: string, formerName: string) {
  await lockListNames(tx, workspaceId);
  // D-C6 review M1: wait for any import or add of theirs, so every contact they own is locked and recorded.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + from}))`;
  const lists = await listsOf(tx, workspaceId, from);
  // Nothing to protect (for example an Editor or Analyst, who have no contacts): no lock record.
  if (!lists.length && !await tx.contact.count({ where: { workspaceId, ownerKey: from } })) return { lockId: null, contacts: 0, lists: 0, stopped: [] as any[] };
  const lockId: string = (await tx.$queryRaw`SELECT gen_random_uuid()::text AS id`)[0].id;
  await tx.companyContactLock.create({ data: { id: lockId, workspaceId, formerUserId: from, formerName: formerName.slice(0, 100), removedBy, contacts: 0, lists: lists.length } });
  const contacts: number = await tx.$executeRaw`INSERT INTO "CompanyContactLockItem" ("lockId", "contactId")
    SELECT ${lockId}, "id" FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${from}`;
  await tx.$executeRaw`UPDATE "Contact" SET "ownerKey" = ${lockId}, "updatedAt" = now() WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${from}`;
  const now = new Date();
  for (const l of lists) {
    // Every list drawing on these contacts becomes the lock's: no owner (so no screen shows it, the former
    // member included), private, and keyed by the lock so its names cannot clash with anyone's.
    const name = await freeListName(tx, workspaceId, lockId, l.name, formerName, l.id);
    await tx.segment.update({ where: { id: l.id }, data: { filterJson: reowned(l.filterJson, from, lockId), audienceChangedAt: now, ownerUserId: null, ownerKey: lockId, visibility: 'PRIVATE', name } });
  }
  await tx.companyContactLock.update({ where: { id: lockId }, data: { contacts } });
  const stopped = await stopCampaignsUsing(tx, workspaceId, lists.map((l: any) => l.id), 'CONTACTS_LOCKED');
  return { lockId, contacts, lists: lists.length, stopped };
}

/** Moves a departing member's campaigns (never their contacts or lists) to the person taking over. */
export async function moveCampaigns(tx: any, workspaceId: string, from: string, to: string) {
  return (await tx.campaign.updateMany({ where: { workspaceId, ownerUserId: from }, data: { ownerUserId: to } })).count;
}

/** Owner-authorized release of a lock to one active member (caller holds the members lock and the lock row).
 *  D-C6-B: refused as a whole (nothing moves) if it would take the successor over their contact limit.
 *  Addresses the successor already has stay locked here; `resolveLockDuplicates` deals with them later. */
export async function releaseLockedContacts(tx: any, workspaceId: string, lock: { id: string; formerName: string; formerUserId: string }, to: string) {
  await lockListNames(tx, workspaceId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + to}))`;
  const incoming: number = Number((await tx.$queryRaw`SELECT count(*)::int AS n FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${lock.id}
    AND "normalizedEmail" NOT IN (SELECT "normalizedEmail" FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${to})`)[0].n);
  await requireContactRoom(tx, workspaceId, to, incoming, 'LOCK_RECIPIENT_LIMIT');
  const movedRows: { id: string }[] = await tx.$queryRaw`UPDATE "Contact" SET "ownerKey" = ${to}, "updatedAt" = now()
    WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${lock.id}
    AND "normalizedEmail" NOT IN (SELECT "normalizedEmail" FROM "Contact" WHERE "workspaceId" = ${workspaceId} AND "ownerKey" = ${to}) RETURNING "id"`;
  const moved = movedRows.length;
  if (moved) await tx.$executeRaw`UPDATE "CompanyContactLockItem" SET "outcome" = 'RELEASED', "resolvedAt" = now() WHERE "lockId" = ${lock.id} AND "contactId" = ANY(${movedRows.map(r => r.id)}::text[])`;
  const kept: number = await tx.contact.count({ where: { workspaceId, ownerKey: lock.id } });
  const lists = await listsOf(tx, workspaceId, lock.id);
  const now = new Date();
  const renamed: { listId: string; from: string; to: string }[] = [];
  for (const l of lists) {
    const name = await freeListName(tx, workspaceId, to, l.name, lock.formerName, l.id);
    await tx.segment.update({ where: { id: l.id }, data: { filterJson: reowned(l.filterJson, lock.id, to), audienceChangedAt: now, ownerUserId: to, ownerKey: to, visibility: 'PRIVATE', name } });
    if (name !== l.name) renamed.push({ listId: l.id, from: l.name, to: name });
  }
  return { moved, kept, lists: lists.length, renamed };
}

// A stricter consent state always wins: a duplicate can never make an address receivable again.
const CONSENT_RANK: Record<string, number> = { SUBSCRIBED: 0, PENDING: 1, UNSUBSCRIBED: 2, BOUNCED: 3, COMPLAINED: 4 };
const STOPPED = ['UNSUBSCRIBED', 'BOUNCED', 'COMPLAINED'];

/** D-C6-A: the Owner's explicit resolution of the addresses kept locked by a release because the successor already
 *  had them (caller holds the members lock and the lock row; the lock is RELEASED to `to`). For each kept record:
 *   - the successor no longer has the address: the original record moves to them (counted against their limit);
 *   - the successor still has it: their own record is kept as it is (their name details and their own consent),
 *     it joins the released lists the original was on, and takes the original's consent state if that is stricter
 *     (unsubscribed, bounced, complained). The original stays locked and is never shown; nothing is deleted.
 *  Every record gets its outcome; suppression entries are never touched. */
export async function resolveLockDuplicates(tx: any, workspaceId: string, lock: { id: string }, to: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + to}))`;
  const originals: any[] = await tx.contact.findMany({ where: { workspaceId, ownerKey: lock.id }, select: { id: true, normalizedEmail: true, status: true, suppressed: true }, orderBy: { id: 'asc' } });
  if (!originals.length) return { moved: 0, merged: 0 };
  const theirs = new Map<string, any>();
  for (let i = 0; i < originals.length; i += 1000) {
    const rows = await tx.contact.findMany({ where: { workspaceId, ownerKey: to, normalizedEmail: { in: originals.slice(i, i + 1000).map(o => o.normalizedEmail) } }, select: { id: true, normalizedEmail: true, status: true } });
    for (const r of rows) theirs.set(r.normalizedEmail, r);
  }
  const toMove = originals.filter(o => !theirs.has(o.normalizedEmail)).map(o => o.id);
  await requireContactRoom(tx, workspaceId, to, toMove.length, 'LOCK_RECIPIENT_LIMIT');
  const now = new Date();
  if (toMove.length) {
    await tx.contact.updateMany({ where: { workspaceId, ownerKey: lock.id, id: { in: toMove } }, data: { ownerKey: to } });
    await tx.companyContactLockItem.updateMany({ where: { lockId: lock.id, contactId: { in: toMove } }, data: { outcome: 'RELEASED', resolvedAt: now } });
  }
  // List memberships: only of manual lists the successor now owns (the released ones), never other tags.
  const ownedTags = new Set((await tx.segment.findMany({ where: { workspaceId, ownerUserId: to }, select: { filterJson: true } })).map((l: any) => manualListTag(l.filterJson)).filter(Boolean));
  let merged = 0;
  for (const o of originals) {
    const mine = theirs.get(o.normalizedEmail);
    if (!mine) continue;
    const links = await tx.contactTag.findMany({ where: { workspaceId, contactId: o.id }, select: { tagId: true, tag: { select: { normalizedName: true } } } });
    const keep = links.filter((l: any) => ownedTags.has(l.tag.normalizedName));
    if (keep.length) await tx.contactTag.createMany({ data: keep.map((l: any) => ({ workspaceId, contactId: mine.id, tagId: l.tagId })), skipDuplicates: true });
    if (STOPPED.includes(o.status) && (CONSENT_RANK[o.status] ?? 0) > (CONSENT_RANK[mine.status] ?? 0)) {
      await tx.contact.update({ where: { id: mine.id }, data: { status: o.status, ...(o.suppressed ? { suppressed: true } : {}) } });
      await tx.consentEvent.create({ data: { workspaceId, contactId: mine.id, status: o.status, source: 'company-contact-merge', proof: 'A locked record of this address (from a former member) had this stricter state.', occurredAt: now } });
    } else if (o.suppressed) await tx.contact.update({ where: { id: mine.id }, data: { suppressed: true } });
    await tx.companyContactLockItem.updateMany({ where: { lockId: lock.id, contactId: o.id }, data: { outcome: 'MERGED', mergedInto: mine.id, resolvedAt: now } });
    merged++;
  }
  return { moved: toMove.length, merged };
}
