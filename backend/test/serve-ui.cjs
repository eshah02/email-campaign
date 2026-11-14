const path=require('node:path');
process.loadEnvFile(path.join(__dirname,'../.env'));
if(!/^campaignos_test_\d+$/.test(process.env.TEST_SCHEMA||''))throw new Error('TEST_SCHEMA must name an isolated integration test schema');
const url=new URL(process.env.DATABASE_URL);url.searchParams.set('schema',process.env.TEST_SCHEMA);process.env.DATABASE_URL=url.toString();process.env.PORT='4011';
// Test server only: keep configuration untouched and use an ephemeral test
// session key if the operator's current key fails normal startup validation.
if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)process.env.JWT_SECRET=require('node:crypto').randomBytes(48).toString('hex');
require('../dist/main');
