import '@fontsource-variable/inter';
import './style.css';
import './verification.css';
import './campaigns.css';
import './sending.css';
import './google.css';
import './analytics.css';
import '@xyflow/react/dist/style.css';
import './automation.css';
import './experiments.css';
import './auth.css';
import './company.css';
import './billing.css';
import './legal.css';
import './design-system.css';
import type { Metadata } from 'next';
import { BRAND } from '../components/brand';
export const metadata:Metadata={title:BRAND.title,applicationName:BRAND.name,icons:{icon:[{url:BRAND.icons.favicon,sizes:'48x48'},{url:BRAND.icons.app192,type:'image/png',sizes:'192x192'}],apple:[{url:BRAND.icons.apple,sizes:'180x180'}]},description:BRAND.description,openGraph:{type:'website',siteName:BRAND.name,title:BRAND.title,description:BRAND.description},twitter:{card:'summary',title:BRAND.title,description:BRAND.description},appleWebApp:{title:BRAND.name}};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en" suppressHydrationWarning><body>{children}</body></html>}
