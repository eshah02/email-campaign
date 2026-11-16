const path=require('node:path');
process.loadEnvFile(path.join(__dirname,'../.env'));
const target=new URL(process.env.DATABASE_URL);
if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname)||target.searchParams.get('schema')&&target.searchParams.get('schema')!=='public')throw Error('Integration tests require an explicitly local database and a new QA schema');
// An explicit test-only option permits mocked dispatch policy cases. Never changes .env or application schemas.
if(process.env.CAMPAIGNOS_QA_SIMULATION==='true')process.env.CAMPAIGN_SENDING_SUSPENDED='false';
