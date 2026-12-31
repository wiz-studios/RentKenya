import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join,extname,resolve} from 'node:path';
import {chromium} from 'playwright';

const root=resolve('dist-demo');
async function start(t){
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const path=resolve(join(root,url.pathname==='/'?'index.html':url.pathname.slice(1)));
    if(!path.startsWith(root+'/')){res.writeHead(404).end();return;}
    try{
      const body=await readFile(path);
      const type={'.html':'text/html','.js':'text/javascript','.css':'text/css'}[extname(path)]??'application/octet-stream';
      res.writeHead(200,{'content-type':type}).end(body);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>{server.close(done);server.closeAllConnections();}));
  const browser=await chromium.launch({executablePath:process.env.RENT_BROWSER_EXECUTABLE||undefined});
  t.after(()=>browser.close());
  return {browser,origin:'http://127.0.0.1:'+server.address().port};
}
async function go(page,name,mobile=false){
  if(mobile)await page.getByRole('button',{name:'Toggle navigation'}).click();
  await page.locator('.rk-sidebar nav').getByRole('button',{name}).click();
}
async function assertWidth(page){assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal page overflow');}

test('desktop sandbox imports, reviews, exports and reverses without contacting a bank', {timeout:60000},async t=>{
  const {browser,origin}=await start(t);
  const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true});
  page.setDefaultTimeout(12000);
  const outside=[],errors=[];
  page.on('request',r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);
  await page.getByRole('heading',{name:'Rent operations'}).waitFor();
  assert.match(await page.locator('.rk-hero h2').innerText(),/32,000.00/);
  await assertWidth(page);
  if(process.env.RENT_SCREENSHOTS)await page.screenshot({path:'../rent-overview.png',fullPage:true});
  await go(page,/Reconciliation/);
  await page.getByRole('button',{name:'Load sample statement'}).click();
  await page.getByRole('button',{name:'Preview import'}).click();
  assert.equal(await page.locator('tr').filter({hasText:'Already imported; no second credit.'}).count(),1);
  await page.getByRole('button',{name:'Apply 4 sample credits'}).click();
  await page.getByRole('status').filter({hasText:'4 sample credits applied'}).waitFor();
  assert.equal(await page.locator('.rk-panel').filter({hasText:'03 · Exception queue'}).locator('tbody tr').count(),2);
  if(process.env.RENT_SCREENSHOTS){await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:'../rent-reconcile.png',fullPage:true});}
  await page.getByRole('button',{name:'Preview import'}).click();
  assert.equal(await page.getByRole('button',{name:'Apply 0 sample credits'}).isDisabled(),true);
  const row=page.locator('tr').filter({hasText:'DEMO-104'}).filter({has:page.getByRole('button',{name:'Review',exact:true})});
  await row.getByRole('button',{name:'Review',exact:true}).click();
  await page.getByLabel('Unpaid bill').selectOption('A102-2027-01');
  await page.getByRole('button',{name:'Confirm allocation'}).click();
  await page.getByRole('status').filter({hasText:'Sample credit allocated'}).waitFor();
  await go(page,'Overview');
  assert.match(await page.locator('.rk-hero h2').innerText(),/95,000.00/);
  await go(page,'Credits & audit');
  await page.locator('tr').filter({hasText:'DEMO-101'}).getByRole('button',{name:'Reverse',exact:true}).click();
  await page.getByLabel('Reason').fill('Sample bank reversal');
  await page.getByRole('button',{name:'Confirm reversal'}).click();
  await page.getByRole('status').filter({hasText:'Sample receipt reversed'}).waitFor();
  await go(page,'Overview');
  assert.match(await page.locator('.rk-hero h2').innerText(),/80,000.00/);
  await go(page,'Statements');
  await page.getByLabel('Sample tenant',{exact:true}).selectOption('T001');
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export CSV'}).click();
  const file=await download;
  assert.equal(file.suggestedFilename(),'rentkenya-demo-T001.csv');
  const csv=await readFile(await file.path(),'utf8');
  assert.match(csv,/RK-A101-202701/);assert.doesNotMatch(csv,/RK-A102/);
  await go(page,'Rent roll');
  await page.getByLabel('Search rent roll').fill('RK-A101');
  assert.equal(await page.locator('tbody tr').count(),1);
  await page.getByRole('button',{name:'Reset workspace'}).click();
  await page.getByRole('button',{name:'Reset demo'}).click();
  await go(page,'Overview');
  assert.match(await page.locator('.rk-hero h2').innerText(),/32,000.00/);
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
});

test('mobile widths keep controls usable and sample file upload local',{timeout:60000},async t=>{
  const {browser,origin}=await start(t);
  for(const width of [320,390]){
    const page=await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true});
    await page.goto(origin);await assertWidth(page);
    if(process.env.RENT_SCREENSHOTS&&width===390)await page.screenshot({path:'../rent-mobile.png',fullPage:true});
    await go(page,/Reconciliation/,true);await assertWidth(page);
    await page.getByLabel('Upload sample CSV').setInputFiles({name:'sample.csv',mimeType:'text/csv',buffer:Buffer.from('transaction_id,date,reference,amount\nMOBILE-01,2027-01-05,RK-A102-202701,25.50')});
    await page.getByRole('button',{name:'Preview import'}).click();
    await page.getByRole('button',{name:'Apply 1 sample credit'}).click();
    await page.getByRole('status').filter({hasText:'1 sample credits applied'}).waitFor();
    await assertWidth(page);
    await go(page,'Rent roll',true);await assertWidth(page);
    await page.close();
  }
});
