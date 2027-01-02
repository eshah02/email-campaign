import type { ReactNode } from 'react';
import { BRAND, BrandLogo } from '../brand';
import { LEGAL_FACTS, LEGAL_PAGES, LEGAL_VERSION, legalDate, type LegalSlug } from '../../lib/legal';

/** Links to every legal page. Used on the legal pages, the sign-in and sign-up screens, billing and the app shell. */
export function LegalLinks({ className = 'legal-links', label = 'Legal' }: { className?: string; label?: string }) {
  return <nav className={className} aria-label={label}>
    {LEGAL_PAGES.map(page => <a key={page.slug} href={`/legal/${page.slug}`}>{page.title}</a>)}
  </nav>;
}

/** A business fact the operator has not confirmed yet: said plainly, never invented. */
export function Fact({ value, missing }: { value: string | number | null; missing: string }) {
  return value === null ? <span className="legal-pending">{missing}</span> : <>{value}</>;
}

export const Operator = () => <Fact value={LEGAL_FACTS.operatorName} missing={`the operator of ${BRAND.name} (registered business name not yet published)`} />;

export function ContactLine() {
  return LEGAL_FACTS.contactEmail
    ? <a href={`mailto:${LEGAL_FACTS.contactEmail}`}>{LEGAL_FACTS.contactEmail}</a>
    : <span className="legal-pending">the contact address, which has not been published yet</span>;
}

export function LegalPage({ slug, title, summary, updated, children }: { slug: LegalSlug; title: string; summary: string; updated?: string; children: ReactNode }) {
  return <div className="legal-screen">
    <header className="legal-header">
      <a href="/" className="legal-home" aria-label={`${BRAND.name} home`}><BrandLogo variant="horizontal" size="md" /></a>
      <nav className="legal-nav" aria-label="Legal documents">
        {LEGAL_PAGES.map(page => <a key={page.slug} href={`/legal/${page.slug}`} aria-current={page.slug === slug ? 'page' : undefined}>{page.title}</a>)}
      </nav>
    </header>
    <main className="legal-main">
      <article className="legal-article" aria-labelledby="legal-title">
        <p className="eyebrow">LEGAL</p>
        <h1 id="legal-title">{title}</h1>
        <p className="legal-meta">Effective {legalDate} · Version {LEGAL_VERSION}{updated ? <> · Last updated {updated}</> : null}</p>
        <p className="legal-summary">{summary}</p>
        {children}
      </article>
    </main>
    <footer className="legal-footer">
      <LegalLinks />
      <p>© {new Date().getUTCFullYear()} {LEGAL_FACTS.operatorName || BRAND.name}. {LEGAL_FACTS.postalAddress ? LEGAL_FACTS.postalAddress : null}</p>
    </footer>
  </div>;
}
