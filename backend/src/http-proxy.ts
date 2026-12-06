// Proxy trust for client addresses (req.ip), used by every network rate limit (auth, unsubscribe,
// sender confirmation, provider webhooks). AUTH_TRUST_PROXY_HOPS is the number of reverse proxies in
// front of the API whose X-Forwarded-For entries may be trusted: 0 (default) ignores the header
// entirely and uses the socket address; 1 or 2 take the address that many hops from the right.
// Entries a client adds further left are never used, so a spoofed X-Forwarded-For cannot choose its
// own rate-limit key. The value must match the real ingress path (for example Railway's edge, or
// Vercel's rewrite plus Railway's edge); it is not guessed here. Shared by main.ts and the tests so
// both use exactly this configuration.
export function proxyHops(env:NodeJS.ProcessEnv=process.env){
  const hops=Number(env.AUTH_TRUST_PROXY_HOPS||0);
  if(!Number.isInteger(hops)||hops<0||hops>2)throw Object.assign(new Error('Invalid startup configuration'),{code:'CONFIG_PROXY_HOPS'});
  return hops;
}
export function configureProxyTrust(express:{set:(name:string,value:unknown)=>unknown},env:NodeJS.ProcessEnv=process.env){
  const hops=proxyHops(env);express.set('trust proxy',hops||false);return hops;
}
