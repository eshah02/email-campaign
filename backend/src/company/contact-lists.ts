// Shared helpers for company contacts and lists. No service imports here (avoids circular module loading).

/** Hard ceiling on contacts per person, whatever the company setting says. */
export const PERSON_CONTACT_CAP = 50_000;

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
  // Phase C (O2): the heir's contact lock, taken last (members -> list names -> contacts), so a contact add by
  // the heir waits for the transfer instead of racing it.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:' + workspaceId + ':' + to}))`;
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
    // A job that finished preparing has a fixed recipient list from before the move: leave it alone.
    if (await tx.campaignSendJob.count({ where: { workspaceId, campaignId: c.id, state: { in: ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'] }, preparedAt: { not: null } } })) continue;
    await tx.campaignSendJob.updateMany({ where: { workspaceId, campaignId: c.id, state: { in: ['PREPARING', 'PAUSED'] }, preparedAt: null }, data: { state: 'CANCELLED', reason: 'AUDIENCE_REASSIGNED', completedAt: now } });
    await tx.campaignApproval.updateMany({ where: { workspaceId, campaignId: c.id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } });
    await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: c.id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } });
    await tx.campaign.update({ where: { id: c.id }, data: { status: 'DRAFT', scheduledAt: null, approvedAt: null, approvedBy: null } });
    cancelled.push({ campaignId: c.id, name: c.name, ownerUserId: c.ownerUserId, status: c.status });
  }
  return { contacts, campaigns, lists: moving.length, renamed, cancelled };
}
