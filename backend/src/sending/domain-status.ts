// Phase 7C (K-D3): one mapping from a DNS check to the stored domain status, so backend and
// frontend use the same vocabulary.
//   VERIFIED  ownership challenge found with the current value
//   FAILED    a definite, fixable problem: the challenge is published with the wrong value
//   PENDING   nothing definite yet: record not added or not propagated
// An inconclusive lookup never changes the status (handled by the caller). Authentication
// record problems (SPF/DKIM/DMARC INVALID) are reported per record with an actionable message;
// they do not override ownership.
export type DomainFailure={code:string;record:'OWNERSHIP'|'SPF'|'DKIM'|'DMARC';message:string};
export function domainCheckOutcome(report:{owned:boolean;ownershipState?:string;spfStatus?:string;dkimStatus?:string;dmarcStatus?:string;spfNote?:string}){
  const failures:DomainFailure[]=[];
  if(report.ownershipState==='MISMATCH')failures.push({code:'OWNERSHIP_RECORD_MISMATCH',record:'OWNERSHIP',message:'The ownership TXT record has the wrong value. Replace it with the current value shown in setup, then check again.'});
  if(report.spfStatus==='INVALID')failures.push({code:'SPF_INVALID',record:'SPF',message:report.spfNote||'The SPF record is invalid. Keep exactly one SPF record and fix it, then check again.'});
  if(report.dkimStatus==='INVALID')failures.push({code:'DKIM_INVALID',record:'DKIM',message:'The DKIM key is malformed, too weak, revoked, or published more than once. Republish the exact value shown in setup.'});
  if(report.dmarcStatus==='INVALID')failures.push({code:'DMARC_INVALID',record:'DMARC',message:'The DMARC policy is malformed or duplicated. Keep one valid policy, for example "v=DMARC1; p=none".'});
  const status:'VERIFIED'|'FAILED'|'PENDING'=report.owned?'VERIFIED':report.ownershipState==='MISMATCH'?'FAILED':'PENDING';
  return {status,failures};
}
