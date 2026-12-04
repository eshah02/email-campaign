'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

export const AUTO_CHECK_INTERVAL_MS=60_000;
export const AUTO_CHECK_LIMIT_MS=15*60_000;

// Automatic DNS checks for the "Check your records" step:
// - one request in flight at a time (manual and automatic share the guard);
// - a timer re-armed after each response, so a slow reply never causes back-to-back requests;
// - only while the tab is visible (paused when hidden, resumed when visible);
// - stops 15 minutes after the step opened, or when `active` becomes false;
// - everything is cleaned up on unmount. Server rate limits and leases still apply.
export function useAutoCheck({active,run}:{active:boolean;run:()=>Promise<void>}){
  const inFlight=useRef(false),timer=useRef<ReturnType<typeof setTimeout>|null>(null),startedAt=useRef(0),runRef=useRef(run);
  const [checking,setChecking]=useState(false),[stopped,setStopped]=useState(false);
  runRef.current=run;
  const clear=()=>{if(timer.current){clearTimeout(timer.current);timer.current=null}};
  const once=useCallback(async()=>{
    if(inFlight.current)return false;inFlight.current=true;setChecking(true);
    try{await runRef.current()}finally{inFlight.current=false;setChecking(false)}
    return true;
  },[]);
  const schedule=useCallback(()=>{
    clear();
    if(Date.now()-startedAt.current>=AUTO_CHECK_LIMIT_MS){setStopped(true);return}
    timer.current=setTimeout(async()=>{
      timer.current=null;
      if(typeof document!=='undefined'&&document.visibilityState!=='visible')return; // resumed by visibilitychange
      if(Date.now()-startedAt.current>=AUTO_CHECK_LIMIT_MS){setStopped(true);return}
      try{await once()}catch{/* the caller reports errors */}schedule();
    },AUTO_CHECK_INTERVAL_MS);
  },[once]);
  useEffect(()=>{
    if(!active){clear();return}
    startedAt.current=Date.now();setStopped(false);schedule();
    const onVisibility=()=>{if(document.visibilityState==='visible'){if(!timer.current&&!inFlight.current)schedule()}else clear()};
    document.addEventListener('visibilitychange',onVisibility);
    return()=>{clear();document.removeEventListener('visibilitychange',onVisibility)};
  },[active,schedule]);
  // Manual "Check my records": same in-flight guard; restarts the 60 s timer afterwards.
  const checkNow=useCallback(async()=>{const ran=await once();if(active&&!stopped)schedule();return ran},[once,schedule,active,stopped]);
  return {checking,stopped,checkNow};
}
