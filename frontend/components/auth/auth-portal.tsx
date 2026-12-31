'use client';
import { FormEvent,useEffect,useState } from 'react';
import { authApi as api } from './auth-api';
import { PasswordField } from './password-field';
import { BrandLogo } from '../brand';
import { LegalLinks } from '../legal/legal-layout';
import { LEGAL_VERSION } from '../../lib/legal';
import { DOMAIN_SPLIT, marketingHomeHref } from '../../lib/site-hosts';
type Mode='login'|'signup'|'forgot'|'reset'|'verify';
export function AuthPortal({mode='login',onAuthenticated}:{mode?:Mode;onAuthenticated?:(user:any)=>Promise<void>}){
  const [config,setConfig]=useState<{registrationMode:string;emailDeliveryAvailable:boolean}|null>(null);
  const [email,setEmail]=useState(''),[name,setName]=useState(''),[password,setPassword]=useState(''),[code,setCode]=useState(''),[token,setToken]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [confirmation,setConfirmation]=useState(''),[accepted,setAccepted]=useState(false);
  useEffect(()=>{api<any>('/auth/config').then(setConfig).catch(()=>setConfig({registrationMode:'closed',emailDeliveryAvailable:false}));if(mode==='reset'||mode==='verify'){const p=new URLSearchParams(window.location.hash.slice(1));setToken(p.get('token')||'');window.history.replaceState(null,'',window.location.pathname);}try{const theme=localStorage.getItem('campaignos-theme');if(theme)document.documentElement.dataset.theme=theme;}catch{}},[mode]);
  const title={login:'Welcome back',signup:'Create your account',forgot:'Recover your account',reset:'Choose a new password',verify:'Verify your email'}[mode];
  async function submit(event:FormEvent){event.preventDefault();if(busy)return;setBusy(true);setError('');setNotice('');try{
    if(['signup','reset'].includes(mode)&&password!==confirmation)throw Error('Passwords must match.');
    if(mode==='signup'&&!accepted)throw Error('Accept the Terms of Service, Privacy Policy and Acceptable Use Policy to create an account.');
    const routes={login:'/auth/login',signup:'/auth/signup',forgot:'/auth/forgot-password',reset:'/auth/reset-password',verify:'/auth/verify-email'};
    const result=await api<any>(routes[mode],{method:'POST',body:JSON.stringify({email,name,password,code,...(mode==='reset'||mode==='verify'?{token}:{}),...(mode==='signup'?{acceptTerms:accepted,legalVersion:LEGAL_VERSION}:{})})});
    setPassword('');setConfirmation('');setCode('');
    if(mode==='login'){if(onAuthenticated)await onAuthenticated(result.user);else window.location.assign('/');}
    else{setNotice(result.message);if(mode==='reset'||mode==='verify')setToken('');}
  }catch(reason){setError(reason instanceof Error?reason.message:'Unable to complete this request.');}finally{setBusy(false);}}
  async function resend(){setBusy(true);setError('');try{const result=await api<any>('/auth/resend-verification',{method:'POST',body:JSON.stringify({email})});setNotice(result.message);}catch(reason){setError(reason instanceof Error?reason.message:'Unable to resend.');}finally{setBusy(false);}}
  const registrationClosed=mode==='signup'&&config?.registrationMode==='closed';
  const registrationUnavailable=mode==='signup'&&(!config||registrationClosed||!config.emailDeliveryAvailable);
  return <main className="auth-screen"><a className="auth-brand" href={DOMAIN_SPLIT?marketingHomeHref():'/'}><BrandLogo variant="full" size="lg"/></a><section className="auth-card auth-security-card" aria-labelledby="auth-title"><p className="eyebrow">YOUR ACCOUNT, PROTECTED</p><h1 id="auth-title">{title}</h1><p className="muted">{mode==='forgot'?'We will send a recovery link if your account is eligible.':mode==='reset'?'Recovery links expire after 30 minutes and work once.':mode==='verify'?'Confirm this request to verify your email. Opening the link alone makes no changes.':mode==='signup'?'Verify your email before signing in.':'Sign in to your EmailGenZ workspace.'}</p>
    {registrationUnavailable?<p className="auth-status" role="status">{!config?'Checking registration availability…':registrationClosed?'Public registration is currently unavailable.':'Account registration is unavailable while email delivery is offline. Please try again later.'}</p>:<form className="form-stack" onSubmit={submit}>
      {mode==='signup'&&<label>Your name<input value={name} onChange={e=>setName(e.target.value)} maxLength={100} autoComplete="name"/></label>}
      {['login','signup','forgot'].includes(mode)&&<label>Email address<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} autoComplete="email"/></label>}
      {['login','signup','reset'].includes(mode)&&<PasswordField label={mode==='reset'?'New password':'Password'} value={password} onChange={setPassword} minLength={mode==='login'?1:12} autoComplete={mode==='login'?'current-password':'new-password'} description={mode==='login'?undefined:'Use 12–128 characters. Spaces are supported.'}/>}
      {['signup','reset'].includes(mode)&&<PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" minLength={12}/>}
      {mode==='signup'&&<label className="auth-terms"><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/><span>I agree to the <a href="/legal/terms" target="_blank" rel="noopener">Terms of Service</a>, <a href="/legal/acceptable-use" target="_blank" rel="noopener">Acceptable Use Policy</a> and <a href="/legal/refunds" target="_blank" rel="noopener">Refund &amp; Cancellation Policy</a>, and I have read the <a href="/legal/privacy" target="_blank" rel="noopener">Privacy Policy</a> and <a href="/legal/cookies" target="_blank" rel="noopener">Cookie Policy</a>.</span></label>}
      {['login','reset'].includes(mode)&&<label>Authenticator or recovery code <small>(if enabled)</small><input value={code} onChange={e=>setCode(e.target.value)} autoComplete="one-time-code" maxLength={64} spellCheck={false}/></label>}
      {['reset','verify'].includes(mode)&&!token&&!notice&&<p className="auth-status">This link is missing or has already been used. Request a new link.</p>}
      <button className="button button-primary button-wide" disabled={busy||(mode==='reset'||mode==='verify')&&!token||mode==='signup'&&!config}>{busy?'Please wait…':{login:'Sign in',signup:'Create account',forgot:'Send recovery link',reset:'Update password',verify:'Confirm email verification'}[mode]}</button>
    </form>}
    {error&&<p className="form-error" role="alert">{error}</p>}{notice&&<p className="auth-status" role="status">{notice}</p>}
    <nav className="auth-links" aria-label="Account access">{mode==='login'?<><a href="/auth/forgot-password">Forgot password?</a>{config?.registrationMode&&config.registrationMode!=='closed'?<a href="/auth/signup">Create an account</a>:<span>Public registration is currently unavailable.</span>}</>:<a href="/auth/login">Back to sign in</a>}</nav>
    {['login','signup'].includes(mode)&&<button className="text-button" disabled={busy||!email} onClick={()=>void resend()}>Resend verification email</button>}
    {config&&!config.emailDeliveryAvailable&&!['login','signup'].includes(mode)&&<p className="muted">Account email delivery is currently unavailable. Contact your service administrator.</p>}
    <p className="auth-password-note">Use your EmailGenZ password to sign in. Your Gmail password isn't needed.</p>
  </section><p className="auth-footnote">EmailGenZ account access · Recovery links and codes are private.</p><LegalLinks className="legal-links auth-legal"/></main>;
}
