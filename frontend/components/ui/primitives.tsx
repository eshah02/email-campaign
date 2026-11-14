import { ReactNode } from 'react';
export function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    workflow:'M9 3H3v6h6z M21 15h-6v6h6z M6 9v9h9 M15 3h6v6h-6z M9 6h6 M18 9v6',
    bolt:'m13 2-9 12h7l-1 8 10-12h-7z', mail:'M3 5h18v14H3z M3 6l9 7 9-7',clock:'M12 8v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
    branch:'M6 3v12a4 4 0 0 0 4 4h8 M6 8h8a4 4 0 0 0 4-4 M15 16l3 3-3 3 M15 3l3-3 3 3', split:'M12 21v-7c0-4-7-3-7-7V3 M12 14c0-4 7-3 7-7V3 M2 6l3-3 3 3 M16 6l3-3 3 3',
    play:'m8 4 12 8-12 8z',pause:'M7 4h3v16H7z M14 4h3v16h-3z',check:'m5 12 4 4L19 6',exit:'M10 4H4v16h6 M10 12h11 M16 7l5 5-5 5',
    duplicate:'M9 9h12v12H9z M15 9V3H3v12h6',chart:'M3 3v18h18 M7 16v-5 M12 16V7 M17 16v-8',edit:'m15 4 5 5 M4 15 15 4l5 5-11 11-6 1z',archive:'M3 3h18v5H3z M5 8v13h14V8 M10 12h4',
    'arrow-left':'M20 12H4 M10 6l-6 6 6 6','arrow-right':'M4 12h16 M14 6l6 6-6 6',undo:'M3 10h11a6 6 0 0 1 0 12 M3 10l5-5 M3 10l5 5',redo:'M21 10H10a6 6 0 0 0 0 12 M21 10l-5-5 M21 10l-5 5',
    trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',grip:'M8 5h.01 M16 5h.01 M8 12h.01 M16 12h.01 M8 19h.01 M16 19h.01',expand:'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',refresh:'M20 7v5h-5 M4 17v-5h5 M5 8a8 8 0 0 1 13-3l2 2 M19 16a8 8 0 0 1-13 3l-2-2',
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z',
    users: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
    layers: 'm12 2 9 5-9 5-9-5 9-5z M3 12l9 5 9-5 M3 17l9 5 9-5',
    tag: 'M20.59 13.41 11 3.83A2 2 0 0 0 9.59 3H4a1 1 0 0 0-1 1v5.59A2 2 0 0 0 3.59 11l9.58 9.59a2 2 0 0 0 2.83 0l4.59-4.59a2 2 0 0 0 0-2.59z M7 7h.01',
    upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M17 8l-5-5-5 5 M12 3v12',
    shield: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z M9 12l2 2 4-4',
    settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.6 2.77-.08-.02a1.7 1.7 0 0 0-1.73.5l-.06.07h-3.2l-.03-.08a1.7 1.7 0 0 0-1.4-1.12h-.09l-1.6-2.77.05-.07A1.7 1.7 0 0 0 9.6 14.5l-.08-.03v-3.2l.08-.03a1.7 1.7 0 0 0 1.12-1.4v-.09l2.77-1.6.07.05a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.77 1.6-.02.08a1.7 1.7 0 0 0 .5 1.73l.07.06v3.2l-.08.03a1.7 1.7 0 0 0-1.12 1.4z',
    search: 'm20 20-4.3-4.3 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0z',
    sun: 'M12 3v2 M12 19v2 M5.64 5.64l1.42 1.42 M16.94 16.94l1.42 1.42 M3 12h2 M19 12h2 M5.64 18.36l1.42-1.42 M16.94 7.06l1.42-1.42 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
    moon: 'M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13z',
    menu: 'M4 6h16 M4 12h16 M4 18h16',
    plus: 'M12 5v14 M5 12h14',
    download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
    chevron: 'm9 18 6-6-6-6',
    close: 'M18 6 6 18 M6 6l12 12',
    dots: 'M5 12h.01 M12 12h.01 M19 12h.01',
  };
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.grid} /></svg>;
}

export function Badge({ children, status }: { children: ReactNode; status: string }) {
  return <span className={`badge badge-${status.toLowerCase()}`}>{children}</span>;
}

export function EmptyState({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon"><Icon name="users" /></span><strong>{title}</strong><p>{detail}</p>{action}</div>;
}

