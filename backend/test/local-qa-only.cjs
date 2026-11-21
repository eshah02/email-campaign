const path=require('node:path');
if(process.env.AUTH_QA_SCHEMA_MIGRATIONS_APPROVED!=='true')throw Error('Separate approval required: this integration suite creates a QA schema and applies pending migrations');
if(process.env.CAMPAIGNOS_DISPOSABLE_QA==='true')require('./disposable-postgres-guard.cjs').verify();
else process.loadEnvFile(path.join(__dirname,'../.env'));
process.env.VERIFY_SMTP_ENABLED='false';
const target=new URL(process.env.DATABASE_URL);
if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname)||target.searchParams.get('schema')&&target.searchParams.get('schema')!=='public')throw Error('Integration tests require an explicitly local database and a new QA schema');
// An explicit test-only option permits mocked dispatch policy cases. Never changes .env or application schemas.
if(process.env.CAMPAIGNOS_QA_SIMULATION==='true')process.env.CAMPAIGN_SENDING_SUSPENDED='false';
