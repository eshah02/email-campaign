// Read-only storage verification; never prints connection credentials.
const path=require('node:path');process.loadEnvFile(path.join(__dirname,'../.env'));
const {PrismaClient}=require('@prisma/client');const db=new PrismaClient();
(async()=>{try{const rows=await db.$queryRaw`SELECT 1 AS healthy,current_setting('data_directory') AS data_directory,current_setting('TimeZone') AS timezone,NOW()::text AS database_now,(NOW() AT TIME ZONE 'UTC')::text AS utc_now,pg_database_size(current_database())::text AS database_bytes`;console.log(JSON.stringify(rows,null,2));}finally{await db.$disconnect();}})().catch(()=>{console.error('Database health check failed; connection details withheld.');process.exitCode=1;});
