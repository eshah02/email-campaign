// Operator-reviewed retention only. Dry-run by default. Never run as app startup.
const {PrismaClient}=require('@prisma/client');
async function main(){
  const apply=process.argv.includes('--apply-reviewed');
  if(apply&&process.env.AUTH_RETENTION_DELETE_APPROVED!=='true')throw Error('Separate retention deletion approval is required');
  if(!process.env.DATABASE_URL)throw Error('Provide the reviewed database configuration privately');
  const days=Number(process.env.AUTH_SECURITY_RETENTION_DAYS||90);
  if(!Number.isInteger(days)||days<30||days>365)throw Error('Retention days must be 30..365');
  const db=new PrismaClient(),cutoff=new Date(Date.now()-days*86400000);
  try{
    const where={createdAt:{lt:cutoff}};
    const eligible=await db.authSecurityEvent.count({where});
    console.log(JSON.stringify({dryRun:!apply,retentionDays:days,eligibleSecurityEvents:eligible}));
    // No users, sessions, tokens, password history, campaign data or mail removed.
    // Operator must retain required incident evidence/legal holds before approval.
    if(apply)console.log(JSON.stringify({removed:(await db.authSecurityEvent.deleteMany({where})).count}));
  }finally{await db.$disconnect();}
}
main().catch(()=>{console.error('AUTH_RETENTION_STOPPED: verify approval, configuration and database health privately');process.exitCode=1;});
