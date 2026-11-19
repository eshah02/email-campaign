'use client';
import { useId, useState } from 'react';
type Props={label:string;value:string;onChange:(value:string)=>void;autoComplete?:string;minLength?:number;description?:string};
export function PasswordField({label,value,onChange,autoComplete='current-password',minLength=1,description}:Props){
  const id=useId(),[visible,setVisible]=useState(false);
  return <div className="password-field"><label htmlFor={id}>{label}</label><div className="password-field-control"><input id={id} type={visible?'text':'password'} required value={value} onChange={event=>onChange(event.target.value)} autoComplete={autoComplete} minLength={minLength} maxLength={128} aria-describedby={description?id+'-help':undefined}/><button type="button" className="text-button" aria-label={`${visible?'Hide':'Show'} ${label.toLowerCase()}`} aria-pressed={visible} aria-controls={id} onClick={()=>setVisible(!visible)}>{visible?'Hide':'Show'}</button></div>{description&&<small id={id+'-help'}>{description}</small>}</div>;
}
