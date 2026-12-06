import { fail } from './security';
// Phase 7C (K-D2): unverified domain reservations expire. Until a domain is verified, the
// workspace that added it holds it for DOMAIN_RESERVATION_DAYS (default 7, 1-30). After that,
// another workspace may claim it. Only dependencies that need a verified domain (sender
// identities, Google Postmaster connections and their reputation data) or that hold provider-side
// state (a managed provider binding) keep a lapsed reservation; those need support. Anything a
// holder can create without verifying the domain (relay allowed-domain entries, DNS health
// snapshots) cannot pin it: on release those relay entries are removed and the diagnostics are
// deleted. A verified domain never expires (reservationExpiresAt is cleared on verification).
export function reservationDays(env:NodeJS.ProcessEnv=process.env){const n=Number(env.DOMAIN_RESERVATION_DAYS);return Number.isInteger(n)&&n>=1&&n<=30?n:7;}
export const reservationExpiry=(now=Date.now(),env:NodeJS.ProcessEnv=process.env)=>new Date(now+reservationDays(env)*86400000);
export const reservationLapsed=(d:{status:string;dnsVerifiedAt:Date|null;reservationExpiresAt:Date|null},now=Date.now())=>
  d.status!=='VERIFIED'&&!d.dnsVerifiedAt&&!!d.reservationExpiresAt&&d.reservationExpiresAt.getTime()<=now;
export const UNAVAILABLE_MESSAGE='This domain is unavailable. Contact support if you own it.';

/** Releases another workspace's lapsed reservation of `domain` so `claimant` can add it.
 *  Returns true if released, false if there is nothing to release (no row, or already the
 *  claimant's). Throws 409 when the domain is held (unexpired, verified or with setup). */
export async function releaseLapsedReservation(db:any,domain:string,claimant:string):Promise<boolean>{
  let refused=null as Record<string,unknown>|null;
  const released=await db.$transaction(async(tx:any)=>{
    const [row]=await tx.$queryRaw`SELECT id FROM "SendingDomain" WHERE domain=${domain} FOR UPDATE`;if(!row)return false;
    const d=await tx.sendingDomain.findUnique({where:{id:row.id}});if(!d||d.workspaceId===claimant)return false;
    if(!reservationLapsed(d))fail(UNAVAILABLE_MESSAGE,409);
    // H1: only verified-domain or provider-side dependencies hold a lapsed reservation.
    const [senders,binding,reputation,postmaster]=await Promise.all([
      tx.senderAddress.count({where:{sendingDomainId:d.id}}),tx.managedSendingDomain.count({where:{OR:[{domain},{sendingDomainId:d.id}]}}),
      tx.reputationSnapshot.count({where:{domainId:d.id}}),tx.postmasterConnection.count({where:{domainId:d.id}})]);
    // L8: the same neutral message as an unexpired reservation, so a workspace cannot learn another
    // workspace's setup progress. Final review: the specific cause is recorded for support in the
    // platform audit log after this transaction ends (never in the holder's workspace log, which a
    // claimant could otherwise fill, and never while the row lock is held).
    if(senders||binding||reputation||postmaster){refused={domainId:d.id,holderWorkspaceId:d.workspaceId,claimantWorkspaceId:claimant,cause:'SETUP_STARTED',senders,binding,reputation,postmaster};return false;}
    // Unverified-only artefacts never block: drop the domain from relay allow-lists (the relay's
    // version is unchanged, so its other domains and in-flight submissions are unaffected) and
    // delete DNS health snapshots, which reference the domain row without cascading.
    const relays=await tx.smtpRelayConnection.findMany({where:{workspaceId:d.workspaceId,allowedDomains:{has:domain}},select:{id:true,allowedDomains:true}});
    for(const relay of relays)await tx.smtpRelayConnection.update({where:{id:relay.id},data:{allowedDomains:relay.allowedDomains.filter((x:string)=>x!==domain)}});
    const snapshots=await tx.domainHealthSnapshot.deleteMany({where:{domainId:d.id}});
    await tx.sendingDomain.delete({where:{id:d.id}});
    // The previous holder's audit log records the release without naming the claimant.
    await tx.auditEvent.create({data:{workspaceId:d.workspaceId,action:'sending.domain-reservation-released',metadata:{domain,domainId:d.id,reservedAt:d.createdAt,expiredAt:d.reservationExpiresAt,reason:'UNVERIFIED_RESERVATION_EXPIRED',relayEntriesRemoved:relays.length,healthSnapshotsDeleted:snapshots.count}}});
    return true;
  },{isolationLevel:'Serializable',timeout:10000});
  if(refused){await db.platformAuditEvent.create({data:{action:'sending.domain-reservation-claim-refused',metadata:refused}}).catch(()=>undefined);fail(UNAVAILABLE_MESSAGE,409);}
  return released;
}
