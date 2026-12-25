import type { IconName } from './site-content';

// One stroke icon set for the landing page (24px grid, 1.8 stroke), so every icon matches.
const PATHS: Record<IconName, string> = {
  campaign: 'M4 6.5h16v11H4z M4 7l8 6 8-6',
  send: 'M21 3 10 14 M21 3l-7 18-4-7-7-4z',
  team: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5 M16 4.3a3.5 3.5 0 0 1 0 6.4 M18.5 14.8c1.7.8 2.7 2.4 3 5.2',
  shield: 'M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6z M8.8 12.2l2.2 2.2 4.3-4.4',
  chart: 'M4 20V4 M4 20h16 M8 16v-4 M12 16V8 M16 16v-6',
  audience: 'M8 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M16.5 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M3 19c.5-3 2.5-4.6 5-4.6s4.5 1.6 5 4.6 M13.8 14.6c.8-.5 1.7-.7 2.7-.7 2.2 0 3.8 1.3 4.3 3.9',
  google: 'M20.5 12.2c0-.7-.1-1.3-.2-1.9H12v3.6h4.8a4.2 4.2 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.6-3.9 2.6-6.6z M12 21c2.4 0 4.5-.8 5.9-2.2L15 16.6c-.8.6-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H4v2.3A9 9 0 0 0 12 21z M7 13.8a5.4 5.4 0 0 1 0-3.6V7.9H4a9 9 0 0 0 0 8.2z M12 6.5c1.3 0 2.5.5 3.4 1.3L18 5.3A9 9 0 0 0 4 7.9l3 2.3c.7-2.1 2.7-3.7 5-3.7z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  building: 'M4 21V5.5L12 3v18 M12 8h8v13 M2.5 21h19 M7 8h2 M7 12h2 M7 16h2 M15 12h2 M15 16h2',
  check: 'M5 12.5l4.2 4.2L19 7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  lock: 'M6 11h12v9.5H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4.5 20.5c.8-3.8 3.7-6 7.5-6s6.7 2.2 7.5 6',
  rocket: 'M14.5 4.5c2.5-1 4.5-1 5.5-.5.5 1 .5 3-.5 5.5L13 16l-5-5z M8 11l-3.5.5L3 14l4 1 M13 16l-.5 3.5L10 21l-1-4 M15.5 9.5a1.5 1.5 0 1 0 0-.01',
};

export function MkIcon({ name, className = '' }: { name: IconName; className?: string }) {
  return <svg className={`mk-icon ${className}`.trim()} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={PATHS[name]} /></svg>;
}
