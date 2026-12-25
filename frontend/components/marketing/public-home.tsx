'use client';
import { useEffect, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';

// Loaded only when needed, so visitors to the landing page do not download the application.
const CampaignDashboard = dynamic(() => import('../campaign-dashboard'), { ssr: false });

// Hash anchors that belong to the public landing page. Any other hash (#billing, #onboarding,
// #campaigns, ...) is an application deep link, so the application shell opens exactly as before.
export const LANDING_ANCHORS = new Set(['', 'top', 'features', 'how-it-works', 'solutions', 'pricing', 'faq']);

/**
 * Public root. The server renders the landing page when it sees no session cookie. In the browser
 * we still ask the existing `/api/auth/me` once: a visitor who is signed in (or who followed an
 * application deep link) gets the unchanged application, which keeps its own sign-in handling.
 */
export function PublicHome({ children }: { children: ReactNode }) {
  const [app, setApp] = useState(false);
  useEffect(() => {
    const anchor = window.location.hash.slice(1).split('?')[0];
    if (!LANDING_ANCHORS.has(anchor)) { setApp(true); return; }
    let live = true;
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
      .then(response => { if (live && response.ok) setApp(true); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return app ? <CampaignDashboard /> : <>{children}</>;
}
