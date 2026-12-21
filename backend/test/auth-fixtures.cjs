// Explicit signup -> captured verification -> login for existing milestone test fixtures.
// This helper never changes persistent configuration or delivers email externally.
async function register(app,good,actor,body){
  const {TransactionalEmail}=require('../dist/auth/transactional-email');
  Object.assign(process.env,{NODE_ENV:'test',AUTH_REGISTRATION_MODE:'open',AUTH_EMAIL_MODE:'capture',AUTH_EMAIL_CAPTURE_ENABLED:'true',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:process.env.AUTH_EMAIL_KEYS||JSON.stringify({qa:require('node:crypto').randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:process.env.AUTH_EMAIL_ACTIVE_KEY_ID||'qa',VERIFY_SMTP_ENABLED:'false'});
  const mail=app.get(TransactionalEmail);mail.onModuleDestroy();const start=mail.captures.length;
  await good(actor,'/auth/signup','POST',{...body,acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION});
  let token;for(let i=0;i<20;i++){await mail.tick();const item=mail.captures.slice(start).find(x=>x.to===body.email&&x.text.includes('/auth/verify-email'));if(item){token=item.text.match(/#token=([A-Za-z0-9_-]{43})/)[1];break;}}
  if(!token)throw Error('Fixture verification email was not captured');
  await good(actor,'/auth/verify-email','POST',{token});
  return good(actor,'/auth/login','POST',body);
}
module.exports={register};
