// Company activity feed: plain-language sentences built from company audit events. Only company.*
// actions are shown (the engine's own technical events stay in the full audit log, A6).
type Names = { person: (userId: unknown) => string; address: (senderId: unknown) => string };
type Event = { action: string; actorUserId: string | null; metadata: any };

const count = (n: unknown) => n === 1 ? '1 contact' : `${typeof n === 'number' ? n.toLocaleString('en-US') : 'some'} contacts`;
const campaign = (m: any) => typeof m?.campaignName === 'string' && m.campaignName ? `the campaign “${m.campaignName}”` : 'a campaign';
// Older records say EMPLOYEE (the pre-Phase C name for a Campaign Manager).
const role = (r: unknown) => ({ OWNER: 'the owner', ADMIN: 'an admin', CAMPAIGN_MANAGER: 'a campaign manager', EMPLOYEE: 'a campaign manager', EDITOR: 'an editor', ANALYST: 'an analyst' } as Record<string, string>)[String(r)] || 'a member';
const FIELD_NAMES: Record<string, string> = { name: 'the name', subject: 'the subject', preheader: 'the preview text', senderName: 'the sender name', replyTo: 'the reply-to address', senderAddressId: 'the sender address', segmentId: 'the recipient list', content: 'the message' };
const fieldList = (f: unknown) => { const l = Array.isArray(f) ? f.map(k => FIELD_NAMES[k] ?? 'a setting') : []; return l.length ? (l.length === 1 ? l[0] : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`) : 'the settings'; };
const date = (iso: unknown) => typeof iso === 'string' ? new Date(iso).toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) : 'a later date';

export const ACTIVITY_TEXT: Record<string, (actor: string, m: any, n: Names) => string> = {
  'company.created': a => `${a} created the company.`,
  'company.purchase.started': a => `${a} started buying a Company plan for this company.`,
  'company.profile.updated': a => `${a} updated the company details.`,
  'company.preview.granted': (_a, m) => `EmailGenZ gave the company early access until ${date(m?.expiresAt)}.`,
  'company.preview.revoked': () => 'EmailGenZ ended the company’s early access.',
  'company.domain.added': (a, m) => `${a} added the domain ${m?.domain ?? ''}.`.replace(' .', '.'),
  'company.domain.checked': (a, m) => `${a} checked the domain ${m?.domain ?? ''}.`.replace(' .', '.'),
  'company.domain.disconnected': (a, m) => `${a} disconnected the domain ${m?.domain ?? ''}.`.replace(' .', '.'),
  'company.domain.reconnected': (a, m) => `${a} reconnected the domain ${m?.domain ?? ''}.`.replace(' .', '.'),
  'company.sending.allowed': a => `${a} allowed company sending.`,
  'company.address.created': (a, m) => `${a} created the address ${m?.email ?? ''}.`.replace(' .', '.'),
  'company.address.confirmation_sent': (a, m, n) => `${a} sent a confirmation email to ${n.address(m?.senderId)}.`,
  'company.address.staff_confirmed': (_a, m, n) => `EmailGenZ staff confirmed ${n.address(m?.senderId)} for testing, without a confirmation email.`,
  'company.address.assigned': (a, m, n) => `${a} gave ${n.person(m?.userId)} access to ${n.address(m?.senderId)}.`,
  'company.address.unassigned': (a, m, n) => `${a} removed ${n.person(m?.userId)}’s access to ${n.address(m?.senderId)}.`,
  'company.address.disabled': (a, m, n) => `${a} turned off ${n.address(m?.senderId)}.`,
  'company.address.enabled': (a, m, n) => `${a} turned on ${n.address(m?.senderId)}.`,
  'company.employee.invited': (a, m) => `${a} invited someone to join as ${role(m?.role)}.`,
  'company.employee.invitation_cancelled': a => `${a} cancelled an invitation.`,
  'company.employee.joined': (a, m) => `${a} joined the company as ${role(m?.role)}.`,
  'company.employee.addresses_applied': (a, m) => m?.skipped ? `${a} received ${m?.granted ?? 0} address(es) from their invitation; ${m.skipped} could no longer be given.` : `${a} received ${m?.granted ?? 0} address(es) from their invitation.`,
  'company.employee.permissions_changed': (a, m, n) => `${a} changed ${n.person(m?.userId)}’s sending permissions.`,
  'company.employee.role_changed': (a, m, n) => `${a} made ${n.person(m?.userId)} ${role(m?.to)}.`,
  'company.employee.suspended': (a, m, n) => `${a} suspended ${n.person(m?.userId)}.`,
  'company.employee.reactivated': (a, m, n) => `${a} reactivated ${n.person(m?.userId)}.`,
  'company.employee.removed': (a, m, n) => m?.lockId ? `${a} removed ${n.person(m?.userId)} and moved their campaigns to ${n.person(m?.reassignedTo)}. Their private contacts were locked.` : `${a} removed ${n.person(m?.userId)} and moved their campaigns, lists and contacts to ${n.person(m?.reassignedTo)}.`,
  'company.contacts.locked': (a, m, n) => `${a} removed ${n.person(m?.userId)}, so ${count(m?.contacts)} of theirs ${m?.contacts === 1 ? 'was' : 'were'} locked. Nobody can see or use them until the owner releases them.`,
  'company.contacts.lock_released': (a, m, n) => `${a} released the locked contacts of ${n.person(m?.userId)} to ${n.person(m?.releasedTo)} (${count(m?.contacts)} moved).`,
  'company.contacts.lock_duplicates_resolved': (a, m, n) => `${a} dealt with the addresses ${n.person(m?.releasedTo)} already had from the locked contacts of ${n.person(m?.userId)}: ${count(m?.moved)} moved, ${Number(m?.merged) || 0} joined their own contacts.`,
  'company.policy.updated': a => `${a} changed the company sending rules.`,
  'company.campaign.created': a => `${a} started a new campaign.`,
  'company.campaign.updated': (a, m, n) => `${a} changed ${fieldList(m?.fields)} of ${m?.ownerUserId ? `${n.person(m.ownerUserId)}’s campaign` : campaign(m)}${m?.ownerUserId && m?.campaignName ? ` “${m.campaignName}”` : ''}.`,
  'company.campaign.visibility_changed': (a, m) => m?.visibility === 'COMPANY' ? `${a} shared a campaign with the whole company.` : `${a} made a campaign private.`,
  'company.campaign.collaborator_added': (a, m, n) => `${a} added ${n.person(m?.userId)} to a campaign.`,
  'company.campaign.collaborator_removed': (a, m, n) => `${a} removed ${n.person(m?.userId)} from a campaign.`,
  'company.campaign.request_approval': (a, m) => `${a} asked for approval of ${campaign(m)}.`,
  'company.campaign.approve': (a, m) => `${a} approved ${campaign(m)}.`,
  'company.campaign.approval_cancelled': (a, m, n) => m?.reason === 'contacts_locked' ? `${a} removed ${n.person(m?.fromUserId)}, whose private contacts were locked, so ${campaign(m)} was stopped. Choose another recipient list before sending it.` : `${a} moved contacts to ${n.person(m?.toUserId)}, so the approval of ${campaign(m)} was cancelled. It must be checked and approved again.`,
  'company.campaign.reject': (a, m) => `${a} asked for changes to ${campaign(m)}.`,
  'company.campaign.schedule': (a, m) => `${a} scheduled ${campaign(m)}.`,
  'company.campaign.unschedule': (a, m) => `${a} removed the schedule from ${campaign(m)}.`,
  'company.campaign.send': (a, m) => `${a} sent ${campaign(m)}.`,
  'company.campaign.pause': (a, m) => `${a} paused ${campaign(m)}.`,
  'company.campaign.resume': (a, m) => `${a} resumed ${campaign(m)}.`,
  'company.campaign.cancel': (a, m) => `${a} cancelled ${campaign(m)}.`,
  'company.campaign.deleted': (a, m) => `${a} deleted ${campaign(m)}.`,
  'company.report.exported': (a, m) => `${a} downloaded ${m?.type === 'people' ? 'the per-person report' : m?.type === 'campaign' ? 'a campaign report' : 'the campaign report'} as a CSV file.`,
  'company.list.created': (a, m) => m?.name ? `${a} created the recipient list “${m.name}”.` : `${a} created a recipient list.`,
  'company.list.contacts_added': (a, m) => `${a} added ${count(m?.count)} to ${m?.name ? `the recipient list “${m.name}”` : 'a recipient list'}.`,
  'company.list.contacts_removed': (a, m) => `${a} removed ${count(m?.count)} from ${m?.name ? `the recipient list “${m.name}”` : 'a recipient list'}.`,
  'company.contact.added': a => `${a} added a contact.`,
  'company.contact.updated': a => `${a} edited a contact’s name.`,
  'company.contacts.sharing_changed': (a, m) => m?.shared ? `${a} let the company owner and administrators view their contacts (view only).` : `${a} stopped sharing their contacts.`,
  'company.contacts.campaign_use_granted': (a, m, n) => `${a} let ${n.person(m?.userId)} send their campaigns to one of their recipient lists.`,
  'company.contacts.campaign_use_revoked': (a, m, n) => `${a} withdrew ${n.person(m?.userId)}’s permission to send to one of their recipient lists.`,
  'company.contact.private_viewed': (a, m, n) => m?.allMembers ? `${a} looked at the contacts of everyone who shares them.` : m?.lists ? `${a} looked at the shared recipient lists of ${n.person(m?.userId)}.` : `${a} looked at the shared contacts of ${n.person(m?.userId)}.`,
  'company.contact.removed': a => `${a} deleted a contact.`,
  'company.contact.imported': (a, m) => `${a} imported a file and added ${count(m?.added)}.`,
  'company.suppression.added': a => `${a} added an address to the company do-not-email list.`,
  'company.suppression.removed': a => `${a} took an address off the company do-not-email list.`,
  'company.list.visibility_changed': (a, m) => m?.visibility === 'COMPANY' ? `${a} shared a recipient list with the whole company.` : `${a} made a recipient list private.`,
};

export function describe(event: Event, names: Names) {
  const text = ACTIVITY_TEXT[event.action];
  if (!text) return null;
  const actor = event.metadata?.platformAdministrator ? 'EmailGenZ' : names.person(event.actorUserId);
  return text(actor, event.metadata || {}, names);
}

export async function activityFeed(db: any, workspaceId: string, take = 100) {
  const events = await db.auditEvent.findMany({ where: { workspaceId, action: { in: Object.keys(ACTIVITY_TEXT) } }, orderBy: { createdAt: 'desc' }, take: Math.min(take, 200) });
  const userIds = [...new Set(events.flatMap((e: any) => [e.actorUserId, e.metadata?.userId, e.metadata?.reassignedTo].filter((x: unknown) => typeof x === 'string')))];
  const senderIds = [...new Set(events.map((e: any) => e.metadata?.senderId).filter((x: unknown) => typeof x === 'string'))];
  const [users, senders] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, displayName: true } }),
    db.senderAddress.findMany({ where: { workspaceId, id: { in: senderIds } }, select: { id: true, email: true } }),
  ]);
  const names: Names = {
    person: id => { const u = users.find((x: any) => x.id === id); return u ? (u.displayName || u.email) : 'A former member'; },
    address: id => senders.find((x: any) => x.id === id)?.email || 'a removed address',
  };
  return events.map((e: any) => ({ id: e.id, at: e.createdAt, action: e.action, text: describe(e, names) })).filter((e: any) => e.text);
}
