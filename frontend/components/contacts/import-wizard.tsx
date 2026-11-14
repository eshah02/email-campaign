'use client';
import { ChangeEvent, useEffect, useState } from 'react';
import { api } from '../../lib/api';

type Upload={id:string;filename:string;headers:string[];rows:string[][];total:number};
type Report={id:string;filename?:string;state?:string;total:number;processed?:number;accepted:number;updated:number;duplicates:number;invalid:number;skipped:number;errors?:{rowNumber:number;message:string}[]};
const fields=[['email','Email address'],['firstName','First name'],['lastName','Last name'],['company','Company'],['phone','Phone'],['country','Country'],['source','Source']];
export function ImportWizard({workspaceId,canImport,onComplete}:{workspaceId:string;canImport:boolean;onComplete:()=>void}) {
  const [upload,setUpload]=useState<Upload|null>(null),[mapping,setMapping]=useState<Record<string,string>>({});
  const [mode,setMode]=useState('skip'),[report,setReport]=useState<Report|null>(null),[job,setJob]=useState<Report|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    if(job?.state!=='processing')return;
    const timer=setInterval(async()=>{
      try{
        const next=await api<Report>(`/workspaces/${workspaceId}/contacts/imports/${job.id}`);
        setJob(next);
        if(next.state==='completed' || next.state==='failed')onComplete();
      }catch(e){setError(e instanceof Error?e.message:'Unable to read import progress');}
    },1200);
    return()=>clearInterval(timer);
  },[job?.id,job?.state,workspaceId,onComplete]);
  async function load(event:ChangeEvent<HTMLInputElement>){
    const file=event.target.files?.[0];event.target.value='';if(!file)return;
    setError('');setReport(null);setJob(null);setUpload(null);
    if(file.size>5*1024*1024){setError('Choose a file smaller than 5 MB');return;}
    setBusy(true);
    try{
      const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Unable to read file'));reader.readAsDataURL(file);});
      const next=await api<Upload>(`/workspaces/${workspaceId}/contacts/import`,{method:'POST',body:JSON.stringify({filename:file.name,file:data})});
      const initial:Record<string,string>={};
      fields.forEach(([field])=>{const found=next.headers.find(header=>header.toLowerCase().replace(/[\s_-]/g,'')===field.toLowerCase());if(found)initial[field]=found;});
      setUpload(next);setMapping(initial);
    }catch(e){setError(e instanceof Error?e.message:'Upload failed');}finally{setBusy(false);}
  }
  async function preview(){
    if(!upload)return;setBusy(true);setError('');
    try{setReport(await api<Report>(`/workspaces/${workspaceId}/contacts/imports/${upload.id}/preview`,{method:'POST',body:JSON.stringify({mapping:Object.fromEntries(Object.entries(mapping).filter(([,v])=>v)),mode})}));}
    catch(e){setError(e instanceof Error?e.message:'Preview failed');}finally{setBusy(false);}
  }
  async function confirm(){
    if(!upload)return;setBusy(true);setError('');
    try{setJob(await api<Report>(`/workspaces/${workspaceId}/contacts/imports/${upload.id}/confirm`,{method:'POST'}));setUpload(null);setReport(null);onComplete();}
    catch(e){setError(e instanceof Error?e.message:'Import failed');}finally{setBusy(false);}
  }
  const shown=job||report;
  return <section className="panel import-panel" aria-busy={busy}>
    <div className="panel-heading"><div><h2>Import contacts</h2><p>Bring your audience together, with consent and preferences preserved.</p></div></div>
    <ol className="import-steps" aria-label="Import steps">{['Upload','Map columns','Review','Report'].map((name,i)=><li key={name} aria-current={(job?3:report?2:upload?1:0)===i?'step':undefined}><span>{i+1}</span>{name}</li>)}</ol>
    {!canImport?<p className="helper-copy muted">Your role can view import reports. Ask an owner, admin, or campaign manager to import a file.</p>:<>
    {!upload && !job && <label className="dropzone"><span className="upload-icon">↑</span><strong>{busy?'Validating your file…':'Choose a CSV or Excel file'}</strong><span>UTF-8 CSV or XLSX · 5 MB · 10,000 rows · 100 columns</span><input disabled={busy} type="file" accept=".csv,.xlsx" onChange={load}/></label>}
    {upload && <div className="import-wizard"><div className="wizard-step"><span>2</span><div><strong>{upload.filename}</strong><small>{upload.total.toLocaleString()} rows validated on the server</small></div></div>
      <div className="mapping-grid">{fields.map(([field,label])=><label key={field}>{label}{field==='email'&&<em>Required</em>}<select disabled={busy} value={mapping[field]||''} onChange={e=>{setMapping({...mapping,[field]:e.target.value});setReport(null);}}><option value="">Do not import</option>{upload.headers.map(h=><option key={h}>{h}</option>)}</select></label>)}</div>
      <label className="mode-label">Existing contacts<select value={mode} disabled={busy} onChange={e=>{setMode(e.target.value);setReport(null);}}><option value="skip">Skip existing contacts</option><option value="update">Update permitted profile fields</option></select><small>New contacts stay pending. Imports never grant consent or remove suppression.</small></label>
      <div className="table-wrap"><table className="data-table"><caption>First five uploaded rows</caption><thead><tr>{upload.headers.slice(0,5).map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{upload.rows.map((row,i)=><tr key={i}>{row.slice(0,5).map((v,j)=><td key={j}>{v||'—'}</td>)}</tr>)}</tbody></table></div>
      <div className="wizard-actions"><button className="button button-quiet" disabled={busy} onClick={()=>{setUpload(null);setReport(null);}}>Cancel</button><button className="button button-secondary" disabled={busy||!mapping.email} onClick={preview}>{busy?'Checking…':'Validate & review'}</button>{report&&<button className="button button-primary" disabled={busy} onClick={confirm}>Confirm import</button>}</div>
    </div>}
    </>}
    {shown&&<div className="import-report" role="status"><strong>{job?job.state==='completed'?'Import complete':job.state==='failed'?'Import stopped — review the report':'Import in progress':'Review before importing'}</strong><p>{shown.total.toLocaleString()} total rows{job?` · ${job.processed||0} processed`: ' · Counts are estimates; contacts are rechecked during processing.'}</p>{job&&<progress max={job.total} value={job.processed||0} aria-label="Rows processed"/>}<div className="report-stats">{[['Accepted',shown.accepted],['Updated',shown.updated],['Duplicates',shown.duplicates],['Invalid',shown.invalid],['Skipped',shown.skipped]].map(([label,value])=><span key={label}><strong>{value}</strong>{label}</span>)}</div>{!!shown.errors?.length&&<details className="import-errors"><summary>Row errors (first {shown.errors.length})</summary>{shown.errors.map((e,i)=><p key={i}>Row {e.rowNumber}: {e.message}</p>)}</details>}{job&&job.state!=='processing'&&canImport&&<button className="button button-secondary" onClick={()=>setJob(null)}>Import another file</button>}</div>}
    {error&&<p className="form-error" role="alert">{error}</p>}
  </section>;
}
