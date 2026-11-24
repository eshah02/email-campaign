'use client';
import { useEffect, useRef } from 'react';

export type SectionTab = { id: string; label: string };

// Horizontal page-section navigation. Each tab selects an existing page (URL hash) through the
// dashboard's own changePage(), so history, refresh, the unsaved-changes guard and conditional
// mounting all keep working. It is navigation, so it uses buttons with aria-current, not ARIA tabs.
export function SectionTabs({ label, tabs, active, onSelect }: { label: string; tabs: SectionTab[]; active: string; onSelect: (id: string) => void }) {
  const track = useRef<HTMLDivElement>(null);
  // Keep the active tab visible inside the scrollable strip on narrow screens without scrolling the page.
  useEffect(() => {
    const strip = track.current, current = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !current) return;
    const left = current.offsetLeft - strip.offsetLeft, right = left + current.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
  }, [active]);
  return <nav className="section-tabs" aria-label={label}>
    <div className="section-tabs-track" ref={track}>
      {tabs.map(tab => <button key={tab.id} type="button" className={`section-tab ${active === tab.id ? 'active' : ''}`} aria-current={active === tab.id ? 'page' : undefined} onClick={() => { if (tab.id !== active) onSelect(tab.id); }}>{tab.label}</button>)}
    </div>
  </nav>;
}
