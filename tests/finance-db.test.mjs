import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
const migration=await readFile(new URL('../supabase/migrations/20261231192000_rentkenya_finance.sql',import.meta.url),'utf8');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
async function fixture(t){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE ROLE anon; CREATE ROLE authenticated;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 GRANT USAGE ON SCHEMA public,auth TO anon,authenticated;
 GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
 INSERT INTO auth.users VALUES ('${A}'),('${B}');`);
 await db.exec(migration);
 const role=async (id,which='authenticated')=>{await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('SET ROLE '+which);};
 const rpc=async(action,payload)=> (await db.query('SELECT public.rk_mutate($1,$2::jsonb) r',[action,JSON.stringify(payload)])).rows[0].r;
 const snapshot=async()=> (await db.query('SELECT public.rk_snapshot() r')).rows[0].r;
 await role(A);
 const seed=async(name)=>{
  const property=(await rpc('property',{name,location:'Test location'})).id;
  const unit=(await rpc('unit',{property_id:property,label:'A1'})).id;
  const tenant=(await rpc('tenant',{name:'Test tenant'})).id;
  const lease=(await rpc('lease',{unit_id:unit,tenant_id:tenant,start_date:'2026-12-01',rent_minor:2500000,due_day:5})).id;
  const source=(await rpc('source',{name:'Test source'})).id;
  await rpc('generate',{period:'2026-12-01'});
  return {property,unit,tenant,lease,source,bill:(await snapshot()).bills.find(b=>b.lease_id===lease)};
 };
 return {db,role,rpc,snapshot,seed};
}
test('owner isolation, direct writes denied, foreign links rejected, anonymous RPC unavailable',async t=>{
 const {db,role,rpc,snapshot,seed}=await fixture(t);
 const a=await seed('Owner A');await role(B);
 assert.equal((await snapshot()).properties.length,0);
 const b=await seed('Owner B');
 assert.equal((await snapshot()).properties.length,1);
 assert.equal((await snapshot()).properties[0].id,b.property);
 await assert.rejects(rpc('unit',{property_id:a.property,label:'Trespass'}));
 await assert.rejects(rpc('property',{id:a.property,name:'Trespass'}));
 await assert.rejects(rpc('lease',{unit_id:b.unit,tenant_id:a.tenant,start_date:'2027-01-01',rent_minor:100,due_day:5}));
 await assert.rejects(db.query('INSERT INTO public.rk_properties(owner_id,name) VALUES($1,$2)',[B,'Direct']));
 await assert.rejects(rpc('import',{source_id:a.source,rows:[{external_id:'x',reference:a.bill.reference,date:'2026-12-01',amount_minor:100}]}));
 await role('', 'anon');await assert.rejects(snapshot());await assert.rejects(rpc('property',{name:'Anonymous'}));
 await role(A);assert.equal((await snapshot()).properties[0].name,'Owner A');
});
test('prorated lease billing is idempotent, prevents overlapping leases and supports voiding unpaid bills',async t=>{
 const {rpc,snapshot,seed}=await fixture(t);
 const a=await seed('Test');assert.equal(a.bill.amount_minor,2500000);
 assert.equal((await rpc('generate',{period:'2026-12-01'})).created,0);
 await assert.rejects(rpc('lease',{unit_id:a.unit,tenant_id:a.tenant,start_date:'2026-12-10',rent_minor:310000,due_day:5}));
 const unit=(await rpc('unit',{property_id:a.property,label:'A2'})).id;
 const lease=(await rpc('lease',{unit_id:unit,tenant_id:a.tenant,start_date:'2026-12-16',rent_minor:310000,due_day:5})).id;
 assert.equal((await rpc('generate',{period:'2026-12-01'})).created,1);
 const bill=(await snapshot()).bills.find(b=>b.lease_id===lease);
 assert.equal(bill.amount_minor,160000);assert.equal(bill.due_date,'2026-12-16');
 await rpc('void_bill',{bill_id:bill.id,reason:'Incorrect sample bill'});
 assert.equal((await rpc('generate',{period:'2026-12-01'})).created,1);
 assert.equal((await snapshot()).bills.filter(b=>b.lease_id===lease&&!b.voided_at).length,1);
});
test('exact-reference import is atomic, duplicate-safe, capped, and reversal preserves evidence',async t=>{
 const {rpc,snapshot,seed}=await fixture(t);
 const a=await seed('Test');
 const row={external_id:'BANK-A',reference:a.bill.reference,date:'2026-12-05',amount_minor:1000000};
 const wrong={external_id:'BAD',reference:a.bill.reference,date:'2026-12-05',amount_minor:-2};
 await assert.rejects(rpc('import',{source_id:a.source,rows:[row,wrong]}));
 assert.equal((await snapshot()).receipts.length,0);
 let r=await rpc('import',{source_id:a.source,rows:[row,row,{...row,external_id:'BANK-B',amount_minor:2000000},{...row,external_id:'UNKNOWN',reference:'',amount_minor:700000}]});
 assert.deepEqual(r.rows.map(x=>x.status),['partial','duplicate','partial','unallocated']);
 let s=await snapshot();assert.equal(s.receipts.length,3);
 assert.equal(s.allocations.reduce((n,a)=>n+a.amount_minor,0),2500000);
 assert.equal((await rpc('import',{source_id:a.source,rows:[row]})).created,0);
 r=await rpc('import',{source_id:a.source,rows:[{...row,external_id:'CONFLICT'},{...row,external_id:'CONFLICT',amount_minor:99}]});
 assert.deepEqual(r.rows.map(x=>x.status),['conflict','conflict']);assert.equal(r.created,0);
 const receipt=s.receipts.find(r=>r.external_id==='BANK-A');
 await assert.rejects(rpc('void_bill',{bill_id:a.bill.id,reason:'Cannot void active credit'}));
 await rpc('reverse',{receipt_id:receipt.id,reason:'Bank confirmed reversal'});
 s=await snapshot();assert.ok(s.receipts.find(r=>r.id===receipt.id).reversed_at);
 assert.equal(s.allocations.length,2);
 await assert.rejects(rpc('reverse',{receipt_id:receipt.id,reason:'Must not reverse twice'}));
 assert.equal(s.audit.filter(e=>e.action==='reverse').length,1);
});
test('manual allocation cannot cross owners or over-allocate; residual credit stays with its tenant',async t=>{
 const {role,rpc,snapshot,seed}=await fixture(t);
 const a=await seed('A');
 const unit=(await rpc('unit',{property_id:a.property,label:'A2'})).id;
 const tenant=(await rpc('tenant',{name:'Second tenant'})).id;
 const lease=(await rpc('lease',{unit_id:unit,tenant_id:tenant,start_date:'2026-12-01',rent_minor:1800000,due_day:5})).id;
 await rpc('generate',{period:'2026-12-01'});
 const second=(await snapshot()).bills.find(b=>b.lease_id===lease);
 const result=await rpc('import',{source_id:a.source,rows:[
 {external_id:'EXCESS',reference:a.bill.reference,date:'2026-12-05',amount_minor:3000000},
 {external_id:'OPEN',reference:'',date:'2026-12-05',amount_minor:500000}
 ]});
 const [excess,open]=result.rows.map(r=>r.receipt_id);
 await assert.rejects(rpc('allocate',{receipt_id:excess,bill_id:second.id,amount_minor:100000}));
 await assert.rejects(rpc('allocate',{receipt_id:open,bill_id:second.id,amount_minor:500001}));
 await rpc('allocate',{receipt_id:open,bill_id:second.id,amount_minor:500000});
 await assert.rejects(rpc('allocate',{receipt_id:open,bill_id:second.id,amount_minor:1}));
 await role(B);const b=await seed('B');
 await assert.rejects(rpc('allocate',{receipt_id:excess,bill_id:b.bill.id,amount_minor:1}));
 await assert.rejects(rpc('void_bill',{bill_id:a.bill.id,reason:'Cross owner'}));
 await assert.rejects(rpc('reverse',{receipt_id:open,reason:'Cross owner'}));
});
test('property and unit management plus maintenance records are owner-persistent and scoped',async t=>{
 const {role,rpc,snapshot,seed}=await fixture(t);
 const a=await seed('Original');
 await rpc('property',{id:a.property,name:'Updated',location:'Juja',property_type:'mixed',address:'Test address',description:'Test description'});
 await rpc('unit',{id:a.unit,label:'A-01',asking_rent_minor:2500000,condition:'maintenance'});
 const job=(await rpc('maintenance',{unit_id:a.unit,title:'Repair tap',details:'Synthetic test',priority:'urgent'})).id;
 await rpc('maintenance_status',{id:job,status:'resolved'});
 let s=await snapshot();assert.equal(s.properties[0].name,'Updated');assert.equal(s.properties[0].property_type,'mixed');
 assert.equal(s.units[0].condition,'maintenance');assert.ok(s.maintenance[0].resolved_at);
 await role(B);assert.equal((await snapshot()).maintenance.length,0);
 await assert.rejects(rpc('maintenance_status',{id:job,status:'open'}));
 await assert.rejects(rpc('maintenance',{unit_id:a.unit,title:'Cross owner'}));
 await role(A);await rpc('maintenance_status',{id:job,status:'open'});
 assert.equal((await snapshot()).maintenance[0].resolved_at,null);
});
