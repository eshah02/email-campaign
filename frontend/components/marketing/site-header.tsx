'use client';
import { useEffect, useState } from 'react';
import { BrandLogo } from '../brand';
import { LOGIN_HREF, SIGNUP_HREF, NAV_LINKS, SITE_THEME_KEY } from './site-content';

type Theme = 'light' | 'dark';
const root = () => document.querySelector<HTMLElement>('.mk');

/** Theme of the public site only. It never touches the application's own theme (campaignos-theme). */
function applyTheme(next: Theme, remember: boolean) {
  const el = root();
  if (!el) return;
  el.classList.add('mk-theme-switching');
  el.dataset.mkTheme = next;
  window.setTimeout(() => el.classList.remove('mk-theme-switching'), 260);
  if (remember) try { window.localStorage.setItem(SITE_THEME_KEY, next); } catch { /* storage unavailable */ }
}

export function SiteHeader() {
  const [theme, setTheme] = useState<Theme>('dark');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setTheme(root()?.dataset.mkTheme === 'light' ? 'light' : 'dark');
    // Follow the operating system until the visitor picks a theme themselves.
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const follow = (event: MediaQueryListEvent) => {
      let saved: string | null = null;
      try { saved = window.localStorage.getItem(SITE_THEME_KEY); } catch { /* storage unavailable */ }
      if (saved) return;
      const next: Theme = event.matches ? 'light' : 'dark';
      applyTheme(next, false); setTheme(next);
    };
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  function toggle() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true); setTheme(next);
  }

  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return <header className={`mk-header${open ? ' is-open' : ''}`}>
    <div className="mk-container mk-header-row">
      <a className="mk-logo" href="#top" aria-label="EmailGenZ home"><BrandLogo variant="horizontal" label="EmailGenZ" /></a>
      <nav className="mk-nav" aria-label="Main">
        {NAV_LINKS.map(link => <a key={link.href} href={link.href}>{link.label}</a>)}
      </nav>
      <div className="mk-header-actions">
        <button type="button" className="mk-theme-toggle" onClick={toggle} aria-label={label} title={label}>
          <svg className="mk-icon-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" /></svg>
          <svg className="mk-icon-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.2 14.6A8.3 8.3 0 0 1 9.4 3.8a8.3 8.3 0 1 0 10.8 10.8Z" /></svg>
        </button>
        <a className="mk-btn mk-btn-ghost mk-hide-sm" href={LOGIN_HREF}>Login</a>
        <a className="mk-btn mk-btn-primary mk-hide-sm" href={SIGNUP_HREF}>Get Started</a>
        <button type="button" className="mk-menu-button" aria-expanded={open} aria-controls="mk-mobile-menu" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(value => !value)}>
          <span /><span /><span />
        </button>
      </div>
    </div>
    <div id="mk-mobile-menu" className="mk-mobile-menu" hidden={!open}>
      <nav aria-label="Mobile">
        {NAV_LINKS.map(link => <a key={link.href} href={link.href} onClick={() => setOpen(false)}>{link.label}</a>)}
      </nav>
      <div className="mk-mobile-actions">
        <a className="mk-btn mk-btn-ghost" href={LOGIN_HREF}>Login</a>
        <a className="mk-btn mk-btn-primary" href={SIGNUP_HREF}>Get Started</a>
      </div>
    </div>
  </header>;
}
