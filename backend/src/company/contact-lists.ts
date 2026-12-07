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
