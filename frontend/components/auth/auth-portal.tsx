'use client';
import { FormEvent,useEffect,useState } from 'react';
import { authApi as api, errorCode } from './auth-api';
import { PasswordField } from './password-field';
import { BrandLogo } from '../brand';
import { LegalLinks } from '../legal/legal-layout';
import { LEGAL_VERSION } from '../../lib/legal';
import { DOMAIN_SPLIT, marketingHomeHref } from '../../lib/site-hosts';
type Mode='login'|'signup'|'forgot'|'reset'|'verify';
/** One account email per address per minute (backend EMAIL_COOLDOWN_MS). */
const COOLDOWN_SECONDS=60;
/** Pause on a success message before moving to the sign-in page. */
export const REDIRECT_DELAY_MS=3000;
const LINK_PROBLEMS=new Set(['LINK_EXPIRED','LINK_REPLACED','LINK_INVALID']);
const BANNERS:Record<string,string>={verified:'Email verified successfully. You can now sign in.',reset:'Password updated. Sign in with your new password.'};

export function AuthPortal({mode='login',onAuthenticated}:{mode?:Mode;onAuthenticated?:(user:any)=>Promise<void>}){
  const [config,setConfig]=useState<{registrationMode:string;emailDeliveryAvailable:boolean}|null>(null);
  const [email,setEmail]=useState(''),[name,setName]=useState(''),[password,setPassword]=useState(''),[code,setCode]=useState(''),[token,setToken]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [confirmation,setConfirmation]=useState(''),[accepted,setAccepted]=useState(false);
  // What the last answer means for the screen: offer a resend, offer sign-in/reset for an existing account, or finish.
  const [problem,setProblem]=useState(''),[done,setDone]=useState(''),[redirecting,setRedirecting]=useState(false);
  const [cooldownUntil,setCooldownUntil]=useState(0),[now,setNow]=useState(()=>Date.now());
  // The link token is read from the URL fragment after the first render; until then nothing says it is missing.
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    api<any>('/auth/config').then(setConfig).catch(()=>setConfig({registrationMode:'closed',emailDeliveryAvailable:false}));
    if(mode==='reset'||mode==='verify'){const p=new URLSearchParams(window.location.hash.slice(1));setToken(p.get('token')||'');window.history.replaceState(null,'',window.location.pathname);}
    setReady(true);
    if(mode==='login'){const shown=new URLSearchParams(window.location.search).get('notice')||'';if(BANNERS[shown]){setNotice(BANNERS[shown]);window.history.replaceState(null,'',window.location.pathname);}}
    try{const theme=localStorage.getItem('campaignos-theme');if(theme)document.documentElement.dataset.theme=theme;}catch{}
  },[mode]);
  const cooling=cooldownUntil>now,secondsLeft=Math.max(0,Math.ceil((cooldownUntil-now)/1000));
  useEffect(()=>{if(!cooling)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[cooling]);
  function startCooldown(){const at=Date.now();setNow(at);setCooldownUntil(at+COOLDOWN_SECONDS*1000);}
  function goToSignIn(banner:string){setRedirecting(true);setTimeout(()=>window.location.assign('/auth/login?notice='+banner),REDIRECT_DELAY_MS);}

  const title={login:'Welcome back',signup:'Create your account',forgot:'Recover your account',reset:'Choose a new password',verify:'Verify your email'}[mode];
  async function submit(event:FormEvent){event.preventDefault();if(busy)return;setBusy(true);setError('');setNotice('');setProblem('');try{
    if(['signup','reset'].includes(mode)&&password!==confirmation)throw Error('Passwords must match.');
    if(mode==='signup'&&!accepted)throw Error('Accept the Terms of Service, Privacy Policy and Acceptable Use Policy to create an account.');
    const routes={login:'/auth/login',signup:'/auth/signup',forgot:'/auth/forgot-password',reset:'/auth/reset-password',verify:'/auth/verify-email'};
    const result=await api<any>(routes[mode],{method:'POST',body:JSON.stringify({email,name,password,code,...(mode==='reset'||mode==='verify'?{token}:{}),...(mode==='signup'?{acceptTerms:accepted,legalVersion:LEGAL_VERSION}:{})})});
    setPassword('');setConfirmation('');setCode('');
    if(mode==='login'){if(onAuthenticated)await onAuthenticated(result.user);else window.location.assign('/');return;}
    setNotice(result.message);
    if(mode==='reset'||mode==='verify')setToken('');
    if(mode==='signup'){setDone('CREATED');startCooldown();}
    if(mode==='forgot')startCooldown();
    if(mode==='verify'){setDone(result.status||'VERIFIED');if(result.status!=='ALREADY_VERIFIED')goToSignIn('verified');}
    if(mode==='reset'){setDone('PASSWORD_RESET');goToSignIn('reset');}
  }catch(reason){
    const kind=errorCode(reason)||'';setProblem(kind);
    if(kind==='EMAIL_COOLDOWN')startCooldown();
    if(LINK_PROBLEMS.has(kind))setToken('');
    setError(reason instanceof Error?reason.message:'Unable to complete this request.');
  }finally{setBusy(false);}}
  async function resend(){if(busy||cooling)return;setBusy(true);setError('');setNotice('');try{
    const result=await api<any>('/auth/resend-verification',{method:'POST',body:JSON.stringify({email})});
    setNotice(result.message);if(result.status==='ALREADY_VERIFIED'){setDone('ALREADY_VERIFIED');setProblem('');}else startCooldown();
  }catch(reason){if(errorCode(reason)==='EMAIL_COOLDOWN')startCooldown();setError(reason instanceof Error?reason.message:'Unable to resend.');}finally{setBusy(false);}}

  const registrationClosed=mode==='signup'&&config?.registrationMode==='closed';
  const registrationUnavailable=mode==='signup'&&(!config||registrationClosed||!config.emailDeliveryAvailable);
  const linkProblem=mode==='verify'&&(LINK_PROBLEMS.has(problem)||ready&&!token&&!done&&!notice);
  // The verification page has no email field of its own: it asks for one only when a new link is needed.
  const showForm=!(done&&mode!=='login')&&!linkProblem&&!(mode==='forgot'&&notice);
  const offerResend=['login','signup'].includes(mode)&&done!=='ALREADY_VERIFIED'&&problem!=='ACCOUNT_EXISTS'||linkProblem;
  const description=mode==='forgot'?'We will send a recovery link if your account is eligible.':mode==='reset'?'Recovery links expire after 30 minutes and work once.':mode==='verify'?'Confirm this request to verify your email. Opening the link alone makes no changes.':mode==='signup'?'Verify your email before signing in.':'Sign in to your EmailGenZ workspace.';
  return <main className="auth-screen"><a className="auth-brand" href={DOMAIN_SPLIT?marketingHomeHref():'/'}><BrandLogo variant="full" size="lg"/></a><section className="auth-card auth-security-card" aria-labelledby="auth-title"><p className="eyebrow">YOUR ACCOUNT, PROTECTED</p><h1 id="auth-title">{title}</h1><p className="muted">{description}</p>
    {registrationUnavailable?<p className="auth-status" role="status">{!config?'Checking registration availability…':registrationClosed?'Public registration is currently unavailable.':'Account registration is unavailable while email delivery is offline. Please try again later.'}</p>:showForm&&<form className="form-stack" onSubmit={submit} aria-busy={busy}>
      {mode==='signup'&&<label>Your name<input value={name} onChange={e=>setName(e.target.value)} maxLength={100} autoComplete="name"/></label>}
      {['login','signup','forgot'].includes(mode)&&<label>Email address<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} autoComplete="email"/></label>}
      {['login','signup','reset'].includes(mode)&&<PasswordField label={mode==='reset'?'New password':'Password'} value={password} onChange={setPassword} minLength={mode==='login'?1:12} autoComplete={mode==='login'?'current-password':'new-password'} description={mode==='login'?undefined:'Use 12–128 characters. Spaces are supported.'}/>}
      {['signup','reset'].includes(mode)&&<PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" minLength={12}/>}
      {mode==='signup'&&<label className="auth-terms"><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/><span>I agree to the <a href="/legal/terms" target="_blank" rel="noopener">Terms of Service</a>, <a href="/legal/acceptable-use" target="_blank" rel="noopener">Acceptable Use Policy</a> and <a href="/legal/refunds" target="_blank" rel="noopener">Refund &amp; Cancellation Policy</a>, and I have read the <a href="/legal/privacy" target="_blank" rel="noopener">Privacy Policy</a> and <a href="/legal/cookies" target="_blank" rel="noopener">Cookie Policy</a>.</span></label>}
      {['login','reset'].includes(mode)&&<label>Authenticator or recovery code <small>(if enabled)</small><input value={code} onChange={e=>setCode(e.target.value)} autoComplete="one-time-code" maxLength={64} spellCheck={false}/></label>}
      {mode==='reset'&&!token&&!notice&&<p className="auth-status">This link is missing or has already been used. Request a new link.</p>}
      <button className="button button-primary button-wide" disabled={busy||mode==='reset'&&!token||mode==='verify'&&!token||mode==='signup'&&!config||mode==='forgot'&&cooling}>{busy?'Please wait…':{login:'Sign in',signup:'Create account',forgot:'Send recovery link',reset:'Update password',verify:'Confirm email verification'}[mode]}</button>
    </form>}
    {error&&<p className="form-error" role="alert">{error}</p>}{notice&&<p className="auth-status" role="status">{notice}{redirecting&&<> Taking you to sign in…</>}</p>}
    {mode==='verify'&&ready&&!token&&!done&&!notice&&!problem&&<p className="auth-status" role="status">This verification link is missing its code or has already been opened. Open the link from your most recent email, or request a new one below.</p>}
    {problem==='ACCOUNT_EXISTS'&&<div className="auth-actions"><a className="button button-primary" href="/auth/login">Sign in</a><a className="button button-secondary" href="/auth/forgot-password">Forgot password?</a></div>}
    {mode!=='login'&&['ALREADY_VERIFIED','VERIFIED','PASSWORD_RESET'].includes(done)&&<div className="auth-actions"><a className="button button-primary" href="/auth/login">Sign in</a></div>}
    {offerResend&&<div className="auth-resend form-stack">
      {linkProblem&&<label>Email address<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} autoComplete="email"/></label>}
      <button type="button" className="text-button" disabled={busy||!email||cooling} onClick={()=>void resend()}>Resend verification email</button>
      {cooling&&<span className="auth-cooldown muted" aria-live="polite">You can request another email in {secondsLeft}s.</span>}
    </div>}
    {mode==='forgot'&&cooling&&notice&&<p className="auth-cooldown muted" aria-live="polite">Didn’t get it? You can request another link in {secondsLeft}s.</p>}
    {mode==='forgot'&&!cooling&&notice&&<button type="button" className="text-button" onClick={()=>setNotice('')}>Send another recovery link</button>}
    <nav className="auth-links" aria-label="Account access">{mode==='login'?<><a href="/auth/forgot-password">Forgot password?</a>{config?.registrationMode&&config.registrationMode!=='closed'?<a href="/auth/signup">Create an account</a>:<span>Public registration is currently unavailable.</span>}</>:<a href="/auth/login">Back to sign in</a>}</nav>
    {config&&!config.emailDeliveryAvailable&&!['login','signup'].includes(mode)&&<p className="muted">Account email delivery is currently unavailable. Contact your service administrator.</p>}
    <p className="auth-password-note">Use your EmailGenZ password to sign in. Your Gmail password isn't needed.</p>
  </section><p className="auth-footnote">EmailGenZ account access · Recovery links and codes are private.</p><LegalLinks className="legal-links auth-legal"/></main>;
}
