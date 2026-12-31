import {useMemo,useState} from 'react';
import {
  Building2, LayoutDashboard, Landmark, ListChecks, FileText, History, ArrowUpRight,
  ArrowRight, Wallet, CheckCircle, Clock3, AlertTriangle, Download, UploadCloud,
  RefreshCw, ShieldCheck, ChevronDown, Search, Receipt,  X, Menu, Info
} from 'lucide-react';
import {AS_OF,accepted,allocateCredit,applyStatement,billStatus,eligibleBills,metrics,money,outstanding,paidFor,parseMinor,previewStatement,reverseCredit,statementCSV,unallocated} from './ledger';
import type {Bill, Ledger, PreviewRow} from './ledger';
import {createDemoLedger,PERIODS,SAMPLE_STATEMENT} from './fixtures';
import './workspace.css';

type View='overview'|'reconcile'|'rent-roll'|'statements'|'activity';
const views=[
  {id:'overview',label:'Overview',icon:LayoutDashboard},
  {id:'reconcile',label:'Reconciliation',icon:Landmark},
  {id:'rent-roll',label:'Rent roll',icon:ListChecks},
  {id:'statements',label:'Statements',icon:FileText},
  {id:'activity',label:'Credits & audit',icon:History},
] as const;
function download(name:string,content:string){
  const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const failure=(error:unknown)=>error instanceof Error?error.message:'Something went wrong.';
function Badge({status}:{status:string}){return <span className={'rk-badge rk-'+status.toLowerCase().replace(/ /g,'-')}>{status}</span>}
function Section({title,subtitle,children,action}:{title:string;subtitle?:string;children:React.ReactNode;action?:React.ReactNode}){
  return <section className="rk-panel"><div className="rk-panel-head"><div><h2>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
function BillTable({ledger,bills,empty='No bills match your filters.'}:{ledger:Ledger;bills:Bill[];empty?:string}){
  return <div className="rk-table-wrap"><table><thead><tr><th>Tenant / unit</th><th>Bill reference</th><th>Due date</th><th className="rk-num">Rent</th><th className="rk-num">Allocated</th><th className="rk-num">Balance</th><th>Status</th></tr></thead><tbody>
    {bills.length?bills.map(b=><tr key={b.id}><td><strong>{b.tenant}</strong><small>{b.property} · {b.unit}</small></td><td><code>{b.reference}</code></td><td>{b.due}</td><td className="rk-num">{money(b.amount)}</td><td className="rk-num">{money(paidFor(ledger,b.id))}</td><td className="rk-num">{money(outstanding(ledger,b))}</td><td><Badge status={billStatus(ledger,b)}/></td></tr>):<tr><td colSpan={7} className="rk-empty">{empty}</td></tr>}
  </tbody></table></div>;
}

export default function RentWorkspace(){
  const [ledger,setLedger]=useState(createDemoLedger);
  const [view,setView]=useState<View>('overview');
  const [period,setPeriod]=useState('2027-01');
  const [query,setQuery]=useState('');
  const [statusFilter,setStatusFilter]=useState('all');
  const [propertyFilter,setPropertyFilter]=useState('all');
  const [text,setText]=useState('');
  const [preview,setPreview]=useState<PreviewRow[]|null>(null);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [selectedCredit,setSelectedCredit]=useState('');
  const [selectedBill,setSelectedBill]=useState('');
  const [allocationAmount,setAllocationAmount]=useState('');
  const [tenant,setTenant]=useState('T001');
  const [reversing,setReversing]=useState('');
  const [reason,setReason]=useState('');
  const [mobileNav,setMobileNav]=useState(false);
  const [resetConfirm,setResetConfirm]=useState(false);

  const m=useMemo(()=>metrics(ledger,period),[ledger,period]);
  const bills=ledger.bills.filter(b=>b.period===period);
  const properties=[...new Set(ledger.bills.map(b=>b.property))];
  const tenants=[...new Map(ledger.bills.map(b=>[b.tenantId,b])).values()];
  const selected=ledger.credits.find(c=>c.id===selectedCredit);
  const candidates=selected?eligibleBills(ledger,selected):[];
  const allocationBill=candidates.find(b=>b.id===selectedBill);
  const review=ledger.credits.filter(c=>unallocated(c)>0);
  const tenantBills=ledger.bills.filter(b=>b.tenantId===tenant).sort((a,b)=>a.period.localeCompare(b.period));
  const tenantRecord=tenants.find(b=>b.tenantId===tenant);
  const tenantDue=tenantBills.reduce((s,b)=>s+outstanding(ledger,b),0);
  const tenantPaid=tenantBills.reduce((s,b)=>s+paidFor(ledger,b.id),0);
  const previewAccepted=preview?.filter(accepted)??[];
  const previewTotal=previewAccepted.reduce((s,r)=>s+(r.row?.amount??0),0);
  const previewAllocated=previewAccepted.reduce((s,r)=>s+r.allocated,0);

  function navigate(next:View){
    setView(next);setMobileNav(false);setError('');setNotice('');setReversing('');setReason('');
    window.scrollTo({top:0,behavior:'auto'});
  }
  function changeText(value:string){setText(value);setPreview(null);setError('');setNotice('');}
  function runPreview(){
    try{setPreview(previewStatement(ledger,text));setError('');setNotice('Preview generated. No credits have been applied yet.');}
    catch(e){setPreview(null);setError(failure(e));setNotice('');}
  }
  function commit(){
    try{
      const applied=applyStatement(ledger,text);
      setLedger(applied.ledger);setPreview(null);
      setNotice(`${applied.preview.filter(accepted).length} sample credits applied. Unallocated balances stay in the review queue.`);
      setError('');
    }catch(e){setError(failure(e));}
  }
  function selectReview(id:string){
    const credit=ledger.credits.find(c=>c.id===id);
    if(!credit) return;
    const bill=eligibleBills(ledger,credit)[0];
    setSelectedCredit(id);setSelectedBill(bill?.id??'');
    setAllocationAmount(bill?(Math.min(outstanding(ledger,bill),unallocated(credit))/100).toFixed(2):'');
    setError('');setNotice('');
  }
  function changeAllocation(id:string){
    const bill=candidates.find(b=>b.id===id);setSelectedBill(id);
    setAllocationAmount(bill&&selected?(Math.min(outstanding(ledger,bill),unallocated(selected))/100).toFixed(2):'');
  }
  function allocate(){
    try {
      setLedger(allocateCredit(ledger,selectedCredit,selectedBill,parseMinor(allocationAmount)));
      setNotice('Sample credit allocated. The rent roll and statement have been updated.');
      setSelectedCredit('');setSelectedBill('');setAllocationAmount('');setPreview(null);setError('');
    }catch(e){setError(failure(e));}
  }
  function reverse(){
    try{
      setLedger(reverseCredit(ledger,reversing,reason));setReversing('');setReason('');
      setPreview(null);setNotice('Sample receipt reversed. Allocated rent has become due again. The original receipt remains in the audit ledger.');setError('');
    }catch(e){setError(failure(e));}
  }
  function reset(){
    setLedger(createDemoLedger());setText('');setPreview(null);setSelectedCredit('');setSelectedBill('');setReversing('');
    setResetConfirm(false);setNotice('Demo reset to its original fictional records.');setError('');
  }

  const headings:Record<View,[string,string]>={
    overview:['Rent operations','Track collections, balances and exceptions from one workspace.'],
    reconcile:['Bank reconciliation','Preview a sample statement, match references and review exceptions.'],
    'rent-roll':['Monthly rent roll','Review every sample bill and its allocated payments.'],
    statements:['Tenant statements','See the billed, allocated and outstanding amounts for one sample lease.'],
    activity:['Credits & audit','Inspect imported credits and review the change history.'],
  };
  return <div className="rk-app">
    <aside className={'rk-sidebar '+(mobileNav?'rk-sidebar-open':'')} aria-label="Main navigation">
      <div className="rk-brand"><div className="rk-mark"><Building2 size={24}/></div><div><strong>Rent<span>Kenya</span></strong><small>LANDLORD WORKSPACE</small></div></div>
      <div className="rk-side-caption">OPERATIONS</div>
      <nav>{views.map(({id,label,icon:Icon})=><button key={id} aria-current={view===id?'page':undefined} className={view===id?'rk-nav-active':''} onClick={()=>navigate(id)}><Icon size={19}/><span>{label}</span>{id==='reconcile'&&review.length>0&&<span className="rk-side-count">{review.length}</span>}</button>)}</nav>
      <div className="rk-side-footer"><div className="rk-env"><ShieldCheck size={19}/><div><strong>Demo environment</strong><small>Fictional data · Local only</small></div></div><button className="rk-reset" onClick={()=>setResetConfirm(true)}><RefreshCw size={16}/> Reset workspace</button></div>
    </aside>
    {mobileNav&&<button className="rk-overlay" aria-label="Close navigation" onClick={()=>setMobileNav(false)}/>}
    <div className="rk-main">
      <header className="rk-topbar"><div className="rk-crumb"><button className="rk-menu" aria-label="Toggle navigation" onClick={()=>setMobileNav(v=>!v)}><Menu size={24}/></button><span>Operations</span><ChevronDown size={13}/><strong>{views.find(v=>v.id===view)?.label}</strong></div><div className="rk-top-right"><span className="rk-status"><span/> Sandbox</span><div className="rk-avatar" aria-label="Sample landlord">RK</div></div></header>
      <main className="rk-content">
        <div className="rk-pagehead"><div><div className="rk-kicker"><span className="rk-dot"/> FINANCE / KES</div><h1>{headings[view][0]}</h1><p>{headings[view][1]}</p></div>{(view==='overview'||view==='rent-roll')&&<label className="rk-period">Billing period<select value={period} onChange={e=>setPeriod(e.target.value)}>{PERIODS.map(p=><option key={p.value} value={p.value}>{p.label}</option>)}</select></label>}</div>
        <div className="rk-sandbox"><ShieldCheck size={18}/><div><strong>Interactive demonstration</strong><span>All records are fictional, as of {AS_OF}. No bank or Supabase connection. Use demo CSVs only; nothing leaves this browser or survives a reload.</span></div></div>
        {notice&&<div className="rk-message rk-success" role="status"><CheckCircle size={19}/><span>{notice}</span><button aria-label="Dismiss message" onClick={()=>setNotice('')}><X size={16}/></button></div>}
        {error&&<div className="rk-message rk-error" role="alert"><AlertTriangle size={19}/><span>{error}</span><button aria-label="Dismiss error" onClick={()=>setError('')}><X size={16}/></button></div>}

        {view==='overview'&&<>
          <div className="rk-hero"><div><span className="rk-hero-tag"><span/> MONTHLY COLLECTIONS</span><h2>{money(m.collected)}</h2><p>Allocated to {PERIODS.find(p=>p.value===period)?.label} bills</p><div className="rk-progress" role="progressbar" aria-label="Collection percentage" aria-valuemin={0} aria-valuemax={100} aria-valuenow={m.rate}><span style={{width:m.rate+'%'}}/></div><div className="rk-hero-detail"><strong>{m.rate}% collected</strong><span>{m.paid} of {m.total} bills fully paid</span></div></div><div className="rk-hero-right"><div><span>Expected rent</span><strong>{money(m.expected)}</strong></div><div><span>Outstanding</span><strong>{money(m.outstanding)}</strong></div><button onClick={()=>navigate('reconcile')}>Reconcile statement <ArrowUpRight size={18}/></button></div></div>
          <div className="rk-metrics">
            <div className="rk-metric"><div className="rk-metric-icon teal"><Building2 size={20}/></div><small>Sample properties</small><strong>{properties.length}</strong><span>{tenants.length} fictional leases</span></div>
            <div className="rk-metric"><div className="rk-metric-icon amber"><Clock3 size={20}/></div><small>All overdue rent</small><strong>{money(m.overdue)}</strong><span>Across demo billing periods</span></div>
            <div className="rk-metric"><div className="rk-metric-icon blue"><Wallet size={20}/></div><small>Unallocated credits</small><strong>{money(m.unallocated)}</strong><span>{m.queue} receipts need review</span></div>
            <div className="rk-metric"><div className="rk-metric-icon teal"><CheckCircle size={20}/></div><small>Paid bills</small><strong>{m.paid}/{m.total}</strong><span>Selected billing period</span></div>
          </div>
          <div className="rk-overview-grid">
            <Section title="Collection by property" subtitle="Based on the selected billing period">
              <div className="rk-properties">{properties.map(property=>{
                const list=bills.filter(b=>b.property===property);
                const expected=list.reduce((n,b)=>n+b.amount,0);const paid=list.reduce((n,b)=>n+paidFor(ledger,b.id),0);
                const rate=expected?Math.round(paid/expected*100):0;
                return <div className="rk-property" key={property}><div className="rk-property-name"><div className="rk-property-icon"><Building2 size={20}/></div><div><strong>{property}</strong><small>{list.length} monthly bills</small></div><b>{rate}%</b></div><div className="rk-mini-progress"><span style={{width:rate+'%'}}/></div><div className="rk-property-amount"><span>{money(paid)} collected</span><span>{money(expected-paid)} due</span></div></div>;
              })}</div>
            </Section>
            <Section title="Reconciliation inbox" subtitle="Receipts that need a human decision" action={<button className="rk-link" onClick={()=>navigate('reconcile')}>Open inbox <ArrowRight size={15}/></button>}>
              {review.length?<div className="rk-inbox">{review.slice(0,4).map(c=><button key={c.id} onClick={()=>{navigate('reconcile');selectReview(c.id);}}><div className="rk-metric-icon amber"><AlertTriangle size={18}/></div><span><strong>{c.id}</strong><small>{c.reference||'No reference'}</small></span><b>{money(unallocated(c))}</b></button>)}</div>:<div className="rk-inbox-empty"><div><CheckCircle size={28}/></div><strong>Inbox is clear</strong><p>Load the sample bank statement to see unmatched payments and overpayments appear here.</p><button className="rk-button rk-secondary" onClick={()=>navigate('reconcile')}>Try reconciliation <ArrowRight size={16}/></button></div>}
            </Section>
          </div>
          <Section title="Rent due" subtitle="Outstanding balances in this period" action={<button className="rk-link" onClick={()=>navigate('rent-roll')}>Full rent roll <ArrowRight size={16}/></button>}><BillTable ledger={ledger} bills={bills.filter(b=>outstanding(ledger,b)>0)} empty="All bills are fully paid."/></Section>
        </>}

        {view==='reconcile'&&<>
          <div className="rk-strip"><div><small>Unallocated balance</small><strong>{money(m.unallocated)}</strong></div><div><small>Awaiting review</small><strong>{m.queue} credits</strong></div><div><small>Accepted credits</small><strong>{ledger.credits.filter(c=>!c.reversed).length}</strong></div><div><small>Bank source</small><strong>Sample NCBA CSV</strong></div></div>
          <Section title="01 · Import sample statement" subtitle="Only an exact bill reference can allocate automatically." action={<button className="rk-button rk-secondary" onClick={()=>download('rentkenya-sample-statement.csv',SAMPLE_STATEMENT)}><Download size={17}/> Sample CSV</button>}>
            <div className="rk-import"><div className="rk-upload"><UploadCloud size={29}/><strong>Use the fictional sample file</strong><p>Try the included sample, paste a fictional CSV, or select a sample file (maximum 100 KB).</p><button className="rk-button rk-primary" onClick={()=>changeText(SAMPLE_STATEMENT)}>Load sample statement</button><label className="rk-file">Choose CSV <input aria-label="Upload sample CSV" type="file" accept=".csv,text/csv" onChange={async e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>100000){setError('Choose a sample file below 100 KB.');return;}try{changeText(await file.text());}catch{setError('The sample file could not be read.');}}}/></label></div><div className="rk-editor"><label htmlFor="statement">CSV contents</label><textarea id="statement" value={text} onChange={e=>changeText(e.target.value)} spellCheck={false} maxLength={100000} placeholder="transaction_id,date,reference,amount"/><div className="rk-editor-foot"><small>ISO dates · Positive KES amounts · Stable sample transaction IDs</small><button className="rk-button rk-primary" disabled={!text.trim()} onClick={runPreview}>Preview import <ArrowRight size={17}/></button></div></div></div>
          </Section>
          {preview&&<Section title="02 · Review import preview" subtitle="Check the allocation amounts and exceptions before applying.">
            <div className="rk-strip rk-preview-strip"><div><small>New receipts</small><strong>{previewAccepted.length}</strong></div><div><small>Incoming</small><strong>{money(previewTotal)}</strong></div><div><small>To allocate</small><strong>{money(previewAllocated)}</strong></div><div><small>Held for review</small><strong>{money(previewTotal-previewAllocated)}</strong></div></div>
            <div className="rk-table-wrap"><table><thead><tr><th>Transaction</th><th>Bill reference</th><th className="rk-num">Credit</th><th className="rk-num">Allocate</th><th>Outcome</th><th>Review detail</th></tr></thead><tbody>{preview.map(p=><tr key={p.line}><td><strong>{p.row?.id??'Row '+p.line}</strong><small>{p.row?.date??'Invalid row'}</small></td><td><code>{p.row?.reference||'—'}</code></td><td className="rk-num">{p.row?money(p.row.amount):'—'}</td><td className="rk-num">{money(p.allocated)}</td><td><Badge status={p.status}/></td><td className="rk-wrap-cell">{p.note}</td></tr>)}</tbody></table></div>
            <div className="rk-footer-actions"><span>Duplicates, invalid and conflicting records will not be imported.</span><button className="rk-button rk-primary" disabled={!previewAccepted.length} onClick={commit}><CheckCircle size={17}/> Apply {previewAccepted.length} sample {previewAccepted.length===1?'credit':'credits'}</button></div>
          </Section>}
          <Section title="03 · Exception queue" subtitle="Partial excess and unmatched credits remain unallocated.">
            {review.length?<><div className="rk-table-wrap"><table><thead><tr><th>Reference</th><th>Transaction</th><th className="rk-num">Balance</th><th>Action</th></tr></thead><tbody>{review.map(c=><tr key={c.id}><td><code>{c.reference||'No reference'}</code></td><td><strong>{c.id}</strong><small>{c.date}</small></td><td className="rk-num">{money(unallocated(c))}</td><td><button className="rk-button rk-secondary rk-small" onClick={()=>selectReview(c.id)}>Review</button></td></tr>)}</tbody></table></div>
              {selected&&unallocated(selected)>0&&<div className="rk-review-form"><div><h3>Allocate {selected.id}</h3><p>Available credit: {money(unallocated(selected))}. Check the sample reference before allocating.</p></div>{candidates.length?<><label>Unpaid bill<select value={selectedBill} onChange={e=>changeAllocation(e.target.value)}>{candidates.map(b=><option key={b.id} value={b.id}>{b.reference} · {b.tenant} · {money(outstanding(ledger,b))} due</option>)}</select></label><label>Allocation amount (KES)<input value={allocationAmount} inputMode="decimal" onChange={e=>setAllocationAmount(e.target.value)}/></label><div className="rk-review-actions"><button className="rk-button rk-secondary" onClick={()=>setSelectedCredit('')}>Cancel</button><button className="rk-button rk-primary" disabled={!allocationBill} onClick={allocate}>Confirm allocation</button></div></>:<div className="rk-warning"><Info size={18}/> No eligible unpaid bill for this receipt. Keep the excess unallocated until the landlord resolves it.</div>}</div>}
            </>:<p className="rk-empty">No unallocated credits. Import the sample statement to test the queue.</p>}
          </Section>
        </>}

        {view==='rent-roll'&&<>
          <div className="rk-strip"><div><small>Expected</small><strong>{money(m.expected)}</strong></div><div><small>Allocated</small><strong>{money(m.collected)}</strong></div><div><small>Outstanding</small><strong>{money(m.outstanding)}</strong></div><div><small>Fully paid</small><strong>{m.paid}/{m.total}</strong></div></div>
          <Section title="Rent roll" subtitle="Search by fictional tenant, unit, or payment reference.">
            <div className="rk-filters"><label className="rk-search"><Search size={18}/><input aria-label="Search rent roll" placeholder="Search tenant or reference" value={query} onChange={e=>setQuery(e.target.value)}/></label><label>Property<select value={propertyFilter} onChange={e=>setPropertyFilter(e.target.value)}><option value="all">All properties</option>{properties.map(p=><option key={p}>{p}</option>)}</select></label><label>Status<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">All statuses</option>{['Paid','Partial','Overdue','Due'].map(s=><option key={s}>{s}</option>)}</select></label></div>
            <BillTable ledger={ledger} bills={bills.filter(b=>(propertyFilter==='all'||b.property===propertyFilter)&&(statusFilter==='all'||billStatus(ledger,b)===statusFilter)&&[b.tenant,b.unit,b.reference,b.property].some(x=>x.toLowerCase().includes(query.trim().toLowerCase())))}/>
          </Section>
        </>}

        {view==='statements'&&<>
          <Section title="Sample tenant" subtitle="This is a two-month demonstration, not an official statement." action={<button className="rk-button rk-secondary" onClick={()=>download('rentkenya-demo-'+tenant+'.csv',statementCSV(ledger,tenant))}><Download size={17}/> Export CSV</button>}>
            <div className="rk-statement-select"><label>Tenant<select aria-label="Sample tenant" value={tenant} onChange={e=>setTenant(e.target.value)}>{tenants.map(b=><option key={b.tenantId} value={b.tenantId}>{b.tenant} · {b.unit}</option>)}</select></label><div><h3>{tenantRecord?.property} · {tenantRecord?.unit}</h3><p>December 2026 – January 2027</p></div></div>
            <div className="rk-strip rk-preview-strip"><div><small>Total billed</small><strong>{money(tenantPaid+tenantDue)}</strong></div><div><small>Allocated</small><strong>{money(tenantPaid)}</strong></div><div><small>Balance</small><strong>{money(tenantDue)}</strong></div></div>
            <BillTable ledger={ledger} bills={tenantBills}/>
          </Section>
          <Section title="Allocated credits" subtitle="Only active allocations to the selected tenant’s bills are included."><div className="rk-table-wrap"><table><thead><tr><th>Transaction</th><th>Booking date</th><th>Bill</th><th className="rk-num">Allocated</th></tr></thead><tbody>{ledger.credits.flatMap(c=>c.reversed?[]:c.allocations.filter(a=>tenantBills.some(b=>b.id===a.billId)).map((a,i)=><tr key={c.id+'-'+i}><td><strong>{c.id}</strong></td><td>{c.date}</td><td>{ledger.bills.find(b=>b.id===a.billId)?.reference}</td><td className="rk-num">{money(a.amount)}</td></tr>))}</tbody></table></div></Section>
        </>}

        {view==='activity'&&<>
          <Section title="Credit ledger" subtitle="Reversal is an accounting simulation, not a bank refund or transfer.">
            <div className="rk-table-wrap"><table><thead><tr><th>Transaction</th><th>Reference</th><th className="rk-num">Credit</th><th className="rk-num">Unallocated</th><th>Status</th><th>Action</th></tr></thead><tbody>{[...ledger.credits].reverse().map(c=><tr key={c.id}><td><strong>{c.id}</strong><small>{c.date}</small></td><td><code>{c.reference||'—'}</code></td><td className="rk-num">{money(c.amount)}</td><td className="rk-num">{money(unallocated(c))}</td><td><Badge status={c.reversed?'Reversed':unallocated(c)>0?'Unallocated':'Allocated'}/></td><td>{!c.reversed&&<button className="rk-button rk-secondary rk-small" onClick={()=>{setReversing(c.id);setReason('');setError('');}}>Reverse</button>}</td></tr>)}</tbody></table></div>
            {reversing&&<div className="rk-review-form"><div><h3>Reverse sample credit {reversing}</h3><p>This restores affected balances and preserves the receipt. It does not send money.</p></div><label>Reason<input value={reason} maxLength={120} onChange={e=>setReason(e.target.value)} placeholder="Sample bank reversal"/></label><div className="rk-review-actions"><button className="rk-button rk-secondary" onClick={()=>setReversing('')}>Cancel</button><button className="rk-button rk-danger" disabled={reason.trim().length<3} onClick={reverse}>Confirm reversal</button></div></div>}
          </Section>
          <Section title="Session audit trail" subtitle="Events generated by this fictional session.">
            {ledger.audit.length?<div className="rk-events">{ledger.audit.map(e=><div key={e.id}><div className="rk-metric-icon teal"><History size={18}/></div><div><strong>{e.action.toUpperCase()}</strong><p>{e.detail}</p></div><span>#{e.id}</span></div>)}</div>:<p className="rk-empty">No changes yet. Import, allocate or reverse a sample receipt to create an audit event.</p>}
          </Section>
        </>}
        <footer className="rk-footer"><span><Receipt size={15}/> RENTKENYA / FINANCE SANDBOX</span><span>Exact-reference matching · KES minor units · No live transactions</span></footer>
      </main>
    </div>
    {resetConfirm&&<div className="rk-modal-layer" role="presentation"><div className="rk-modal" role="dialog" aria-modal="true" aria-labelledby="reset-title"><h2 id="reset-title">Reset the demo?</h2><p>This discards sample imports, manual allocations and reversals in this browser session.</p><div className="rk-review-actions"><button className="rk-button rk-secondary" onClick={()=>setResetConfirm(false)}>Cancel</button><button className="rk-button rk-danger" onClick={reset}>Reset demo</button></div></div></div>}
  </div>;
}
