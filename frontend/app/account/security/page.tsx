import { AccountSecurity } from '../../../components/auth/account-security';
import { BrandIcon, BrandWordmark } from '../../../components/brand';
export default function Page(){return <main className="standalone-security"><a className="auth-brand" href="/"><BrandIcon/><BrandWordmark/></a><AccountSecurity/><a href="/">Return to your workspace</a></main>;}
