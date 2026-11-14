'use client';
import { RefObject, useEffect, useRef } from 'react';
const activeTraps:HTMLElement[]=[];
export function useFocusTrap(open:boolean,ref:RefObject<HTMLElement|null>,onClose:()=>void) {
  const close=useRef(onClose);close.current=onClose;
  useEffect(()=>{
    if(!open)return;
    const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
    const element=ref.current;
    if(element)activeTraps.push(element);
    document.body.style.overflow='hidden';
    const items=()=>Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]')||[]).filter(el=>el.getClientRects().length);
    (items()[0]||ref.current)?.focus();
    const key=(event:KeyboardEvent)=>{
      if(activeTraps.at(-1)!==element)return;
      if(event.key==='Escape'){event.preventDefault();close.current();}
      if(event.key==='Tab'){
        const all=items(),first=all[0],last=all[all.length-1];
        if(!first){event.preventDefault();return;}
        if(event.shiftKey&&(document.activeElement===first||document.activeElement===ref.current)){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',key);
    return()=>{const index=element?activeTraps.indexOf(element):-1;if(index>=0)activeTraps.splice(index,1);document.body.style.overflow=overflow;document.removeEventListener('keydown',key);previous?.focus();};
  },[open,ref]);
}
