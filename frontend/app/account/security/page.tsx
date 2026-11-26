import { AccountSecurity } from '../../../components/auth/account-security';
import { BrandLogo } from '../../../components/brand';
export default function Page(){return <main className="standalone-security"><a className="auth-brand" href="/"><BrandLogo variant="full" size="md"/></a><AccountSecurity/><a href="/">Return to your workspace</a></main>;}
