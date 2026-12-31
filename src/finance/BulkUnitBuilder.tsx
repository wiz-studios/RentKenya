'use client';
import {useMemo,useRef,useState} from 'react';
import {CheckCircle2,Layers3,AlertTriangle,Trash2} from 'lucide-react';
import {money,parseMinor} from './model';
import type {Unit} from './model';
type Condition='available'|'maintenance';
type Draft={key:number;label:string;rent:string;condition:Condition};
type BulkUnit={label:string;asking_rent_minor:number;condition:Condition};
const normal=(v:string)=>v.trim().toLowerCase();
function defaultStart(units:Unit[]){
 const numbers=units.map(u=>u.label).filter(l=>/^\d{1,6}$/.test(l)).map(Number);
 return String(numbers.length?Math.max(...numbers)+1:1);
}
function minor(value:string){
 if(!value.trim()||/^0+(?:\.0{1,2})?$/.test(value.trim()))return 0;
 if(!/^\d+(?:\.\d{1,2})?$/.test(value.trim()))throw new Error('Enter a non-negative rent with up to two decimal places.');
 const amount=parseMinor(value);
 if(amount<0||amount>1000000000)throw new Error('Rent must be between KES 0 and KES 10,000,000.');
 return amount;
}
export default function BulkUnitBuilder({units,busy,onSave}:{units:Unit[];busy:boolean;onSave:(rows:BulkUnit[])=>Promise<boolean>}){
 const [kind,setKind]=useState<'sequence'|'list'>('sequence'),[prefix,setPrefix]=useState(''),[start,setStart]=useState(()=>defaultStart(units)),[qty,setQty]=useState('10'),[digits,setDigits]=useState('0'),[labels,setLabels]=useState(''),[rent,setRent]=useState(''),[condition,setCondition]=useState<Condition>('available'),[draft,setDraft]=useState<Draft[]>([]),[error,setError]=useState('');
 const saving=useRef(false);
 const existing=useMemo(()=>new Set(units.map(u=>normal(u.label))),[units]);
 const checked=useMemo(()=>{
  const counts=new Map<string,number>();
  for(const row of draft){const k=normal(row.label);counts.set(k,(counts.get(k)||0)+1);}
  return draft.map(row=>{
   const label=row.label.trim(),k=normal(label);
   let issue=!label||label.length>60?'Enter 1–60 characters':existing.has(k)?'Already exists at this property':(counts.get(k)||0)>1?'Duplicate in preview':'';
   let amount=0;try{amount=minor(row.rent);}catch{if(!issue)issue='Invalid rent';}
   return {...row,issue,amount};
  });
 },[draft,existing]);
 const invalid=checked.filter(x=>x.issue).length,total=checked.reduce((n,x)=>n+x.amount,0);
 function generate(){
  try{
   minor(rent);
   let names:string[];
   if(kind==='sequence'){
    const n=Number(qty),first=Number(start),width=Number(digits);
    if(!/^\d+$/.test(qty)||!Number.isInteger(n)||n<1||n>100)throw Error('Quantity must be between 1 and 100.');
    if(!/^\d+$/.test(start)||!Number.isInteger(first)||first<0||first+n-1>999999)throw Error('Start number must be between 0 and 999,999 including the final unit.');
    if(!Number.isInteger(width)||width<0||width>6)throw Error('Choose a valid number width.');
    names=Array.from({length:n},(_,i)=>prefix+String(first+i).padStart(width,'0'));
   }else{
    names=labels.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
    if(names.length<1||names.length>100)throw Error('Paste 1–100 unit names, one per line.');
   }
   setDraft(names.map((label,key)=>({key,label,rent,condition})));setError('');
  }catch(e){setDraft([]);setError(e instanceof Error?e.message:'Unable to generate preview.');}
 }
 function change(key:number,patch:Partial<Draft>){setDraft(prev=>prev.map(row=>row.key===key?{...row,...patch}:row));}
 async function save(){
  if(saving.current||busy||invalid||!checked.length)return;
  saving.current=true;setError('');
  try{if(await onSave(checked.map(row=>({label:row.label.trim(),asking_rent_minor:row.amount,condition:row.condition})))){setDraft([]);setLabels('');if(kind==='sequence')setStart(String(Number(start)+Number(qty)));}}
  finally{saving.current=false;}
 }
 const rangeStart=Number(start),rangeCount=Number(qty);
 const example=Number.isInteger(rangeStart)&&rangeStart>=0&&Number.isInteger(rangeCount)&&rangeCount>0&&rangeCount<=100?prefix+String(rangeStart).padStart(Number(digits),'0')+' → '+prefix+String(rangeStart+rangeCount-1).padStart(Number(digits),'0'):'—';
 return <div className="bulk-builder"><div className="bulk-intro"><div className="rk-metric-icon teal"><Layers3 size={22}/></div><div><h3>Build a unit list in seconds</h3><p>Generate a numbered sequence or paste custom unit names. Set default rent and condition, then edit exceptions before saving.</p></div></div>
 <div className="bulk-options" role="group" aria-label="Bulk naming method"><button type="button" className={'rk-button '+(kind==='sequence'?'rk-primary':'rk-secondary')} aria-pressed={kind==='sequence'} onClick={()=>{setKind('sequence');setDraft([]);setError('');}}>Numbered sequence</button><button type="button" className={'rk-button '+(kind==='list'?'rk-primary':'rk-secondary')} aria-pressed={kind==='list'} onClick={()=>{setKind('list');setDraft([]);setError('');}}>Paste unit names</button></div>
 <form className="finance-form finance-grid bulk-config" onSubmit={e=>{e.preventDefault();generate();}}>
 {kind==='sequence'?<><label>Prefix (optional)<input value={prefix} onChange={e=>setPrefix(e.target.value)} maxLength={50} placeholder="e.g. A-"/></label><label>Starting number<input type="number" min="0" max="999999" value={start} required onChange={e=>setStart(e.target.value)}/></label><label>Number of units<input type="number" min="1" max="100" value={qty} required onChange={e=>setQty(e.target.value)}/></label><label>Number padding<select value={digits} onChange={e=>setDigits(e.target.value)}><option value="0">No padding (1, 2, 3)</option><option value="2">Two digits (01, 02, 03)</option><option value="3">Three digits (001, 002, 003)</option><option value="4">Four digits (0001, 0002)</option></select></label><p className="finance-span bulk-range">Example: <strong>{example}</strong></p></>:<label className="finance-span">Unit names, one per line<textarea value={labels} onChange={e=>setLabels(e.target.value)} placeholder={'Ground 1\nA-101\nPenthouse'} maxLength={7000} required/></label>}
 <label>Default asking rent (KES)<input type="number" min="0" max="10000000" step="0.01" value={rent} onChange={e=>setRent(e.target.value)} placeholder="Optional"/></label><label>Default condition<select value={condition} onChange={e=>setCondition(e.target.value as Condition)}><option value="available">Available for leasing</option><option value="maintenance">Maintenance</option></select></label><button type="submit" className="rk-button rk-primary finance-span" disabled={busy}>Generate preview</button></form>
 {error&&<div role="alert" className="rk-message rk-error bulk-alert">{error}</div>}
 {draft.length>0&&<div className="bulk-preview"><div className="bulk-preview-heading"><div><h3>Review {draft.length} units</h3><p>Adjust names, rent and condition before saving. Existing units are never overwritten.</p></div><span className={'rk-badge '+(invalid?'rk-suspended':'rk-active')}>{invalid?invalid+' need attention':'Ready to save'}</span></div>
 <div className="rk-table-wrap"><table><thead><tr><th>Unit name</th><th>Asking rent (KES)</th><th>Condition</th><th>Status</th><th>Remove</th></tr></thead><tbody>{checked.map((row,i)=><tr key={row.key}><td><input aria-label={'Unit name '+(i+1)} value={row.label} maxLength={60} onChange={e=>change(row.key,{label:e.target.value})}/></td><td><input aria-label={'Unit rent '+(i+1)} type="number" min="0" max="10000000" step="0.01" value={row.rent} onChange={e=>change(row.key,{rent:e.target.value})}/></td><td><select aria-label={'Unit condition '+(i+1)} value={row.condition} onChange={e=>change(row.key,{condition:e.target.value as Condition})}><option value="available">Available</option><option value="maintenance">Maintenance</option></select></td><td>{row.issue?<span className="bulk-error"><AlertTriangle size={14}/>{row.issue}</span>:<span className="bulk-valid"><CheckCircle2 size={14}/> New</span>}</td><td><button type="button" className="rk-button rk-secondary rk-small" aria-label={'Remove unit '+(i+1)} onClick={()=>setDraft(prev=>prev.filter(x=>x.key!==row.key))}><Trash2 size={15}/></button></td></tr>)}</tbody></table></div>
 <div className="bulk-preview-footer"><div><strong>{money(total)}</strong><small>Total asking rent per month (not actual billed rent)</small></div><button className="rk-button rk-primary" type="button" onClick={()=>void save()} disabled={busy||!!invalid}>{busy?'Saving…':'Add '+draft.length+' unit'+(draft.length===1?'':'s')}</button></div></div>}
 </div>;
}
