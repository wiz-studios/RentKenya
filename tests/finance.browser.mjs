import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {PGlite} from '@electric-sql/pglite';
import {chromium} from 'playwright';
const owner='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';
const admin='33333333-3333-4333-8333-333333333333';
const host='https://epatonritlvwlgsmacin.supabase.co';
function identity(id,email){return {id,aud:'authenticated',role:'authenticated',email,created_at:'2026-12-01T00:00:00Z',app_metadata:{provider:'email',providers:['email']},user_metadata:{}};}
function session(user){const b=x=>Buffer.from(JSON.stringify(x)).toString('base64url');return {access_token:b({alg:'HS256',typ:'JWT'})+'.'+b({sub:user.id,role:'authenticated',aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600})+'.test',refresh_token:'local-test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};}
test('landlord UI persists properties, units, tenant leases, bills, incoming credits and maintenance through the real PostgreSQL RPC', {timeout:120000},async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);CREATE ROLE anon;CREATE ROLE authenticated;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 GRANT USAGE ON SCHEMA public,auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
 INSERT INTO auth.users VALUES ('${owner}','owner@example.invalid',now()),('${second}','second@example.invalid',now()),('${admin}','admin@example.invalid',now());`);
 await db.exec(await readFile('supabase/migrations/20261231192000_rentkenya_finance.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261231195000_rentkenya_platform.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261231202500_rentkenya_bulk_units.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261231203500_rentkenya_charge_ledger.sql','utf8'));
 await db.exec(`INSERT INTO public.rk_landlord_accounts(owner_id,status) VALUES ('${owner}','approved'); INSERT INTO public.rk_platform_admins(user_id) VALUES ('${admin}');`);
 const portProbe=createServer();await new Promise(done=>portProbe.listen(0,'127.0.0.1',done));const port=portProbe.address().port;await new Promise(done=>portProbe.close(done));
 const origin='http://127.0.0.1:'+port;
 const server=spawn(process.execPath,[resolve('node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(port)],{stdio:['ignore','pipe','pipe'],env:{...process.env,NEXT_TELEMETRY_DISABLED:'1'}});
 let serverOutput='';server.stdout.on('data',d=>serverOutput+=d);server.stderr.on('data',d=>serverOutput+=d);t.after(()=>{server.kill();});
 let ready=false;for(let i=0;i<120;i++){try{const response=await fetch(origin);if(response.ok){const csp=response.headers.get('content-security-policy')||'';assert.match(csp,/nonce-/);assert.match(csp,/strict-dynamic/);ready=true;break;}}catch(e){if(e instanceof assert.AssertionError)throw e;}if(server.exitCode!==null)throw Error(serverOutput);await new Promise(r=>setTimeout(r,250));}assert.ok(ready,serverOutput);
 const nonces=new Set();
 for(const path of ['/','/admin','/finance/index.html']){
   const response=await fetch(origin+path);assert.ok(response.ok,path);
   const csp=response.headers.get('content-security-policy')||'';
   const nonce=csp.match(/'nonce-([^']+)'/)?.[1];assert.ok(nonce,path);
   const html=await response.text();assert.ok(html.includes('nonce="'+nonce+'"'),path+' hydration scripts need the request nonce');
   assert.match(csp,/frame-ancestors 'none'/);assert.doesNotMatch(csp,/script-src[^;]*unsafe-inline/);
   assert.match(response.headers.get('cache-control')||'',/no-store/);nonces.add(nonce);
 }assert.equal(nonces.size,3,'Each route request must receive a unique CSP nonce');
 const browser=await chromium.launch({executablePath:process.env.RENT_BROWSER_EXECUTABLE||undefined});t.after(()=>browser.close());
 let serial=Promise.resolve();
 async function setupPage(id,email,width=1440,expected='Overview'){
  const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
  const user=identity(id,email);
  const outside=[];
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin===origin||u.protocol==='blob:'||u.protocol==='data:')return route.continue();
   if(u.origin!==host){outside.push(u.origin);return route.abort();}
   const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*','content-type':'application/json'};
   if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
   const reply=(json,status=200)=>route.fulfill({status,headers,body:JSON.stringify(json)});
   if(u.pathname.endsWith('/auth/v1/token'))return reply(session(user));
   if(u.pathname.endsWith('/auth/v1/user'))return reply(user);
   if(u.pathname.endsWith('/auth/v1/logout'))return route.fulfill({status:204,headers});
   if(u.pathname.includes('/rest/v1/rpc/')){
     const action=u.pathname.split('/').at(-1);
     const auth=route.request().headers().authorization;
     if(!auth?.startsWith('Bearer '))return reply({message:'Authentication missing'},401);
     const data=route.request().postDataJSON()||{};
     const run=async()=>{
      try{
       await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('SET ROLE authenticated');
       const r=action==='rk_units_bulk'?await db.query('SELECT public.rk_units_bulk($1,$2::jsonb) AS r',[data.p_property,JSON.stringify(data.p_units)]):action==='rk_mutate'?await db.query('SELECT public.rk_mutate($1,$2::jsonb) AS r',[data.p_action,JSON.stringify(data.p_payload)]):action==='rk_admin_status'?await db.query('SELECT public.rk_admin_status($1,$2,$3) AS r',[data.p_owner,data.p_status,data.p_reason]):['rk_snapshot','rk_account','rk_admin_snapshot'].includes(action)?await db.query('SELECT public.'+action+'() AS r'):(()=>{throw Error('Unexpected RPC')})();
       return reply(r.rows[0].r);
      }catch(e){return reply({message:e.message,code:e.code},400);}
     };
     serial=serial.then(run,run);return serial;
   }
   return reply({message:'Unrecognized test endpoint'},404);
  });
  const page=await context.newPage();page.setDefaultTimeout(12000);
  await page.goto(origin+(id===admin?'/admin':''));
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password',{exact:true}).fill('SyntheticPasswordOnly!123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('heading',{name:expected,exact:true}).waitFor();
  if(expected==='Overview')await page.getByText('Get started with your first property').waitFor();
  assert.deepEqual(outside,[]);
  return {page,context,outside};
 }
 const {page,outside}=await setupPage(owner,'owner@example.invalid');
 const nav=async name=>page.locator('.rk-sidebar nav').getByRole('button',{name,exact:true}).click();
 const status=async text=>page.getByRole('status').filter({hasText:text}).waitFor();
 await nav('Properties & units');
 await page.getByLabel('Property name').fill('Test Court');
 await page.getByLabel('Town / county').fill('Test Town');
 await page.getByRole('button',{name:'Add property',exact:true}).click();await status('Property saved.');
 await page.getByRole('heading',{name:'Units · Test Court'}).waitFor();
 await page.getByRole('button',{name:'Add single unit',exact:true}).click();await page.getByLabel('Unit number / name').fill('U01');await page.getByLabel('Asking rent (KES)').fill('25000');
 await page.getByRole('button',{name:'Add unit',exact:true}).click();await status('Unit saved.');
 await page.getByRole('button',{name:'Add multiple units',exact:true}).click();
 await page.getByLabel('Prefix (optional)').fill('A-');await page.getByLabel('Number of units').fill('3');await page.getByLabel('Number padding').selectOption('3');await page.getByLabel('Default asking rent (KES)').fill('15000');
 await page.getByRole('button',{name:'Generate preview'}).click();
 assert.equal(await page.getByLabel('Unit name 1',{exact:true}).inputValue(),'A-001');
 await page.getByLabel('Unit rent 2',{exact:true}).fill('17000');
 await page.getByRole('button',{name:'Add 3 units',exact:true}).click();await status('3 units added successfully.');
 await page.getByText('A-002',{exact:true}).waitFor();assert.match(await page.locator('tr').filter({hasText:'A-002'}).innerText(),/17,000.00/);
 await page.getByRole('button',{name:'Paste unit names'}).click();await page.getByLabel('Unit names, one per line').fill('U01\nCustom Studio');
 await page.getByRole('button',{name:'Generate preview'}).click();await page.getByText('Already exists at this property').waitFor();assert.equal(await page.getByRole('button',{name:'Add 2 units'}).isEnabled(),false);
 await page.getByLabel('Unit name 1',{exact:true}).fill('Ground 01');await page.getByRole('button',{name:'Add 2 units'}).click();await status('2 units added successfully.');
 await page.getByText('Custom Studio',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Edit',exact:true}).click();await page.getByLabel('Property name').fill('Updated Court');await page.getByRole('button',{name:'Save changes'}).click();
 await page.getByRole('heading',{name:'Units · Updated Court'}).waitFor();
 if(process.env.RENT_SCREENSHOTS)await page.screenshot({path:'../live-property-local.png',fullPage:true});
 await nav('Tenants & leases');await page.getByLabel('Tenant name').fill('Test Resident');await page.getByRole('button',{name:'Add tenant'}).click();await status('Tenant saved.');
 await page.getByLabel('Start date').fill('2026-12-01');
 await page.locator('select[name="tenant_id"]').selectOption({label:'Test Resident'});
 await page.locator('select[name="unit_id"]').selectOption({index:1});
 const chosenUnit=await page.locator('select[name="unit_id"]').inputValue();
 await page.getByLabel('Agreed monthly rent (KES)').fill('25000');
 await page.getByRole('button',{name:'Create lease'}).click();await status('Lease created.');await page.locator('select[name="unit_id"] option[value="'+chosenUnit+'"]').waitFor({state:'detached'});
 await nav('Rent bills');await page.getByLabel('Billing month').fill('2026-12');
 await page.getByRole('button',{name:'Generate rent bills'}).click();await status('1 new bill');
 const ref=await page.locator('tbody code').first().innerText();assert.match(ref,/^RK-/);
 await page.locator('select[name="lease_id"]').selectOption({index:1});
 await page.locator('select[name=charge_type]').selectOption('security_deposit');
 await page.getByLabel('Charge amount (KES)').fill('25000');
 await page.getByLabel('Charge due date').fill('2026-12-05');
 await page.getByRole('button',{name:'Issue charge'}).click();await status('Charge issued.');
 const depositRow=page.locator('tr').filter({hasText:'Refundable deposit'});await depositRow.waitFor();
 const depositRef=await depositRow.locator('code').innerText();assert.notEqual(ref,depositRef);
 assert.match(await page.locator('.rk-strip').first().innerText(),/Rent billed[\s\S]*25,000.00/);

 await nav('Reconciliation');await page.getByLabel('Source nickname').fill('Test source');await page.locator('select[name=kind]').selectOption('mpesa_paybill');await page.getByLabel('Receiving account / Paybill / Till (optional)').fill('424242');await page.getByRole('button',{name:'Add payment source'}).click();await status('Payment source added');
 await page.getByLabel('Statement CSV').fill('transaction_id,date,reference,amount\nLOCAL-TEST-1,2026-12-05,'+ref+',10000.00');
 await page.getByRole('button',{name:'Preview import'}).click();
 await page.getByRole('button',{name:'Apply imported credits'}).click();await status('Statement processed.');
 await page.getByLabel('Transaction / receipt ID').fill('LOCAL-DEPOSIT-1');await page.getByLabel('Payment date').fill('2026-12-05');
 await page.getByLabel('Bill / charge reference (optional)').fill(depositRef);await page.getByLabel('Amount received (KES)').fill('25000');
 await page.getByRole('button',{name:'Record confirmed payment'}).click();await status('Payment outcome: matched');

 await nav('Rent bills');assert.match(await page.locator('tbody').innerText(),/10,000.00/);assert.match(await page.locator('.charge-summary').innerText(),/25,000.00 received/);
 await nav('Maintenance');await page.locator('select[name="unit_id"]').selectOption({index:1});await page.getByLabel('Issue',{exact:true}).fill('Test fixture repair');await page.getByRole('button',{name:'Add maintenance request'}).click();await status('Maintenance request recorded.');
 await page.getByLabel('Status for Test fixture repair').selectOption('resolved');await status('Maintenance status updated.');
 await page.goto(origin+'/finance/index.html');await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();await nav('Properties & units');await page.getByRole('heading',{name:'Units · Updated Court'}).waitFor();
 const other=await setupPage(second,'second@example.invalid',390,'Landlord approval pending');
 const platform=await setupPage(admin,'admin@example.invalid',1440,'Platform dashboard');
 await platform.page.getByText('second@example.invalid',{exact:true}).waitFor();
 assert.equal(await platform.page.getByText('Updated Court',{exact:true}).count(),0);
 const row=platform.page.locator('tr').filter({hasText:'second@example.invalid'});
 await row.getByRole('button',{name:'Approve',exact:true}).click();
 await platform.page.getByLabel('Administrative reason').fill('Local verified fixture');
 await platform.page.getByRole('button',{name:'Confirm change'}).click();
 await platform.page.getByRole('status').filter({hasText:'Landlord access approved.'}).waitFor();
 await other.page.getByRole('button',{name:'Refresh access status'}).click();
 await other.page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
 assert.ok(await other.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await other.page.getByRole('button',{name:'Toggle navigation'}).click();
 await other.page.locator('.rk-sidebar nav').getByRole('button',{name:'Properties & units'}).click();
 await other.page.getByText('No properties added yet.').waitFor();
 assert.equal(await other.page.getByText('Updated Court').count(),0);assert.deepEqual(outside,[]);
 await row.getByRole('button',{name:'Suspend',exact:true}).click();
 await platform.page.getByLabel('Administrative reason').fill('Local suspension test');
 await platform.page.getByRole('button',{name:'Confirm change'}).click();
 await platform.page.getByRole('status').filter({hasText:'Landlord access suspended.'}).waitFor();
 await other.page.reload();await other.page.getByRole('heading',{name:'Landlord account suspended'}).waitFor();
 assert.equal(await other.page.getByText('Properties & units').count(),0);
});
