'use client';
import { ReactNode, useRef } from 'react';
import { useFocusTrap } from '../../hooks/use-focus-trap';

export function Dialog({children,onClose,label='modal-heading',variant='modal'}:{children:ReactNode;onClose:()=>void;label?:string;variant?:'modal'|'drawer'}) {
  const ref=useRef<HTMLElement>(null);
  useFocusTrap(true,ref,onClose);
  return <div className={`modal-backdrop ${variant==='drawer'?'drawer-backdrop':''}`} role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><section ref={ref} tabIndex={-1} className={`modal-card ${variant==='drawer'?'modal-drawer':''}`} role="dialog" aria-modal="true" aria-labelledby={label}>{children}</section></div>;
}
