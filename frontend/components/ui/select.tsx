'use client';
import { KeyboardEvent, ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Themed, accessible replacement for a native <select> whose OPEN menu must match
// Campaign Genz (native option popups are drawn by the browser/OS and cannot be themed).
// WAI-ARIA APG "select-only combobox": a focusable trigger with role="combobox"
// controls a role="listbox"; focus stays on the trigger and the active option is
// exposed through aria-activedescendant. The panel is portalled to <body> with fixed
// positioning so tables, cards, dialogs and overflow containers never clip it.
// Values are plain strings, and onChange receives exactly the option's value — the
// same string a native select reported through event.target.value.
export type SelectOption = { value: string; label: ReactNode; disabled?: boolean; text?: string };
type Props = {
  value: string; onChange: (value: string) => void; options: SelectOption[];
  'aria-label'?: string; 'aria-labelledby'?: string; id?: string; name?: string;
  disabled?: boolean; required?: boolean; placeholder?: string; className?: string;
};
type Position = { left: number; top?: number; bottom?: number; minWidth: number; maxHeight: number; above: boolean };

const textOf = (o: SelectOption) => (o.text ?? (typeof o.label === 'string' ? o.label : o.value)).toLowerCase();

export function Select({ value, onChange, options, id, name, disabled = false, required, placeholder = 'Select…', className = '', ...aria }: Props) {
  const [open, setOpen] = useState(false), [active, setActive] = useState(-1), [pos, setPos] = useState<Position | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null), typed = useRef({ text: '', at: 0 });
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, ''), listId = 'cos-select-' + uid, optionId = (i: number) => `cos-select-${uid}-${i}`;
  const selected = options.findIndex(o => o.value === value), current = options[selected];
  const enabled = (i: number) => i >= 0 && i < options.length && !options[i].disabled;
  const step = (from: number, dir: 1 | -1) => { for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (enabled(i)) return i; return enabled(from) ? from : -1; };
  const first = () => step(-1, 1), last = () => step(options.length, -1);

  // Fixed placement under (or above, if there is more room there) the trigger.
  const place = useCallback(() => {
    const t = trigger.current; if (!t) return;
    const r = t.getBoundingClientRect(), vh = window.innerHeight, margin = 8, gap = 4;
    const below = vh - r.bottom - margin - gap, above = r.top - margin - gap, wanted = Math.min(320, list.current?.scrollHeight ?? 320);
    const flip = below < Math.min(wanted, 180) && above > below, room = flip ? above : below;
    setPos({ left: r.left, minWidth: r.width, maxHeight: Math.max(96, Math.min(320, room)), above: flip, ...(flip ? { bottom: vh - r.top + gap } : { top: r.bottom + gap }) });
  }, []);
  // Horizontal collision: keep the measured panel inside the viewport.
  useLayoutEffect(() => {
    const el = list.current; if (!open || !el || !pos) return;
    const max = window.innerWidth - 8 - el.offsetWidth;
    if (pos.left > max) setPos(p => p && { ...p, left: Math.max(8, max) });
  }, [open, pos]);

  const show = (index?: number) => { if (disabled) return; setActive(index ?? (enabled(selected) ? selected : first())); setOpen(true); place(); };
  const hide = (refocus = true) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  const choose = (i: number) => { if (!enabled(i)) return; if (options[i].value !== value) onChange(options[i].value); hide(); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { const t = e.target as Node; if (!trigger.current?.contains(t) && !list.current?.contains(t)) hide(false); };
    const reflow = () => place();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', reflow); window.addEventListener('scroll', reflow, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', reflow); window.removeEventListener('scroll', reflow, true); };
  }, [open, place]);
  useEffect(() => { if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' }); }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (disabled && open) setOpen(false); }, [disabled, open]);

  // Type-ahead: characters typed within 600ms form a prefix; repeated first letters cycle.
  const typeahead = (char: string) => {
    const now = Date.now(), t = typed.current; t.text = now - t.at > 600 ? char : t.text + char; t.at = now;
    const start = (open ? active : selected) + (t.text.length === 1 ? 1 : 0);
    for (let k = 0; k < options.length; k++) { const i = (Math.max(0, start) + k) % options.length; if (enabled(i) && textOf(options[i]).startsWith(t.text)) return i; }
    return -1;
  };

  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); show(k === 'ArrowUp' && !enabled(selected) ? last() : undefined); }
      else if (k === 'Home' || k === 'End') { e.preventDefault(); show(k === 'Home' ? first() : last()); }
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { const i = typeahead(k.toLowerCase()); if (i >= 0) { e.preventDefault(); show(i); } }
      return;
    }
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
    else if (k === 'ArrowDown') { e.preventDefault(); setActive(a => step(a, 1)); }
    else if (k === 'ArrowUp') { e.preventDefault(); if (e.altKey) choose(active); else setActive(a => step(a, -1)); }
    else if (k === 'Home') { e.preventDefault(); setActive(first()); }
    else if (k === 'End') { e.preventDefault(); setActive(last()); }
    else if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); setActive(a => { let i = a; for (let n = 0; n < 8; n++) i = step(i, k === 'PageDown' ? 1 : -1); return i; }); }
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); choose(active); }
    else if (k === 'Tab') hide(false);
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { const i = typeahead(k.toLowerCase()); if (i >= 0) { e.preventDefault(); setActive(i); } }
  };

  return <>
    <button ref={trigger} type="button" id={id} className={`cos-select ${className}`} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
      aria-activedescendant={open && active >= 0 ? optionId(active) : undefined} aria-label={aria['aria-label']} aria-labelledby={aria['aria-labelledby']} aria-required={required || undefined}
      disabled={disabled} data-value={value} onClick={() => (open ? hide() : show())} onKeyDown={key}>
      <span className={`cos-select-value${current ? '' : ' is-placeholder'}`}>{current ? current.label : value || placeholder}</span>
      <svg className="cos-select-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {name && <input type="hidden" name={name} value={value} />}
    {open && pos && typeof document !== 'undefined' && createPortal(
      <ul ref={list} id={listId} role="listbox" tabIndex={-1} aria-label={aria['aria-label']} aria-labelledby={aria['aria-labelledby']}
        className={`cos-select-panel${pos.above ? ' is-above' : ''}`}
        style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.minWidth, maxHeight: pos.maxHeight }}>
        {options.map((o, i) => <li key={o.value + ':' + i} id={optionId(i)} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
          className={`cos-select-option${i === active ? ' is-active' : ''}${o.value === value ? ' is-selected' : ''}`}
          onPointerDown={e => e.preventDefault()} onPointerMove={() => { if (enabled(i) && i !== active) setActive(i); }} onClick={() => choose(i)}>
          <span>{o.label}</span>
          {o.value === value && <svg className="cos-select-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
        </li>)}
      </ul>, document.body)}
  </>;
}
