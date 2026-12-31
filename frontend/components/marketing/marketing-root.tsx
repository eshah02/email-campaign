'use client';
import { useEffect, type ReactNode } from 'react';
import { WORKSPACE_ORIGIN } from '../../lib/site-hosts';
import { LANDING_ANCHORS } from './public-home';

/**
 * `/` on the marketing domain. Always the website. An application hash link (for example an old
 * bookmark of /#billing) is sent on to the workspace, where the application opens it as before.
 */
export function MarketingRoot({ children }: { children: ReactNode }) {
  useEffect(() => {
    const anchor = window.location.hash.slice(1).split('?')[0];
    if (WORKSPACE_ORIGIN && !LANDING_ANCHORS.has(anchor)) window.location.replace(WORKSPACE_ORIGIN + '/' + window.location.hash);
  }, []);
  return <>{children}</>;
}
