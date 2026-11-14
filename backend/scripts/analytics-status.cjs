// Read-only local health. Never logs DATABASE_URL, credentials or recipient data.
const path=require('node:path');
process.loadEnvFile(path.join(__dirname,'../.env'));
const {PrismaClient}=require('@prisma/client'),db=new PrismaClient();
(async()=>{try{const health=await db.$queryRaw`SELECT 1 AS healthy,pg_database_size(current_database())::text AS database_bytes`;
const [pending,recipients,events]=await Promise.all([db.analyticsOutbox.count(),db.campaignRecipient.count(),db.deliveryEvent.count()]);
console.log(JSON.stringify({database:health[0],pendingAnalytics:pending,retainedRecipients:recipients,retainedProviderEvents:events},null,2));
}finally{await db.$disconnect();}})().catch(()=>{console.error('Analytics health unavailable; check database storage and connectivity.');process.exitCode=1;});
