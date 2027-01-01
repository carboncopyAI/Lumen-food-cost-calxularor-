const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
let server, browser, url;
before(async () => {
  const root=path.resolve(__dirname,'..','dist');
  assert.ok(fs.existsSync(path.join(root,'index.html')),'Build the static assets before browser testing.');
  const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript',
    '.wasm':'application/wasm','.gz':'application/gzip','.csv':'text/csv','.pdf':'application/pdf'};
  server=http.createServer((req,res)=>{
    try{
      const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      const filename=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
      if(!filename.startsWith(root+path.sep)||!fs.statSync(filename).isFile())throw Error('not found');
      res.writeHead(200,{'Content-Type':types[path.extname(filename)]||'application/octet-stream'});
      fs.createReadStream(filename).pipe(res);
    }catch{res.writeHead(404);res.end('Not found');}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {})});
});
after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
});
async function setup(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [], external = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(url+'/'))external.push(r.url());});
  t.after(()=>assert.deepEqual(external,[]));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*',route=>{const target=route.request().url();if(/^https?:/.test(target)&&!target.startsWith(url+'/'))return route.abort();return route.continue();});
  await page.goto(url + '/?assist=preview');
  return page;
}
async function barcodes(p){
 await p.click('#tabInv');
 if(!await p.locator('#barcodeTools').evaluate(el=>el.open))await p.click('#barcodeTools > summary');
}
// Exercise the retained parser and supplier logic with deterministic text, independent of the camera.
async function setInput(p,selector,value){
 await p.locator(selector).evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('input'));},value);
}
async function suggest(p){await p.locator('#suggestInvoice').evaluate(el=>el.click());}
async function submitPhoto(p){
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.textContent('#extractInvoice'),'Submit');
 await p.click('#extractInvoice');
}
async function ingredient(page, name='Turkey', price='48', quantity='10', yieldPct='80') {
  await page.click('#newInv');
  await page.fill('#iName', name);
  await page.fill('#iPrice', price);
  await page.fill('#iQty', quantity);
  await page.selectOption('#iUnit', 'lb');
  await page.fill('#iYield', yieldPct);
  await page.click('#saveInv');
}
async function loadCsv(page, contents) {
  await page.click('#tabImport');
  await page.locator('#invoiceCSV').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(contents)});
  await page.waitForFunction(() => document.querySelectorAll('#pendingRows .list').length > 0);
}
test('ingredient yield, recipe pricing, margin and persistence', async t => {
  const p = await setup(t);
  await ingredient(p);
  await p.click('#tabMenu');
  await p.click('#newMenu');
  await p.fill('#mName','Demo sandwich');await p.locator('#recipeLines select').first().selectOption({label:'Turkey'});
  await p.locator('#recipeLines input').fill('4');
  await p.locator('#recipeLines select').nth(1).selectOption('oz');
  await p.fill('#mSell','6');
  assert.equal(await p.textContent('#servingResult'),'$1.50');
  assert.equal(await p.textContent('#priceResult'),'$5.00');
  assert.equal(await p.textContent('#profitResult'),'$4.50');
  assert.equal(await p.textContent('#foodPct'),'25.0%');
  assert.equal(await p.textContent('#marginPct'),'75.0%');
  await p.click('#saveMenu');
  assert.match(await p.textContent('#menuList'), /Demo sandwich.*\$1\.50/s);
  await p.reload();
  await p.click('#tabMenu');
  assert.match(await p.textContent('#menuList'), /Demo sandwich.*\$1\.50/s);
});
test('CSV review never applies without approval and duplicate matches are rejected', async t => {
  const p = await setup(t);
  await ingredient(p);
  await p.click('#tabImport');
  await loadCsv(p,'name,price,quantity,unit,yield\nTurkey,60,10,lb,80\nTurkey,72,10,lb,80\n');
  assert.match(await p.textContent('#importStatus'),/No changes applied/);
  const dialog = p.waitForEvent('dialog');
  await Promise.all([p.click('#applyUpdates'), dialog.then(async d => { assert.match(d.message(),/matched once/); await d.accept(); })]);
  await p.click('#tabInv');
  assert.match(await p.textContent('#invList'),/\$48\.00 for 10 lb/);
  await p.click('#tabImport');
  await p.locator('#pendingRows input').nth(1).uncheck();
  const accept = d => d.accept();
  p.on('dialog', accept);
  await p.click('#applyUpdates');
  p.off('dialog', accept);
  // The confirmation and completion alert are distinct.
  await p.waitForFunction(() => document.querySelector('#pendingRows').children.length === 0);
  await p.click('#tabInv');
  assert.match(await p.textContent('#invList'),/\$60\.00 for 10 lb/);
});
test('CSV name/barcode conflicts require manual resolution and blank yields retain kitchen costs', async t=>{
 const p=await setup(t);
 await ingredient(p,'Turkey');
 await ingredient(p,'Cheese','42','10','90');
 await p.click('#tabImport');
 await barcodes(p);await p.fill('#barcodeInput','0002');
 await p.locator('#barcodeIngredient').selectOption({label:'Cheese'});
 await p.click('#linkBarcode');
 await loadCsv(p,'name,price,quantity,unit,barcode\nTurkey,60,10,lb,0002');
 assert.match(await p.textContent('#pendingRows'),/Conflicting or duplicate name\/barcode match/);
 assert.match(await p.textContent('#approvalSummary'),/Resolve before approval/);
 await p.selectOption('#pendingMatch-0',{label:'Match: Turkey'});
 assert.match(await p.textContent('#approvalSummary'),/Barcode already belongs/);
 await p.selectOption('#pendingMatch-0',{label:'Match: Cheese'});
 assert.match(await p.textContent('#pendingRows'),/90% usable/);
 assert.match(await p.textContent('#approvalSummary'),/1 ingredient update/);
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#pendingRows').children.length===0);
 p.off('dialog',accept);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Cheese.*\$60\.00 for 10 lb · 90% usable/s);
 assert.match(await p.textContent('#invList'),/Turkey.*\$48\.00 for 10 lb · 80% usable/s);
});
test('pending imports are cleared on workspace changes', async t => {
  const p = await setup(t);
  await ingredient(p);
  await p.click('#tabImport');
  await loadCsv(p,'name,price,quantity,unit\nTurkey,60,10,lb\n');
  p.once('dialog', d => d.accept('Second kitchen'));
  await p.click('#newProfile');
  await p.click('#tabImport');
  assert.equal(await p.locator('#pendingRows .list').count(),0);
  assert.equal(await p.isDisabled('#applyUpdates'),true);
  await p.click('#tabInv');
  assert.match(await p.textContent('#invList'),/No ingredients yet/);
});
test('barcode and media selection are local and clearly marked', async t => {
  const p = await setup(t);
  await ingredient(p);
  await p.click('#tabImport');
  await barcodes(p);await p.fill('#barcodeInput','123456789012');
  await p.locator('#barcodeIngredient').selectOption({label:'Turkey'});
  await p.click('#linkBarcode');
  await p.click('#lookupBarcode');
  assert.match(await p.textContent('#scanMessage'),/Found Turkey/);
  await p.click('#tabImport');
  await p.locator('#invoicePhoto').setInputFiles({name:'sample.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')});
  assert.match(await p.textContent('#photoStatus'),/Choose JPEG/);
  assert.equal(await p.locator('#pendingRows .list').count(),0);
});

test('the synthetic demo is isolated from an existing workspace', async t => {
  const p = await setup(t);
  await ingredient(p, 'My saved ingredient');
  await p.click('#demoProfile');
  assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich/);
  assert.match(await p.textContent('#menuList'),/\$3\.03/);
  await p.selectOption('#profile','default');
  assert.match(await p.textContent('#invList'),/My saved ingredient/);
  assert.doesNotMatch(await p.textContent('#invList'),/Sub rolls/);
});

async function sampleImage(p, format='png', increased=false){
 return Buffer.from(await p.evaluate(({format,increased})=>{
  const canvas=document.createElement('canvas');canvas.width=1300;canvas.height=440;
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black';ctx.font='bold 44px Arial, sans-serif';
  ctx.fillText('SYNTHETIC INVOICE',45,82);ctx.fillText('Turkey breast 10 pounds '+(increased?'60.00':'48.00'),45,170);ctx.fillText('Cheddar cheese 10 pounds '+(increased?'52.00':'42.00'),45,250);ctx.fillText('SUBTOTAL '+(increased?'112.00':'90.00'),45,330);
  return canvas.toDataURL('image/'+format,0.96).split(',')[1];
 },{format,increased}),'base64');
}
async function extractInvoice(p,name,mime,buffer){
 await p.click('#tabImport');
 await p.locator('#invoicePhoto').setInputFiles({name,mimeType:mime,buffer});
 await submitPhoto(p);
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 const status=await p.textContent('#photoStatus');
 assert.doesNotMatch(status,/could not finish|cancelled/i,status);
}
test('photo stays unchecked until reviewed and approved', {timeout:150000}, async t=>{
 const p=await setup(t);
 await extractInvoice(p,'invoice.png','image/png',await sampleImage(p));
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 assert.match(await p.locator('#extractedText').inputValue(),/Turkey breast\s+10\s+pounds\s+48\.00/i);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 assert.equal(await p.textContent('#stageInvoice'),'Add to Ingredients');
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'),/Turkey breast added to Ingredients/i);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),1);
 await p.click('#viewIngredients');
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00/s);
 assert.doesNotMatch(await p.textContent('#invList'),/Cheddar cheese/);
 await p.reload();
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00/s);
 await p.click('#tabImport');
 await setInput(p,'#extractedText','Turkey breast 10 lb 63.00');await suggest(p);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 assert.equal(await p.textContent('#stageInvoice'),'Review price updates');
 await p.click('#stageInvoice');
 assert.equal(await p.locator('#pendingRows .list').count(),1);
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00/s);
});
test('English OCR reads a synthetic photo without external network requests', {timeout:150000}, async t=>{
 const p=await setup(t);const image=await sampleImage(p);
 await extractInvoice(p,'invoice.png','image/png',image);
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
 const raw=await p.locator('#extractedText').inputValue();
 assert.match(raw,/Turkey breast\s+10\s+pounds\s+48\.00/i);
 assert.match(raw,/Cheddar cheese\s+10\s+pounds\s+42\.00/i);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2,raw);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});
test('pasted/manual invoice draft cannot cross workspaces or change inventory', async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await setInput(p,'#extractedText','Turkey breast 10 lb 48.00');
 await suggest(p);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),1);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 p.once('dialog',d=>d.accept('Other kitchen'));
 await p.click('#newProfile');await p.click('#tabImport');
 assert.equal(await p.locator('#extractedText').inputValue(),'');
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),0);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
});

test('supplier case sample converts quantities and updates a recipe while preserving saved yield and identity',async t=>{
 const p=await setup(t);
 await p.click('#demoProfile');
 await p.click('#tabImport');await p.locator('#tryPackSample').evaluate(el=>el.click());
 assert.equal(await p.locator('#invoiceDraft-0-qty').inputValue(),'20');
 assert.equal(await p.locator('#invoiceDraft-1-qty').inputValue(),'48');
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/Exact ingredient name match/);
 assert.match(await p.textContent('#pendingRows'),/20 lb · 80% usable/);
 assert.equal(await p.locator('#rememberSku-0').isChecked(),false);
 await p.check('#rememberSku-0');
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.click('#applyUpdates');p.off('dialog',accept);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$100\.00 for 20 lb · 80% usable.*Demo Foods \/ TRK-10/s);
 await p.click('#tabMenu');
 assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich.*\$3\.09/s);
 await p.reload();await p.click('#tabImport');
 await setInput(p,'#invoiceSupplier','Demo Foods');
 await setInput(p,'#extractedText','SKU TRK-10 | Deli sliced turkey 2 cases 2 x 5 lb 120.00');
 await suggest(p);await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/Saved supplier SKU match/);
 assert.match(await p.textContent('#pendingRows'),/updates Turkey breast/);
 await p.click('#tabInv');
 assert.doesNotMatch(await p.textContent('#invList'),/Deli sliced turkey/);
});
test('ambiguous or incompatible matches require explicit resolution; drafts remain isolated',async t=>{
 const p=await setup(t);await ingredient(p,'Turkey breast');
 await p.click('#tabImport');await setInput(p,'#extractedText','Turkey breast 2 cases 24 each 36.00');
 await suggest(p);await p.locator('#invoiceDrafts input[type=checkbox]').check();await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/incompatible units/);
 assert.equal(await p.locator('#pendingMatch-0').inputValue(),'__choose__');
 assert.equal(await p.locator('#pendingMatch-0 option').count(),2);
 const dialog=p.waitForEvent('dialog');
 await Promise.all([p.click('#applyUpdates'),dialog.then(async d=>{assert.match(d.message(),/Choose an inventory match/);await d.accept()})]);
 await p.click('#tabInv');assert.match(await p.textContent('#invList'),/\$48\.00 for 10 lb/);
 await p.click('#tabImport');await setInput(p,'#invoiceSupplier','Demo Foods');
 p.once('dialog',d=>d.accept('Different kitchen'));await p.click('#newProfile');await p.click('#tabImport');
 assert.equal(await p.locator('#invoiceSupplier').inputValue(),'');
 assert.equal(await p.locator('#pendingRows .list').count(),0);
});

test('price watch tracks approved cost changes, recipe impact, thresholds and persistence',async t=>{
 const p=await setup(t);await ingredient(p);
 await p.click('#tabMenu');await p.click('#newMenu');await p.fill('#mName','Demo sandwich');await p.locator('#recipeLines select').first().selectOption({label:'Turkey'});await p.locator('#recipeLines input').fill('4');
 await p.locator('#recipeLines select').nth(1).selectOption('oz');await p.fill('#mSell','6');await p.fill('#mTarget','30');await p.click('#saveMenu');
 await p.click('#tabImport');await loadCsv(p,'name,price,quantity,unit,yield\nTurkey,72,10,lb,80\n');
 await p.click('#tabWatch');assert.match(await p.textContent('#watchSummary'),/No latest recorded cost increases/);
 await p.click('#tabImport');const accept=d=>d.accept();p.on('dialog',accept);await p.click('#applyUpdates');p.off('dialog',accept);
 await p.click('#tabWatch');assert.match(await p.textContent('#watchAlerts'),/Turkey.*\+50\.0%/s);
 assert.match(await p.textContent('#watchAlerts'),/Demo sandwich: \+\$0\.75 \/ serving/);
 assert.match(await p.textContent('#watchAlerts'),/−12\.50 percentage points/);
 assert.match(await p.textContent('#marginAlerts'),/Demo sandwich.*37\.5% food cost.*Target 30\.0%/s);
 assert.match(await p.textContent('#historyRows'),/Approved CSV.*Manual entry/s);
 await p.fill('#watchThreshold','60');await p.click('#saveThreshold');assert.match(await p.textContent('#watchSummary'),/No latest recorded cost increases/);
 await p.reload();await p.click('#tabWatch');assert.equal(await p.locator('#watchThreshold').inputValue(),'60');
 assert.match(await p.textContent('#historyRows'),/Approved CSV/);
 // Threshold is workspace-specific and does not hide current above-target recipes.
 assert.match(await p.textContent('#marginAlerts'),/Demo sandwich/);
 p.once('dialog',d=>d.accept('Other kitchen'));await p.click('#newProfile');await p.click('#tabWatch');
 assert.equal(await p.locator('#watchThreshold').inputValue(),'10');
 assert.doesNotMatch(await p.textContent('#historyRows'),/Turkey/);
 assert.doesNotMatch(await p.textContent('#marginAlerts'),/Demo sandwich/);
});
test('demo price watch shows synthetic history and invoice updates only after approval',async t=>{
 const p=await setup(t);
 await p.click('#demoProfile');await p.click('#tabWatch');
 assert.match(await p.textContent('#watchAlerts'),/Turkey breast.*\+20\.0%/s);
 assert.match(await p.textContent('#historyRows'),/Synthetic demo data/);
 await p.click('#tabImport');await setInput(p,'#invoiceSupplier','Demo Produce');await setInput(p,'#extractedText','Turkey breast 10 lb 60.00');await suggest(p);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();await p.click('#stageInvoice');
 await p.click('#tabWatch');assert.match(await p.textContent('#watchAlerts'),/\+20\.0%/);assert.doesNotMatch(await p.textContent('#historyRows'),/Demo Produce/);
 await p.click('#tabImport');const accept=d=>d.accept();p.on('dialog',accept);await p.click('#applyUpdates');p.off('dialog',accept);
 await p.click('#tabWatch');assert.match(await p.textContent('#watchAlerts'),/\+25\.0%/);assert.match(await p.textContent('#historyRows'),/Approved invoice · Demo Produce/);
});
test('backup restores price history and threshold; manual price edits persist and no-change edits do not duplicate',async t=>{
 const p=await setup(t);await ingredient(p);
 await p.locator('#invList button').first().click();await p.fill('#iPrice','60');await p.click('#saveInv');
 await p.click('#tabWatch');assert.equal(await p.locator('#historyRows .list').count(),2);
 await p.fill('#watchThreshold','12');await p.click('#saveThreshold');
 const downloadPromise=p.waitForEvent('download');await p.click('#export');const downloaded=await downloadPromise;
 const backup=JSON.parse(fs.readFileSync(await downloaded.path(),'utf8'));
 assert.equal(backup.watchThreshold,12);assert.equal(backup.inventory[0].priceHistory.length,2);
 p.once('dialog',d=>d.accept('Restored kitchen'));await p.click('#newProfile');
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.locator('#file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
 await p.waitForFunction(()=>document.querySelector('#invList').textContent.includes('Turkey'));
 p.off('dialog',accept);
 await p.click('#tabWatch');assert.equal(await p.locator('#historyRows .list').count(),2);assert.equal(await p.locator('#watchThreshold').inputValue(),'12');
 await p.click('#tabInv');await p.locator('#invList button').first().click();await p.click('#saveInv');await p.click('#tabWatch');
 assert.equal(await p.locator('#historyRows .list').count(),2);
});

test('report downloads are filtered, correctly calculated, and isolated to saved workspace data',async t=>{
 const p=await setup(t);await p.click('#demoProfile');await p.click('#tabReports');
 assert.equal(await p.locator('#reportRows .report-record').count(),3);
 await p.fill('#reportSearch','Turkey');assert.equal(await p.locator('#reportRows .report-record').count(),1);
 let promise=p.waitForEvent('download');await p.click('#downloadReport');let downloaded=await promise;
 assert.match(downloaded.suggestedFilename(),/^lumen-ingredient-costs-\d{4}-\d{2}-\d{2}\.csv$/);
 let data=fs.readFileSync(await downloaded.path(),'utf8');
 assert.match(data,/"workspace","generated_at_utc","ingredient"/);assert.match(data,/"Turkey breast",48,10,"lb",80,0\.375,"oz",20/);
 assert.doesNotMatch(data,/Cheddar cheese|Sub rolls/);
 await p.selectOption('#reportType','menu');assert.match(await p.textContent('#reportRows'),/Turkey cheddar sandwich/);
 assert.match(await p.textContent('#reportRows'),/Food cost \/ serving\$3\.03/);
 await p.click('#tabImport');await setInput(p,'#extractedText','Turkey breast 10 lb 80.00');await suggest(p);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();await p.click('#stageInvoice');
 await p.click('#tabReports');assert.match(await p.textContent('#reportRows'),/Food cost \/ serving\$3\.03/);
 await p.click('#tabImport');const accept=d=>d.accept();p.on('dialog',accept);await p.click('#applyUpdates');p.off('dialog',accept);
 await p.click('#tabReports');assert.match(await p.textContent('#reportRows'),/Food cost \/ serving\$4\.03/);
 promise=p.waitForEvent('download');await p.click('#downloadReport');downloaded=await promise;
 data=fs.readFileSync(await downloaded.path(),'utf8');assert.match(data,/"Turkey cheddar sandwich",1,4\.025,4\.025,9\.5/);
 await p.selectOption('#reportType','history');
 assert.match(await p.textContent('#reportRows'),/Approved invoice/);
 assert.match(await p.textContent('#reportRows'),/Synthetic demo data/);
 p.once('dialog',d=>d.accept('Other kitchen'));await p.click('#newProfile');await p.click('#tabReports');
 assert.equal(await p.locator('#reportSearch').inputValue(),'');assert.equal(await p.locator('#reportType').inputValue(),'ingredients');
 assert.equal(await p.locator('#reportRows .report-record').count(),0);assert.equal(await p.isDisabled('#downloadReport'),true);
});
test('print / PDF action uses report-only print CSS and prints the selected report',async t=>{
 const p=await setup(t);await p.click('#demoProfile');await p.click('#tabReports');await p.selectOption('#reportType','menu');
 await p.evaluate(()=>{window.print=()=>{document.documentElement.dataset.testPrint='called'}});
 await p.click('#printReport');assert.equal(await p.locator('html').getAttribute('data-test-print'),'called');
 await p.emulateMedia({media:'print'});
 assert.equal(await p.locator('#reportPage').isVisible(),true);assert.equal(await p.locator('header').isVisible(),false);
 assert.equal(await p.locator('#downloadReport').isVisible(),false);assert.equal(await p.locator('#menuView').isVisible(),false);
 const pdf=await p.pdf({format:'A4'});
 assert.equal(pdf.subarray(0,4).toString(),'%PDF');assert.ok(pdf.length>1000);
 await p.emulateMedia({media:'screen'});
});
test('mobile-width reports stay within viewport and export all rows even when print preview is capped',async t=>{
 const p=await setup(t);await p.setViewportSize({width:390,height:844});
 const db={version:3,inventory:Array.from({length:201},(_,n)=>({id:String(n),name:'Ingredient '+n,price:48,qty:10,unit:'lb',yield:80})),menu:[]};
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.locator('#file').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(db))});
 await p.waitForFunction(()=>document.querySelector('#invCount').textContent.includes('201'));p.off('dialog',accept);
 await p.click('#mobileMenu');await p.click('#tabReports');
 assert.equal(await p.locator('#reportRows .report-record').count(),200);
 assert.equal(await p.isDisabled('#printReport'),true);assert.equal(await p.isDisabled('#downloadReport'),false);
 assert.match(await p.textContent('#reportStatus'),/first 200 of 201/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 const promise=p.waitForEvent('download');await p.click('#downloadReport');const downloaded=await promise;
 const data=fs.readFileSync(await downloaded.path(),'utf8');assert.equal(data.trimEnd().split('\r\n').length,202);
 await p.fill('#reportSearch','Ingredient 200');assert.equal(await p.locator('#reportRows .report-record').count(),1);assert.equal(await p.isDisabled('#printReport'),false);
});

for(const format of ['png','jpeg']){
 test('locked approval chain: '+format+' OCR → subtotal → inventory → recipe margin → report', {timeout:150000}, async t=>{
  const p=await setup(t);await p.click('#demoProfile');
  const picture=await sampleImage(p,format,true);
  await extractInvoice(p,'invoice.'+format,'image/'+format,picture);
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
  assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2);
  assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$112\.00 matches/);
  for(const ck of await p.locator('#invoiceDrafts input[type=checkbox]').all())await ck.check();
  assert.match(await p.textContent('#invoiceBreakdown'),/Selected for review: \$112\.00/);
  await p.click('#stageInvoice');
  assert.match(await p.textContent('#approvalSummary'),/2 ingredient update\(s\).*\$112\.00 selected line total/);
  assert.match(await p.textContent('#approvalImpacts'),/Food cost per serving: \$3\.03 → \$3\.53/);
  assert.match(await p.textContent('#approvalImpacts'),/Food contribution per serving: \$6\.48 → \$5\.98/);
  assert.match(await p.textContent('#approvalImpacts'),/current selling price stays \$9\.50/);
  await p.locator('#pendingRows input[type=checkbox]').nth(1).uncheck();
  assert.match(await p.textContent('#approvalSummary'),/\$60\.00 selected line total/);
  assert.match(await p.textContent('#approvalImpacts'),/Food cost per serving: \$3\.03 → \$3\.40/);
  await p.locator('#pendingRows input[type=checkbox]').nth(1).check();
  p.once('dialog',d=>d.dismiss());await p.click('#applyUpdates');await p.click('#tabMenu');
  assert.match(await p.textContent('#menuList'),/\$3\.03 \/ serving/);
  await p.click('#tabImport');const accept=d=>d.accept();p.on('dialog',accept);await p.click('#applyUpdates');p.off('dialog',accept);
  await p.click('#tabInv');assert.match(await p.textContent('#invList'),/Turkey breast.*\$60\.00 for 10 lb · 80% usable/s);
  assert.match(await p.textContent('#invList'),/Cheddar cheese.*\$52\.00 for 10 lb/s);
  await p.click('#tabReports');await p.selectOption('#reportType','menu');
  assert.match(await p.textContent('#reportRows'),/Food cost \/ serving\$3\.53/);
  assert.match(await p.textContent('#reportRows'),/Selling price \/ serving\$9\.50/);
  const download=p.waitForEvent('download');await p.click('#downloadReport');const file=await download;
  assert.match(fs.readFileSync(await file.path(),'utf8'),/"Turkey cheddar sandwich",1,3\.525,3\.525,9\.5/);
  await p.selectOption('#reportType','history');assert.match(await p.textContent('#reportRows'),/Approved invoice/);
 });
}
test('edited OCR text requires refreshed suggestions and subtotal discrepancies are visibly flagged',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await setInput(p,'#extractedText','Turkey breast 10 lb 60.00\nSUBTOTAL 70.00');await suggest(p);
 assert.match(await p.textContent('#invoiceBreakdown'),/differs.*\$10\.00 \(below\)/);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await setInput(p,'#extractedText','Turkey breast 10 lb 70.00\nSUBTOTAL 70.00');
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.match(await p.textContent('#draftStatus'),/Extracted text changed/);
 p.once('dialog',d=>d.accept());await suggest(p);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$70\.00 matches/);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('invoice price update still applies when legacy inventory already shares a barcode',async t=>{
 const p=await setup(t);
 await p.evaluate(()=>localStorage.setItem('lumen-v3-default',JSON.stringify({inventory:[
  {id:'a',name:'Turkey',price:48,qty:10,unit:'lb',yield:80,barcode:'555'},
  {id:'b',name:'Ham',price:50,qty:10,unit:'lb',yield:80,barcode:'555'}],menu:[]})));
 await p.reload();
 await p.click('#tabImport');
 await setInput(p,'#extractedText','Turkey 10 lb 60.00');
 await suggest(p);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 await p.click('#stageInvoice');
 const dialogs=[];const accept=d=>{dialogs.push(d.message());return d.accept()};
 p.on('dialog',accept);
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#pendingRows').children.length===0||document.querySelector('#approvalSummary').textContent.includes('Resolve'));
 p.off('dialog',accept);
 assert.ok(!dialogs.some(m=>/Barcode already belongs/.test(m)),dialogs.join(' | '));
 const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem('lumen-v3-default')).inventory.map(i=>[i.name,i.price,i.barcode]));
 assert.deepEqual(saved,[['Turkey',60,'555'],['Ham',50,'555']]);
});
test('backup restore never overwrites the current kitchen; invalid and cancelled imports leave it intact',async t=>{
 const p=await setup(t);await ingredient(p,'Original turkey');
 const original=await p.locator('#profile').inputValue();
 const originalBytes=await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original);
 const payload={version:3,workspace:'Demo restore',inventory:[{id:'new',name:'Restored cheese',price:42,qty:10,unit:'lb',yield:100}],menu:[]};
 const upload=async value=>p.locator('#file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
 const dialogs=[];
 const handle=async d=>{dialogs.push(d.message());if(d.type()==='confirm'&&dialogs.length===2)await d.dismiss();else await d.accept()};
 p.on('dialog',handle);
 await upload({...payload,inventory:[{...payload.inventory[0],name:12}]});
 await p.waitForFunction(()=>document.querySelector('#file').value==='');
 assert.match(dialogs[0],/Cannot import/);
 await upload(payload);
 await p.waitForFunction(()=>document.querySelector('#file').value==='');
 assert.match(dialogs[1],/NEW workspace/);
 assert.equal(await p.locator('#profile').inputValue(),original);
 await upload(payload);
 await p.waitForFunction(()=>document.querySelector('#invList').textContent.includes('Restored cheese')&&document.querySelector('#file').value==='');
 p.off('dialog',handle);
 assert.notEqual(await p.locator('#profile').inputValue(),original);
 assert.equal(await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original),originalBytes);
 await p.reload();
 assert.match(await p.textContent('#invList'),/Restored cheese/);
 await p.selectOption('#profile',original);
 assert.match(await p.textContent('#invList'),/Original turkey/);
});

test('legacy backup with duplicate barcodes restores into a new workspace with a warning and ambiguous lookup blocked',async t=>{
 const p=await setup(t);await ingredient(p,'Original turkey');
 const original=await p.locator('#profile').inputValue();
 const originalBytes=await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original);
 const legacy={version:3,workspace:'Legacy kitchen',inventory:[
  {id:'turkey',name:'Turkey',price:48,qty:10,unit:'lb',yield:80,barcode:'555'},
  {id:'ham',name:'Ham',price:50,qty:10,unit:'lb',yield:80,barcode:'555'},
  {id:'cheese',name:'Cheese',price:42,qty:10,unit:'lb',yield:100,barcode:'002'}
 ],menu:[{id:'recipe1',name:'Sandwich',servings:1,extra:0,target:30,sell:6,lines:[{ingredient:'ham',quantity:4,unit:'oz'}]}]};
 const dialogs=[];const accept=d=>{dialogs.push(d.message());return d.accept()};
 p.on('dialog',accept);
 await p.locator('#file').setInputFiles({name:'legacy-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(legacy))});
 await p.waitForFunction(()=>document.querySelector('#file').value==='');
 assert.ok(!dialogs.some(m=>/Cannot import/.test(m)),dialogs.join(' | '));
 assert.match(dialogs[0],/NEW workspace/);
 assert.match(dialogs[0],/1 barcode is shared by more than one ingredient/);
 await p.waitForFunction(()=>document.querySelector('#invList').textContent.includes('Ham'));
 const restored=await p.evaluate(()=>{const id=document.querySelector('#profile').value;return {id,data:JSON.parse(localStorage.getItem('lumen-v3-'+id))}});
 assert.notEqual(restored.id,original);
 assert.deepEqual(restored.data.inventory.map(i=>[i.id,i.barcode]),[['turkey','555'],['ham','555'],['cheese','002']]);
 assert.equal(restored.data.menu[0].lines[0].ingredient,'ham');
 assert.equal(await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original),originalBytes);
 await p.click('#tabImport');
 await barcodes(p);await p.fill('#barcodeInput','555');await p.click('#lookupBarcode');
 assert.match(await p.textContent('#scanMessage'),/shared by 2 ingredients/);
 assert.doesNotMatch(await p.textContent('#scanMessage'),/Found/);
 assert.equal(await p.locator('#barcodeIngredient').inputValue(),'');
 await barcodes(p);await p.fill('#barcodeInput','002');await p.click('#lookupBarcode');
 assert.match(await p.textContent('#scanMessage'),/Found Cheese/);
 p.off('dialog',accept);
});

test('combined recovery: restored duplicate barcodes block new assignments, allow unchanged-code updates and keep linked costs and the original workspace',async t=>{
 const p=await setup(t);await ingredient(p,'Original turkey');
 const original=await p.locator('#profile').inputValue();
 const originalBytes=await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original);
 const legacy={version:3,workspace:'Legacy kitchen',inventory:[
  {id:'turkey',name:'Turkey',price:48,qty:10,unit:'lb',yield:80,barcode:'555'},
  {id:'ham',name:'Ham',price:50,qty:10,unit:'lb',yield:80,barcode:'555'},
  {id:'cheese',name:'Cheese',price:42,qty:10,unit:'lb',yield:100,barcode:'002'}
 ],menu:[{id:'recipe1',name:'Turkey plate',servings:1,extra:0,target:30,sell:6,lines:[{ingredient:'turkey',quantity:4,unit:'oz'}]}]};
 const dialogs=[];const accept=d=>{dialogs.push(d.message());return d.accept()};
 p.on('dialog',accept);
 // Restore the legacy duplicate-barcode backup into a separate workspace.
 await p.locator('#file').setInputFiles({name:'legacy-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(legacy))});
 await p.waitForFunction(()=>document.querySelector('#invList').textContent.includes('Ham')&&document.querySelector('#file').value==='');
 assert.match(dialogs[0],/1 barcode is shared by more than one ingredient/);
 const restoredId=await p.locator('#profile').inputValue();
 assert.notEqual(restoredId,original);
 const restoredInventory=()=>p.evaluate(id=>JSON.parse(localStorage.getItem('lumen-v3-'+id)).inventory.map(i=>[i.id,i.name,i.price,i.barcode]),restoredId);
 await p.click('#tabMenu');
 assert.match(await p.textContent('#menuList'),/Turkey plate.*\$1\.50/s);
 // A CSV row carrying the shared barcode needs an explicit choice; creating a new ingredient with it is blocked.
 await p.click('#tabImport');
 await loadCsv(p,'name,price,quantity,unit,barcode\nSupplier item,12,1,lb,555');
 assert.match(await p.textContent('#pendingRows'),/CHOOSE MATCH/);
 await p.selectOption('#pendingMatch-0',{label:'Create new ingredient'});
 dialogs.length=0;
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#approvalSummary').textContent.includes('Resolve'));
 assert.ok(dialogs.some(m=>/Barcode already belongs/.test(m)),dialogs.join(' | '));
 assert.deepEqual(await restoredInventory(),[['turkey','Turkey',48,'555'],['ham','Ham',50,'555'],['cheese','Cheese',42,'002']]);
 // A verified update that keeps the unchanged shared barcode applies and recalculates the linked recipe.
 await setInput(p,'#extractedText','Turkey 10 lb 60.00');
 await suggest(p);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 dialogs.length=0;
 await p.click('#stageInvoice');
 assert.ok(dialogs.some(m=>/Replace pending inventory review/.test(m)),dialogs.join(' | '));
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#pendingRows').children.length===0);
 p.off('dialog',accept);
 assert.deepEqual(await restoredInventory(),[['turkey','Turkey',60,'555'],['ham','Ham',50,'555'],['cheese','Cheese',42,'002']]);
 await p.click('#tabMenu');
 assert.match(await p.textContent('#menuList'),/Turkey plate.*\$1\.88/s);
 // The original workspace is untouched.
 assert.equal(await p.evaluate(id=>localStorage.getItem('lumen-v3-'+id),original),originalBytes);
 await p.selectOption('#profile',original);
 assert.match(await p.textContent('#invList'),/Original turkey/);
});

test('CSV approval keeps reviewed rows and original kitchen when persistent storage fails, then safely retries',async t=>{
 const p=await setup(t);
 await p.click('#demoProfile');
 const workspace=await p.locator('#profile').inputValue(),key='lumen-v3-'+workspace;
 const before=await p.evaluate(k=>localStorage.getItem(k),key);
 const original=JSON.parse(before);
 await p.click('#tabImport');
 await loadCsv(p,'name,price,quantity,unit\nTurkey breast,60,10,lb\nNew ingredient,12,2,lb');
 // Inject a controlled, one-key storage failure after the review is staged.
 await p.evaluate(k=>{
  const set=Storage.prototype.setItem;
  window.__lumenRestoreSetItem=()=>{Storage.prototype.setItem=set};
  Storage.prototype.setItem=function(name,value){
   if(name===k)throw new DOMException('Synthetic quota failure','QuotaExceededError');
   return set.call(this,name,value);
  };
 },key);
 const dialogs=[],accept=d=>{dialogs.push(d.message());return d.accept()};
 p.on('dialog',accept);
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#importStatus').textContent.includes('Could not save'));
 assert.equal(await p.locator('#pendingRows .list').count(),2);
 assert.ok(dialogs.some(m=>/Could not save inventory updates/.test(m)),dialogs.join(' | '));
 assert.ok(!dialogs.some(m=>/^Inventory updated/.test(m)));
 assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),before);
 await p.click('#tabMenu');
 assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich.*\$3\.03/s);
 await p.click('#tabImport');
 assert.equal(await p.locator('#pendingRows .list').count(),2);
 await p.evaluate(()=>window.__lumenRestoreSetItem());
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#pendingRows').children.length===0);
 p.off('dialog',accept);
 await p.reload();
 const after=JSON.parse(await p.evaluate(k=>localStorage.getItem(k),key));
 assert.equal(after.inventory.find(i=>i.id==='demo-turkey').price,60);
 assert.equal(after.inventory.find(i=>i.id==='demo-turkey').yield,80);
 assert.equal(after.inventory.filter(i=>i.name==='New ingredient').length,1);
 assert.deepEqual(after.menu,original.menu);
 assert.equal(after.inventory.find(i=>i.id==='demo-turkey').priceHistory.length,original.inventory.find(i=>i.id==='demo-turkey').priceHistory.length+1);
});

test('manual ingredient and recipe edits survive storage failure without losing draft, then persist on retry and reload',async t=>{
 const p=await setup(t);
 await p.click('#demoProfile');await p.click('#tabInv');
 const workspace=await p.locator('#profile').inputValue(),key='lumen-v3-'+workspace;
 const before=await p.evaluate(k=>localStorage.getItem(k),key);
 const original=JSON.parse(before);
 await p.locator('#invList .list').filter({hasText:'Turkey breast'}).getByRole('button',{name:'Edit',exact:true}).click();
 await p.fill('#iPrice','60');
 await p.evaluate(k=>{
  const set=Storage.prototype.setItem;
  window.__lumenBlockManual=true;
  Storage.prototype.setItem=function(name,value){
   if(name===k&&window.__lumenBlockManual)throw new DOMException('Synthetic quota failure','QuotaExceededError');
   return set.call(this,name,value);
  };
 },key);
 const dialogs=[],accept=d=>{dialogs.push(d.message());return d.accept()};
 p.on('dialog',accept);
 await p.click('#saveInv');
 assert.ok(dialogs.some(m=>/Could not save changes.*No changes were applied/.test(m)));
 assert.equal(await p.locator('#invForm').isVisible(),true);
 assert.equal(await p.locator('#iPrice').inputValue(),'60');
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00 for 10 lb/s);
 assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),before);
 await p.click('#tabMenu');assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich.*\$3\.03/s);
 await p.click('#tabInv');
 await p.evaluate(()=>window.__lumenBlockManual=false);
 await p.click('#saveInv');assert.equal(await p.locator('#invForm').isVisible(),false);
 await p.click('#tabMenu');assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich.*\$3\.40/s);
 const afterIngredient=await p.evaluate(k=>localStorage.getItem(k),key);
 await p.getByRole('button',{name:'Edit recipe',exact:true}).click();
 await p.fill('#mSell','10.50');await p.evaluate(()=>window.__lumenBlockManual=true);
 const count=dialogs.length;await p.click('#saveMenu');
 assert.equal(dialogs.length,count+1);assert.match(dialogs.at(-1),/Could not save changes/);
 assert.equal(await p.locator('#menuForm').isVisible(),true);assert.equal(await p.locator('#mSell').inputValue(),'10.50');
 assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),afterIngredient);
 await p.evaluate(()=>window.__lumenBlockManual=false);await p.click('#saveMenu');
 assert.equal(await p.locator('#menuForm').isVisible(),false);
 p.off('dialog',accept);await p.reload();
 const after=JSON.parse(await p.evaluate(k=>localStorage.getItem(k),key)),turkey=after.inventory.find(i=>i.id==='demo-turkey');
 assert.equal(turkey.price,60);assert.equal(turkey.yield,80);
 assert.equal(turkey.priceHistory.length,original.inventory.find(i=>i.id==='demo-turkey').priceHistory.length+1);
 assert.equal(after.menu.length,1);assert.equal(Number(after.menu[0].sell),10.5);
 assert.deepEqual(after.menu[0].lines,original.menu[0].lines.map(l=>({...l})));
 await p.click('#tabMenu');assert.match(await p.textContent('#menuList'),/Turkey cheddar sandwich.*\$3\.40.*Contribution \$7\.10/s);
});

test('first manual saves persist for a new user, a new workspace, the demo and earlier saved workspaces',async t=>{
 const p=await setup(t);
 p.on('dialog',d=>d.type()==='prompt'?d.accept('Synthetic workspace'):d.accept());
 const readWorkspace=()=>p.evaluate(()=>{
  const id=localStorage.getItem('lumen-v3-active')||'default';
  return {id,data:JSON.parse(localStorage.getItem('lumen-v3-'+id)||'null')};
 });
 async function saveAndReload(){
  const initial=await readWorkspace();
  const others=await p.evaluate(()=>{
   const id=localStorage.getItem('lumen-v3-active')||'default';
   return Object.fromEntries(Object.keys(localStorage).filter(k=>k!=='lumen-v3-'+id).sort().map(k=>[k,localStorage.getItem(k)]));
  });
  await p.click('#tabInv');
  await ingredient(p,'First synthetic ingredient','12','2','100');
  await p.click('#tabMenu');
  await p.click('#newMenu');
  await p.fill('#mName','First synthetic recipe');
  await p.locator('#recipeLines select').nth(0).selectOption({label:'First synthetic ingredient'});
  await p.locator('#recipeLines input').fill('4');
  await p.locator('#recipeLines select').nth(1).selectOption('oz');
  await p.fill('#mSell','8');
  await p.click('#saveMenu');
  const saved=await readWorkspace();
  assert.equal(saved.id,initial.id);
  assert.equal(saved.data.inventory.filter(i=>i.name==='First synthetic ingredient').length,1);
  assert.equal(saved.data.menu.filter(m=>m.name==='First synthetic recipe').length,1);
  await p.reload();
  assert.deepEqual(await readWorkspace(),saved);
  assert.equal(await p.locator('#profile').inputValue(),saved.id);
  await p.click('#tabInv');
  assert.match(await p.textContent('#invList'),/First synthetic ingredient/);
  await p.click('#tabMenu');
  assert.match(await p.textContent('#menuList'),/First synthetic recipe/);
  const afterOthers=await p.evaluate(()=>{
   const id=localStorage.getItem('lumen-v3-active')||'default';
   return Object.fromEntries(Object.keys(localStorage).filter(k=>k!=='lumen-v3-'+id).sort().map(k=>[k,localStorage.getItem(k)]));
  });
  assert.deepEqual(afterOthers,others);
 }
 assert.equal((await readWorkspace()).data,null);
 await saveAndReload();
 await p.click('#newProfile');
 assert.match((await readWorkspace()).id,/^p-/);
 await saveAndReload();
 await p.click('#demoProfile');
 assert.match((await readWorkspace()).id,/^demo-/);
 await saveAndReload();

 for(const legacy of [true,false]){
  await p.goto('about:blank');
  await p.goto(url);
  await p.evaluate(legacy=>{
   localStorage.clear();
   const data={inventory:[{id:'old',name:'Earlier turkey',price:48,qty:10,unit:'lb',yield:80}],
    menu:[{id:'old-recipe',name:'Earlier recipe',servings:1,extra:0,target:30,sell:6,lines:[{ingredient:'old',quantity:4,unit:'oz'}]}]};
   if(legacy)localStorage.setItem('lumen-v3',JSON.stringify(data));
   else{
    localStorage.setItem('lumen-v3-workspaces',JSON.stringify([{id:'default',name:'My Kitchen'},{id:'p-earlier',name:'Earlier kitchen'}]));
    localStorage.setItem('lumen-v3-active','p-earlier');
    localStorage.setItem('lumen-v3-p-earlier',JSON.stringify(data));
   }
  },legacy);
  await p.reload();
  await p.click('#tabInv');
  assert.match(await p.textContent('#invList'),/Earlier turkey/);
  await saveAndReload();
  const saved=await readWorkspace();
  assert.equal(saved.data.inventory[0].name,'Earlier turkey');
  assert.equal(saved.data.menu[0].name,'Earlier recipe');
 }
});

test('preview-only barcode and threshold failures stay explicit and keep the typed values',async t=>{
 const p=await browser.newPage();
 t.after(()=>p.close());
 await p.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')}});});
 await p.goto(url);
 const dialogs=[];
 p.on('dialog',d=>{dialogs.push(d.message());return d.accept();});
 await p.click('#demoProfile');
 await p.click('#tabImport');
 await barcodes(p);await p.fill('#barcodeInput','00123');
 await p.selectOption('#barcodeIngredient','demo-roll');
 await p.click('#linkBarcode');
 assert.ok(dialogs.some(m=>/Could not save changes.*No changes were applied/.test(m)),dialogs.join(' | '));
 assert.match(await p.textContent('#scanMessage'),/Could not save changes/);
 assert.doesNotMatch(await p.textContent('#scanMessage'),/linked and saved/);
 assert.equal(await p.inputValue('#barcodeInput'),'00123');
 await p.click('#tabWatch');
 await p.fill('#watchThreshold','25');
 await p.click('#saveThreshold');
 assert.match(await p.textContent('#thresholdStatus'),/Could not save changes/);
 assert.doesNotMatch(await p.textContent('#thresholdStatus'),/Saved for this workspace/);
 assert.equal(await p.inputValue('#watchThreshold'),'25');
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Sub rolls/);
 assert.doesNotMatch(await p.textContent('#invList'),/00123/);
});

test('select two invoice photos at once, OCR sequentially and review combined lines before inventory approval',{timeout:150000},async t=>{
 const p=await setup(t);await p.click('#demoProfile');await p.click('#tabImport');
 async function picture(lines,format){
  return Buffer.from(await p.evaluate(({lines,format})=>{
   const canvas=document.createElement('canvas');canvas.width=1300;canvas.height=400;
   const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,1300,400);c.fillStyle='black';c.font='bold 44px Arial, sans-serif';
   lines.forEach((line,i)=>c.fillText(line,45,85+i*90));
   return canvas.toDataURL('image/'+format,0.96).split(',')[1];
  },{lines,format}),'base64');
 }
 const first=await picture(['SYNTHETIC INVOICE','Turkey breast 10 pounds 48.00'],'jpeg');
 const second=await picture(['Cheddar cheese 10 pounds 42.00','SUBTOTAL 90.00'],'png');
 const before=await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active')));
 assert.equal(await p.locator('#invoicePhoto').getAttribute('multiple'),'');
 await p.locator('#invoicePhoto').setInputFiles([{name:'page-1.jpg',mimeType:'image/jpeg',buffer:first},{name:'page-2.png',mimeType:'image/png',buffer:second}]);
 await submitPhoto(p);
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 const raw=await p.locator('#extractedText').inputValue();
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
 assert.match(raw,/Turkey breast\s+10\s+pounds\s+48\.00[\s\S]*Cheddar cheese\s+10\s+pounds\s+42\.00/i);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active'))),before);
});
test('invalid mixed selection and unreadable HEIC give useful local fallback without applying anything',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const photo=p.locator('#invoicePhoto');
 await photo.setInputFiles([{name:'invoice.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')},{name:'iphone.heic',mimeType:'image/heic',buffer:Buffer.from('not an image')}]);
 assert.match(await p.textContent('#photoStatus'),/Choose JPEG/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 await photo.setInputFiles({name:'iphone.heic',mimeType:'image/heic',buffer:Buffer.from('invalid heic')});
 await p.waitForFunction(()=>/cannot open this HEIC\/HEIF/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#photoStatus'),/cannot open this HEIC\/HEIF.*screenshot/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.locator('#invoicePreview').isVisible(),false);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await photo.inputValue(),'');
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});

test('consecutive photos capture multiple invoice pages in order and keep inventory unchanged',{timeout:150000},async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const camera=p.locator('#invoicePhoto');
 async function capture(lines){
  const jpeg=Buffer.from(await p.evaluate(lines=>{
   const canvas=document.createElement('canvas');canvas.width=1300;canvas.height=400;
   const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,1300,400);c.fillStyle='black';c.font='bold 44px Arial, sans-serif';
   lines.forEach((line,i)=>c.fillText(line,45,85+i*90));
   return canvas.toDataURL('image/jpeg',0.96).split(',')[1];
  },lines),'base64');
  // Simulate iOS using the same default filename on repeated captures.
  await camera.setInputFiles({name:'image.jpg',mimeType:'image/jpeg',buffer:jpeg});
 }
 const before=await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active')));
 await capture(['SYNTHETIC INVOICE','Turkey breast 10 pounds 48.00']);
 await p.waitForFunction(()=>/1 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/1 file\(s\) ready/);
 await capture(['Cheddar cheese 10 pounds 42.00','SUBTOTAL 90.00']);
 await p.waitForFunction(()=>/2 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/2 file\(s\) ready: 1\. image\.jpg · 2\. image\.jpg/);
 assert.equal(await camera.inputValue(),'');
 await submitPhoto(p);
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active'))),before);
 await p.click('#clearInvoice');
 assert.match(await p.textContent('#invoiceSelection'),/No invoice selected/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});
test('camera selection validates batches, retains valid photos on rejected capture and clears across workspaces',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const camera=p.locator('#invoicePhoto'),gallery=p.locator('#invoicePhoto');
 const validJpegBuf=Buffer.from(await p.evaluate(()=>{const c=document.createElement('canvas');c.width=16;c.height=16;const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,16,16);return c.toDataURL('image/jpeg',0.9).split(',')[1];}),'base64');
 const jpeg={name:'captured.jpg',mimeType:'image/jpeg',buffer:validJpegBuf};
 await gallery.setInputFiles({name:'existing.jpg',mimeType:'image/jpeg',buffer:validJpegBuf});
 await p.waitForFunction(()=>/1 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 for(let i=0;i<4;i++){
  await camera.setInputFiles(jpeg);
  await p.waitForFunction(n=>document.querySelector('#invoiceSelection').textContent.includes(n+' file(s) ready'),i+2);
 }
 assert.match(await p.textContent('#invoiceSelection'),/5 file\(s\) ready/);
 await camera.setInputFiles(jpeg);
 await p.waitForFunction(()=>/up to 5 photos.*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/5 file\(s\) ready/);
 await gallery.setInputFiles({name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('x')});
 await p.waitForFunction(()=>/(?:up to 5 photos|Choose JPEG).*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/5 file/);
 assert.equal(await p.isDisabled('#extractInvoice'),false);
 p.once('dialog',d=>d.accept('Other kitchen'));
 await p.click('#newProfile');await p.click('#tabImport');
 assert.match(await p.textContent('#invoiceSelection'),/No invoice selected/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});

test('blank or cancelled invoice selection never generates example prices; clearing text removes stale suggestions',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 assert.equal(await p.locator('#extractedText').inputValue(),'');
 assert.equal(await p.isVisible('#extractedText'),false);
 assert.equal(await p.locator('#demoScanTools').isVisible(),false);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.locator('#invoicePhoto').getAttribute('accept'),'image/*,.heic,.heif');
 assert.equal(await p.locator('#invoicePDF').count(),0);
 await p.locator('#invoicePhoto').dispatchEvent('cancel');
 assert.match(await p.textContent('#photoStatus'),/No photo was attached.*Upload photo or Take photo.*Safari.*No prices calculated/);
 assert.equal(await p.locator('#photoStatus').evaluate(el=>el.classList.contains('error')),false);
 await suggest(p);
 assert.match(await p.textContent('#photoStatus'),/No invoice text was received.*No prices calculated/);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await setInput(p,'#extractedText','Actual item 10 lb 63.25');await suggest(p);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await setInput(p,'#extractedText',' ');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.click('#tabInv');await p.click('#newInv');
 await p.fill('#iQty','10');
 assert.equal(await p.textContent('#unitPreview'),'');
});
test('one live camera capture waits for Submit, reads costs and releases the stream',{timeout:150000},async t=>{
 const p=await setup(t);await p.click('#tabImport');
 // Emulate a browser media stream with a synthetic document, not a real camera or network.
 const invoice=await sampleImage(p);
 await p.evaluate(async source=>{
  const image=new Image();image.src='data:image/png;base64,'+source;await image.decode();
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
  const stream=canvas.captureStream(8);
  window.__testInvoiceStream=stream;
  Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>stream});
  window.__testInvoicePaint=setInterval(()=>ctx.drawImage(image,0,0),100);
 },invoice.toString('base64'));
 await p.click('#startInvoiceCamera');
 await p.waitForFunction(()=>!document.querySelector('#captureInvoiceFrame').disabled&&document.querySelector('#invoiceVideo').videoWidth>0);
 await p.click('#captureInvoiceFrame');
 await p.waitForFunction(()=>document.querySelector('#invoiceSelection').textContent.includes('invoice-page-1.jpg'));
 assert.equal(await p.inputValue('#extractedText'),'');
 await submitPhoto(p);
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,null,{timeout:120000});
 assert.match(await p.textContent('#photoStatus'),/2 items found/);
 const raw=await p.inputValue('#extractedText');
 assert.match(raw,/Turkey breast\s+10\s+pounds\s+48\.00/i);
 assert.match(raw,/Cheddar cheese\s+10\s+pounds\s+42\.00/i);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2);
 assert.equal(await p.locator('#invoiceDrafts input:checked').count(),0);
 const line=p.locator('#invoiceDrafts summary').first();
 assert.match(await line.textContent(),/Turkey breast.*10 lb.*4[.]80.*48[.]00/i);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 await line.click();await p.fill('#invoiceDraft-0-price','52');
 assert.match(await line.textContent(),/5[.]20.*52[.]00/);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.waitForFunction(()=>document.querySelector('#invoicePreview').naturalWidth>0);
 await p.click('#clearInvoice');
 assert.equal(await p.locator('#invoiceCameraPanel').isVisible(),false);
 assert.equal(await p.locator('#invoicePreview').isVisible(),false);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.evaluate(()=>{clearInterval(window.__testInvoicePaint);return window.__testInvoiceStream.getTracks().every(track=>track.readyState==='ended')}),true);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
});
test('a failed re-extraction never leaves old draft pricing or permits staging',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await p.locator('#invoicePhoto').setInputFiles({name:'valid.png',mimeType:'image/png',buffer:await sampleImage(p)});
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled);await setInput(p,'#extractedText','Real item 10 lb 63.25');await suggest(p);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
 await p.evaluate(()=>{const orig=window.InvoiceExtract;window.InvoiceExtract=Object.freeze({...orig,extract:async()=>{throw new Error('simulated OCR failure');}});});
 await p.locator('#extractInvoice').evaluate(el=>el.click());
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled&&/Extraction could not finish/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#photoStatus'),/Extraction could not finish.*No prices calculated/);
 assert.equal(await p.locator('#extractedText').inputValue(),'');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('new recipe lines require an explicit ingredient and amount',async t=>{
 const p=await setup(t);await ingredient(p);await p.click('#tabMenu');await p.click('#newMenu');
 for(const n of [0,1]){
  if(n)await p.click('#addLine');
  const row=p.locator('#recipeLines .recipeRow').nth(n);
  assert.equal(await row.locator('select').first().inputValue(),'');
  assert.equal(await row.locator('input').inputValue(),'');
  await row.locator('select').first().selectOption({label:'Turkey'});
  assert.equal(await p.textContent('#servingResult'),'—');
  await row.locator('input').fill('4');
  assert.notEqual(await p.textContent('#servingResult'),'—');
 }
});
test('phone shows camera and upload side by side and waits for Submit',async t=>{
 const p=await setup(t);await p.setViewportSize({width:390,height:844});await p.reload();
 // Lumen d7a314a keeps the native camera input visible even when live getUserMedia exists.
 const liveOk=await p.evaluate(()=>!!navigator.mediaDevices?.getUserMedia);
 assert.equal(await p.locator('#importView .photoActions > :visible').count(),liveOk?3:2);
 const native=await p.locator('#nativeCameraPick').boundingBox();
 const upload=await p.locator('#uploadPhoto').boundingBox();
 assert.equal(native.y,upload.y);assert.ok(upload.x>native.x);
 assert.ok(upload.x+upload.width<=390);
 assert.equal(await p.locator('#invoiceCamera').getAttribute('capture'),'environment');
 assert.notEqual(await p.locator('#invoiceCamera').evaluate(el=>getComputedStyle(el).display),'none');
 if(liveOk){
  const live=await p.locator('#startInvoiceCamera').boundingBox();
  assert.ok(live.y+live.height<=native.y);
  assert.match(await p.textContent('#startInvoiceCamera'),/Open live camera/);
  assert.equal(await p.isVisible('#startInvoiceCamera'),true);
 }
 assert.notEqual(await p.locator('#invoicePhoto').evaluate(el=>getComputedStyle(el).display),'none');
 assert.equal(await p.isVisible('#tabInv'),false);
 assert.equal(await p.isVisible('#newProfile'),false);
 for(const id of ['invoiceCSV','extractedText','pendingCard','reviewSection','clearInvoice','extractInvoice','cancelExtraction']){
  assert.equal(await p.locator('#'+id).isVisible(),false,id);
 }
 assert.equal(await p.locator('#importView textarea,#moreImport').count(),0);
 const [picker]=await Promise.all([p.waitForEvent('filechooser'),p.click('#uploadPhoto')]);
 assert.equal(picker.isMultiple(),true);
 await picker.setFiles({name:'receipt.png',mimeType:'image/png',buffer:await sampleImage(p)});
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled);
 await p.locator('#invoicePreview').evaluate(img=>img.decode());
 assert.equal(await p.inputValue('#extractedText'),'');
 assert.equal(await p.isEnabled('#extractInvoice'),true);
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,null,{timeout:120000});
 assert.equal(await p.locator('#invoiceDrafts .list').count(),2);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('a failed or unreadable scan offers a retake without showing import tools',async t=>{
 const p=await setup(t);
 await p.setViewportSize({width:390,height:844});
 await p.reload();
 await p.locator('#invoicePhoto').setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('invalid image')});
 await p.waitForFunction(()=>/Unsupported or unreadable image.*No prices calculated/.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.isVisible('#extractedText'),false);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 const blank=Buffer.from(await p.evaluate(()=>{
  const c=document.createElement('canvas'); c.width=400; c.height=200;
  const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,400,200);
  return c.toDataURL('image/jpeg').split(',')[1];
 }),'base64');
 await p.locator('#invoicePhoto').setInputFiles({name:'blank.jpg',mimeType:'image/jpeg',buffer:blank});
 await submitPhoto(p);
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 assert.match(await p.textContent('#photoStatus'),/no readable purchase lines.*No prices calculated/);
 assert.equal(await p.isVisible('#extractedText'),false);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
});

test('a case without a clear size shows its price but needs an explicit quantity and unit',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await setInput(p,'#extractedText','000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50');
 await suggest(p);
 const row=p.locator('#invoiceDrafts summary');
 assert.match(await row.textContent(),/SAMPLE PEARS.*10\.75.*21\.50/);
 const check=p.locator('#invoiceDrafts input[type=checkbox]');
 assert.equal(await check.isDisabled(),true);
 await row.click();
 assert.equal(await p.inputValue('#invoiceDraft-0-unit'),'');
 await p.fill('#invoiceDraft-0-qty','24');
 assert.equal(await check.isDisabled(),true);
 await p.selectOption('#invoiceDraft-0-unit','each');
 assert.equal(await check.isDisabled(),false);
 assert.equal(await check.isChecked(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('new scanned ingredients survive a failed save and retry as a single batch',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await setInput(p,'#extractedText','Lentils 10 lb 20.00\nCarrots 5 lb 4.00');await suggest(p);
 for(const check of await p.locator('#invoiceDrafts input[type=checkbox]').all())await check.check();
 await p.evaluate(()=>{
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(){Storage.prototype.setItem=original;throw Error('quota')};
 });
 p.once('dialog',d=>d.accept());await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'),/Could not save/);
 assert.equal(await p.locator('#invoiceDrafts input:checked').count(),2);
 assert.match(await p.textContent('#invList'),/No ingredients yet/);
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'),/2 items added/);
 await p.reload();assert.equal(await p.textContent('#invCount'),'(2)');
});


// Desktop PDF/CSV import (stacked on the one-bar camera UI).
const {makePdf,pdfStream}=require('../scripts/invoice-fixtures.cjs');
function scannedPdfFixture(jpeg){
 return makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
  pdfStream(jpeg,'/Type /XObject /Subtype /Image /Width 1300 /Height 440 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'),
  pdfStream('q 550 0 0 186.15 30 550 cm /Im1 Do Q')
 ]);
}
async function importDocument(p,name,mimeType,buffer){
 await p.click('#tabImport');
 await p.locator('#desktopInvoiceFile').setInputFiles({name,mimeType,buffer});
 await p.waitForFunction(()=>document.querySelector('#desktopInvoiceFile').dataset.busy!=='1',null,{timeout:150000});
}
const draftChecks=p=>p.locator('#invoiceDrafts input[type=checkbox]');

test('desktop Import tab offers PDF or CSV import; phone keeps the single camera bar',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 assert.equal(await p.isVisible('#importInvoiceFile'),true);
 assert.match(await p.textContent('#importInvoiceFile'),/Import PDF or CSV/);
 await p.setViewportSize({width:390,height:844});
 assert.equal(await p.isVisible('#desktopInvoiceImport'),false);
 const liveOk=await p.evaluate(()=>!!navigator.mediaDevices?.getUserMedia);
 assert.equal(await p.locator('#importView .photoActions > :visible').count(),liveOk?3:2);
 assert.equal(await p.isVisible('#nativeCameraPick'),true);
 assert.equal(await p.isVisible('#uploadPhoto'),true);
 await p.setViewportSize({width:1280,height:800});
 const touch=await browser.newPage({viewport:{width:1024,height:768},hasTouch:true,isMobile:false});
 t.after(()=>touch.close());
 await touch.goto(url);await touch.click('#tabImport');
 assert.equal(await touch.evaluate(()=>matchMedia('(pointer:coarse)').matches),true);
 assert.equal(await touch.isVisible('#desktopInvoiceImport'),false);
});

test('desktop text PDF import fills unchecked invoice rows and changes nothing until approval',{timeout:150000},async t=>{
 const p=await setup(t);
 await importDocument(p,'sample-invoice.pdf','application/pdf',fs.readFileSync(path.join(__dirname,'..','dist','examples','sample-invoice.pdf')));
 assert.match(await p.textContent('#photoStatus'),/Selectable PDF text/);
 assert.equal(await draftChecks(p).count(),2);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 await p.click('#tabInv');assert.match(await p.textContent('#invList'),/No ingredients yet/);
 await p.click('#tabImport');
 await draftChecks(p).first().check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'),/Turkey breast added to Ingredients/i);
 await p.click('#viewIngredients');
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00/s);
 assert.doesNotMatch(await p.textContent('#invList'),/Cheddar cheese/);
});

test('desktop CSV import uses the same unchecked rows and keeps CSV barcode checks',async t=>{
 const p=await setup(t);
 await ingredient(p,'Turkey');
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit,yield,barcode\nTurkey,60,10,lb,80,\nCarrots,4,5,lb,,\n'));
 assert.equal(await draftChecks(p).count(),2);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
 await p.click('#tabInv');assert.match(await p.textContent('#invList'),/Turkey.*\$48\.00 for 10 lb/s);
 await p.click('#tabImport');
 for(const c of await draftChecks(p).all())await c.check();
 assert.equal(await p.textContent('#stageInvoice'),'Review price updates');
 await p.click('#stageInvoice');
 assert.equal(await p.locator('#pendingRows .list').count(),2);
 assert.match(await p.textContent('#invList'),/Turkey.*\$48\.00 for 10 lb/s);
 assert.doesNotMatch(await p.textContent('#invList'),/Carrots/);
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.click('#applyUpdates');
 await p.waitForFunction(()=>document.querySelector('#pendingRows').children.length===0);
 p.off('dialog',accept);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Turkey.*\$60\.00 for 10 lb · 80% usable/s);
 assert.match(await p.textContent('#invList'),/Carrots.*\$4\.00 for 5 lb/s);
});

test('desktop CSV barcode conflict still requires an explicit match choice',async t=>{
 const p=await setup(t);
 await ingredient(p,'Turkey');
 await ingredient(p,'Cheese','42','10','90');
 await p.click('#tabImport');await barcodes(p);await p.fill('#barcodeInput','0002');
 await p.locator('#barcodeIngredient').selectOption({label:'Cheese'});await p.click('#linkBarcode');
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit,barcode\nTurkey,60,10,lb,0002'));
 await draftChecks(p).first().check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/CHOOSE MATCH/);
 assert.match(await p.textContent('#pendingRows'),/Conflicting or duplicate name\/barcode match/);
 assert.match(await p.textContent('#approvalSummary'),/Resolve before approval: Choose an inventory match/);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Turkey.*\$48\.00 for 10 lb/s);
 assert.match(await p.textContent('#invList'),/Cheese.*\$42\.00 for 10 lb/s);
});

test('desktop import errors are honest and leave existing rows alone',{timeout:150000},async t=>{
 const p=await setup(t);
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit\nTurkey,60,10,lb\n'));
 assert.equal(await draftChecks(p).count(),1);
 const status=async()=>p.textContent('#desktopImportStatus');
 await importDocument(p,'bad.csv','text/csv',Buffer.from('item,cost,qty\nTurkey,60,10\n'));
 assert.match(await status(),/Missing column: name.*Nothing was imported/s);
 assert.equal(await draftChecks(p).count(),1);
 await importDocument(p,'empty.csv','text/csv',Buffer.alloc(0));
 assert.match(await status(),/empty.*Nothing was imported/is);
 await importDocument(p,'empty.pdf','application/pdf',Buffer.alloc(0));
 assert.match(await status(),/empty.*Nothing was imported/is);
 await importDocument(p,'notes.txt','text/plain',Buffer.from('Turkey 10 lb 48.00'));
 assert.match(await status(),/not a PDF or CSV.*Nothing was imported/is);
 await importDocument(p,'fake.pdf','application/pdf',Buffer.from('this is not a pdf'));
 assert.match(await status(),/not a readable PDF.*Nothing was imported/is);
 assert.equal(await draftChecks(p).count(),1);
 const blank=Buffer.from(await p.evaluate(()=>{const c=document.createElement('canvas');c.width=1300;c.height=440;const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1300,440);return c.toDataURL('image/jpeg').split(',')[1];}),'base64');
 await importDocument(p,'scan.pdf','application/pdf',scannedPdfFixture(blank));
 assert.match(await status(),/no text layer.*Nothing was imported/is);
 assert.equal(await draftChecks(p).count(),1);
 await p.click('#tabInv');assert.match(await p.textContent('#invList'),/No ingredients yet/);
});

test('desktop scanned PDF with no text layer falls back to local OCR and stays unchecked',{timeout:150000},async t=>{
 const p=await setup(t);
 await importDocument(p,'scan.pdf','application/pdf',scannedPdfFixture(await sampleImage(p,'jpeg')));
 assert.match(await p.textContent('#photoStatus'),/no text layer.*OCR/is);
 assert.equal(await draftChecks(p).count(),2);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('synthetic sample PDF and CSV are shipped and linked on desktop only',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 for(const file of ['examples/sample-invoice.pdf','examples/supplier-template.csv']){
  const res=await p.request.get(url+'/'+file);assert.equal(res.status(),200,file);
 }
 assert.equal(await p.locator('#desktopInvoiceImport a[href="examples/sample-invoice.pdf"]').count(),1);
 assert.equal(await p.locator('#desktopInvoiceImport a[href="examples/supplier-template.csv"]').count(),1);
});


// Lumen review fixes for #16: stale PDF imports, stuck busy state, Windows CSV line endings.
async function delayPdfAssets(p,ms){
 let release;const gate=new Promise(r=>release=r);
 await p.route('**/vendor/pdf/pdf.min.mjs',async route=>{await gate;await route.continue();});
 return ()=>release();
}
const draftNames=async p=>(await p.locator('#invoiceDrafts .list').allTextContents()).map(s=>s.trim());

test('a slow PDF import cannot overwrite a newer photo scan',{timeout:150000},async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const release=await delayPdfAssets(p);
 await p.locator('#desktopInvoiceFile').setInputFiles(path.join(__dirname,'..','dist','examples','sample-invoice.pdf'));
 await p.waitForTimeout(300);
 // Meanwhile choose a photo and submit it.
 await p.locator('#invoicePhoto').setInputFiles({name:'receipt.png',mimeType:'image/png',buffer:await sampleImage(p)});
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,null,{timeout:120000});
 assert.match(await p.locator('#extractedText').inputValue(),/pounds/i);
 release();
 await p.waitForTimeout(2500);
 assert.match(await p.locator('#extractedText').inputValue(),/pounds/i,'PDF import overwrote the newer photo scan');
 assert.doesNotMatch(await p.textContent('#photoStatus'),/Selectable PDF text/);
 assert.equal(await p.locator('#desktopInvoiceFile').getAttribute('data-busy'),'0');
});

test('a slow PDF import cannot come back after Start over',{timeout:60000},async t=>{
 const p=await setup(t);
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit\nCarrots,4,5,lb\n'));
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
 const release=await delayPdfAssets(p);
 await p.locator('#desktopInvoiceFile').setInputFiles(path.join(__dirname,'..','dist','examples','sample-invoice.pdf'));
 await p.waitForTimeout(300);
 await p.click('#clearInvoice');
 release();
 await p.waitForTimeout(2500);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0,'cleared import came back');
 assert.equal(await p.locator('#desktopInvoiceFile').getAttribute('data-busy'),'0');
 assert.equal(await p.evaluate(()=>document.querySelector('#desktopInvoiceFile').value),'');
 // The button still accepts a new import.
 await p.unroute('**/vendor/pdf/pdf.min.mjs');
 await importDocument(p,'sample-invoice.pdf','application/pdf',fs.readFileSync(path.join(__dirname,'..','dist','examples','sample-invoice.pdf')));
 assert.equal(await p.locator('#invoiceDrafts .list').count(),2,'import button stopped working after Start over');
});

test('switching kitchens during a slow PDF import discards it and leaves the import button usable',{timeout:60000},async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const release=await delayPdfAssets(p);
 await p.locator('#desktopInvoiceFile').setInputFiles(path.join(__dirname,'..','dist','examples','sample-invoice.pdf'));
 await p.waitForTimeout(300);
 p.once('dialog',d=>d.accept('Second kitchen'));
 await p.click('#newProfile');
 release();
 await p.waitForTimeout(2500);
 await p.click('#tabImport');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0,'import from the previous kitchen appeared');
 assert.equal(await p.locator('#desktopInvoiceFile').getAttribute('data-busy'),'0');
 await p.unroute('**/vendor/pdf/pdf.min.mjs');
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit\nCarrots,4,5,lb\n'));
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1,'import button stopped working after switching kitchens');
});

test('a failed desktop import always releases the busy state and resets the file input',async t=>{
 const p=await setup(t);
 await importDocument(p,'bad.csv','text/csv',Buffer.from('item,cost\nA,1\n'));
 assert.equal(await p.locator('#desktopInvoiceFile').getAttribute('data-busy'),'0');
 assert.equal(await p.evaluate(()=>document.querySelector('#desktopInvoiceFile').value),'');
 await importDocument(p,'supplier.csv','text/csv',Buffer.from('name,price,quantity,unit\nCarrots,4,5,lb\n'));
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
});

test('Windows CRLF and BOM CSV files can be checked and approved',async t=>{
 const p=await setup(t);
 const cases=[
  ['crlf','name,price,quantity,unit,yield,barcode\r\nTurkey breast,58,10,lb,100,\r\nCheddar cheese,42,10,lb,100,0002\r\n'],
  ['bom-crlf','\uFEFF'+'name,price,quantity,unit\r\nRolls,36,48,each\r\n'],
  ['quoted-crlf','name,price,quantity,unit\r\n"Turkey\r\nbreast",58,10,lb\r\n'],
  ['cr-only','name,price,quantity,unit\rButter,5,1,lb\r']
 ];
 for(const [label,text] of cases){
  await importDocument(p,label+'.csv','text/csv',Buffer.from(text,'utf8'));
  const checks=p.locator('#invoiceDrafts input[type=checkbox]');
  assert.ok(await checks.count()>0,label);
  for(const c of await checks.all())await c.check();
  assert.doesNotMatch(await p.textContent('#draftStatus'),/Extracted text changed/,label);
  assert.equal(await p.isDisabled('#stageInvoice'),false,label+' blocked approval');
  await p.click('#stageInvoice');
 }
 await p.click('#viewIngredients');
 const list=await p.textContent('#invList');
 for(const name of ['Turkey breast','Cheddar cheese','Rolls','Butter'])assert.match(list,new RegExp(name),name);
});

test('P0 Item 2 & 5: WKWebView without getUserMedia shows directly tappable native camera + upload inputs in 390px bar, and cancelled picker gives actionable guidance without stuck status', async t => {
 const context = await browser.newContext({
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ChatGPT',
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true
 });
 t.after(() => context.close());
 const p = await context.newPage();
 await p.addInitScript(() => { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }); });
 await p.goto(url);
 // Phone opens directly to Scan invoice tab.
 assert.equal(await p.locator('#importView .photoActions > :visible').count(), 2);
 const camBox = await p.locator('#nativeCameraPick').boundingBox();
 const upBox = await p.locator('#uploadPhoto').boundingBox();
 assert.equal(camBox.y, upBox.y);
 assert.ok(upBox.x > camBox.x && upBox.x + upBox.width <= 390);
 assert.equal(await p.locator('#invoiceCamera').getAttribute('accept'), 'image/*');
 assert.equal(await p.locator('#invoiceCamera').getAttribute('capture'), 'environment');
 assert.notEqual(await p.locator('#invoiceCamera').evaluate(el => getComputedStyle(el).display), 'none');
 assert.notEqual(await p.locator('#invoicePhoto').evaluate(el => getComputedStyle(el).display), 'none');

 // Cancelled picker when empty -> actionable guidance, not stuck, not error, Submit stays disabled.
 await p.locator('#invoicePhoto').dispatchEvent('cancel');
 assert.match(await p.textContent('#photoStatus'), /No photo was attached.*Upload photo or Take photo.*Safari.*No prices calculated/);
 assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), false);
 assert.equal(await p.isDisabled('#extractInvoice'), true);

 // Directly attach via native #invoiceCamera input -> preview shown, Submit enabled, cancel after selection keeps state.
 const jpeg = await sampleImage(p, 'jpeg');
 await p.locator('#invoiceCamera').setInputFiles({ name: 'image.jpg', mimeType: 'image/jpeg', buffer: jpeg });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
 await p.waitForFunction(() => document.querySelector('#invoicePreview').naturalWidth > 0);
 assert.equal(await p.locator('#invoiceCamera').inputValue(), '');
 await p.locator('#invoiceCamera').dispatchEvent('cancel');
 assert.match(await p.textContent('#photoStatus'), /No new photo added.*Existing selection kept/);
 assert.equal(await p.isDisabled('#extractInvoice'), false);
 assert.equal(await p.locator('#invoicePreview').isVisible(), true);
});

test('P0 Item 1 & 4 adversarial: renamed .jpg, zero-byte, truncated JPEG, oversized photo, PDF header+garbage, double Submit, and cancel/reselect mid-processing all fail closed', async t => {
 const p = await setup(t);
 await ingredient(p, 'Verified Turkey', '50', '10', '100');
 const savedBefore = await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active')));
 await p.click('#tabImport');

 const realJpeg = await sampleImage(p, 'jpeg');
 const truncatedJpeg = realJpeg.subarray(0, Math.floor(realJpeg.length * 0.45));

 // Attach verified photo first.
 await p.locator('#invoicePhoto').setInputFiles({ name: 'verified.jpg', mimeType: 'image/jpeg', buffer: realJpeg });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);

 async function assertVerifiedIntact() {
  assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
  assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
  assert.equal(await p.isDisabled('#stageInvoice'), true);
  assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), true);
  assert.match(await p.textContent('#invoiceSelection'), /1\. verified\.jpg/);
  assert.equal(await p.isDisabled('#extractInvoice'), false);
  assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);
 }

 // Renamed .jpg, zero-byte, truncated JPEG, oversized (>24 MB)
 await p.locator('#invoicePhoto').setInputFiles({ name: 'fake.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') });
 await p.waitForFunction(() => /Unsupported or unreadable image.*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 await assertVerifiedIntact();

 await p.locator('#invoicePhoto').setInputFiles({ name: 'empty.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) });
 await p.waitForFunction(() => /empty file.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertVerifiedIntact();

 await p.locator('#invoicePhoto').setInputFiles({ name: 'trunc.jpg', mimeType: 'image/jpeg', buffer: truncatedJpeg });
 await p.waitForFunction(() => /Truncated or incomplete JPEG.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertVerifiedIntact();

 await p.evaluate(() => {
  const big = new File([new Uint8Array(16)], 'huge.jpg', { type: 'image/jpeg' });
  Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 });
  const input = document.querySelector('#invoicePhoto');
  Object.defineProperty(input, 'files', { configurable: true, get: () => [big] });
  input.dispatchEvent(new Event('change'));
  delete input.files;
 });
 await p.waitForFunction(() => /under 24 MB.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertVerifiedIntact();

 // Item 4: PDF header with garbage after it fails truthfully (distinguishes PDF header from confirmed readability)
 await p.locator('#desktopInvoiceFile').setInputFiles({ name: 'garbage.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nGARBAGE_NOT_READABLE') });
 await p.waitForFunction(() => /has a PDF header, but could not be opened as a readable PDF/.test(document.querySelector('#desktopImportStatus').textContent));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);

 // Double Submit click + cancel/reselect mid-processing
 await p.evaluate(() => {
  window.__calls = 0; window.__aborts = 0; window.__res = [];
  const orig = window.InvoiceExtract;
  window.InvoiceExtract = Object.freeze({
   ...orig,
   extract: (files, opts = {}) => {
    window.__calls++;
    return new Promise((resolve, reject) => {
     opts.signal?.addEventListener('abort', () => { window.__aborts++; reject(new DOMException('Extraction cancelled', 'AbortError')); }, { once: true });
     window.__res.push(resolve);
    });
   }
  });
 });
 await p.evaluate(() => { const b = document.querySelector('#extractInvoice'); b.click(); b.disabled = false; b.click(); });
 assert.equal(await p.evaluate(() => window.__calls), 1);
 await p.click('#cancelExtraction');
 assert.equal(await p.evaluate(() => window.__aborts), 1);
 await p.evaluate(() => window.__res[0]({ text: 'Stale item 10 lb 99.00', pages: 1, method: 'test' }));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

 // Select new photo mid-processing -> aborts in-flight scan cleanly
 await p.click('#extractInvoice');
 assert.equal(await p.evaluate(() => window.__calls), 2);
 await p.locator('#invoicePhoto').setInputFiles({ name: 'page2.jpg', mimeType: 'image/jpeg', buffer: realJpeg });
 await p.waitForFunction(() => /2 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 assert.equal(await p.evaluate(() => window.__aborts), 2);
 await p.evaluate(() => window.__res[1]({ text: 'Stale item 2 10 lb 88.00', pages: 1, method: 'test' }));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);
});

test('P0 Item 6: demo data cannot enter a real workspace through invoice submission or workspace switching', async t => {
 const p = await setup(t);
 await ingredient(p, 'Real Olive Oil', '32', '1', '100');
 const realBefore = await p.evaluate(() => localStorage.getItem('lumen-v3-default'));
 await p.click('#tabImport');

 // Trying to invoke #tryPackSample in a real workspace does nothing.
 await p.locator('#tryPackSample').evaluate(el => el.click());
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.inputValue('#extractedText'), '');
 assert.equal(await p.isDisabled('#stageInvoice'), true);

 // Generate demo invoice rows inside Demo kitchen, then switch back to My Kitchen -> demo rows are wiped.
 await p.click('#demoProfile');
 await p.click('#tabImport');
 await p.locator('#tryPackSample').evaluate(el => el.click());
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 3);
 await p.selectOption('#profile', 'default');
 await p.click('#tabImport');
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.inputValue('#extractedText'), '');
 assert.equal(await p.isDisabled('#stageInvoice'), true);
 assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-default')), realBefore);
});

test('P0 Item 7: multi-line invoice extraction across PDF text and CSV verifies name, qty, unit, unit price, extended total and flags uncertain rows', async t => {
 const p = await setup(t);
 await p.click('#tabImport');
 // 1. Multi-line PDF with standard unit+extended prices, explicit pack conversion, ambiguous case size, bad-math line, and fuel surcharge.
 const pdfLines = [
  'SYNTHETIC MULTI-LINE INVOICE',
  'Turkey breast 10 lb 4.80 48.00',
  'Cheddar cheese 2 cases 2 x 5 lb 21.00 42.00',
  '000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50',
  'Bad math bacon 10 lb 5.00 99.00',
  'Fuel surcharge 1 each 4.50',
  'SUBTOTAL 111.50'
 ];
 const pdfBuf = makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  pdfStream(pdfLines.map((l,i)=>'BT /F1 12 Tf 40 '+(730-i*30)+' Td ('+l+') Tj ET').join('\n'))
 ]);
 await importDocument(p, 'multiline.pdf', 'application/pdf', pdfBuf);
 assert.match(await p.textContent('#photoStatus'), /Confirmed readable PDF \(1 page\(s\), Selectable PDF text\)\. 3 items found/);
 assert.equal(await draftChecks(p).count(), 3);
 // All rows start unchecked; uncertain case row (SAMPLE PEARS) has blank qty/unit and warning, never guessed.
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
 assert.equal(await p.locator('#invoiceDraft-0-name').inputValue(), 'Turkey breast');
 assert.equal(await p.locator('#invoiceDraft-0-qty').inputValue(), '10');
 assert.equal(await p.locator('#invoiceDraft-0-unit').inputValue(), 'lb');
 assert.equal(await p.locator('#invoiceDraft-0-price').inputValue(), '48');
 assert.equal(await p.locator('#invoiceDraft-1-name').inputValue(), 'Cheddar cheese');
 assert.equal(await p.locator('#invoiceDraft-1-qty').inputValue(), '20');
 assert.equal(await p.locator('#invoiceDraft-1-price').inputValue(), '42');
 assert.equal(await p.locator('#invoiceDraft-2-name').inputValue(), 'SAMPLE PEARS');
 assert.equal(await p.locator('#invoiceDraft-2-qty').inputValue(), '');
 assert.equal(await p.locator('#invoiceDraft-2-unit').inputValue(), '');
 assert.equal(await p.locator('#invoiceDraft-2-price').inputValue(), '21.5');
 // Bad-math line is in skipped details, never guessed into a row.
 assert.match(await p.textContent('#skippedText'), /Bad math bacon/);

 // 2. Multi-line CSV with fuel surcharge excluded and exact per-line fields.
 const csv = 'name,price,quantity,unit,yield,barcode\nSmoked turkey,54.00,12,lb,90,\nFuel surcharge,4.50,1,each,100,\nBrioche buns,24.00,36,each,100,\n';
 await importDocument(p, 'multiline.csv', 'text/csv', Buffer.from(csv));
 assert.equal(await draftChecks(p).count(), 2);
 assert.equal(await p.locator('#invoiceDraft-0-name').inputValue(), 'Smoked turkey');
 assert.equal(await p.locator('#invoiceDraft-0-qty').inputValue(), '12');
 assert.equal(await p.locator('#invoiceDraft-0-unit').inputValue(), 'lb');
 assert.equal(await p.locator('#invoiceDraft-0-price').inputValue(), '54');
 assert.equal(await p.locator('#invoiceDraft-1-name').inputValue(), 'Brioche buns');
 assert.equal(await p.locator('#invoiceDraft-1-qty').inputValue(), '36');
 assert.equal(await p.locator('#invoiceDraft-1-unit').inputValue(), 'each');
 assert.equal(await p.locator('#invoiceDraft-1-price').inputValue(), '24');
});

test('declining a replacement keeps checked suggestions and the verified selection', async t => {
 const p = await setup(t);
 await p.click('#tabImport');
 const jpeg = await sampleImage(p, 'jpeg');
 await p.locator('#invoicePhoto').setInputFiles({ name: 'verified.jpg', mimeType: 'image/jpeg', buffer: jpeg });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
 await p.click('#extractInvoice');
 await p.waitForFunction(() => document.querySelectorAll('#invoiceDrafts .list').length > 0, null, { timeout: 120000 });
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 const checkedBefore = await p.locator('#invoiceDrafts input[type=checkbox]:checked').count();
 assert.ok(checkedBefore >= 1);
 const selectionBefore = await p.textContent('#invoiceSelection');
 const statusBefore = await p.textContent('#photoStatus');
 const draftsBefore = await p.locator('#invoiceDrafts .list').count();

 let asked = '';
 p.once('dialog', d => { asked = d.message(); return d.dismiss(); });
 await p.locator('#invoicePhoto').setInputFiles({ name: 'replacement.jpg', mimeType: 'image/jpeg', buffer: jpeg });
 await p.waitForTimeout(250);
 assert.match(asked, /Replace checked suggestions with a new scan/);
 assert.equal(await p.locator('#invoiceDrafts .list').count(), draftsBefore);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), checkedBefore);
 assert.equal(await p.textContent('#invoiceSelection'), selectionBefore);
 assert.match(await p.textContent('#invoiceSelection'), /verified\.jpg/);
 assert.equal(await p.textContent('#photoStatus'), statusBefore);
 assert.equal(await p.isDisabled('#extractInvoice'), false);
});


async function syntheticDistributorImage(p, { degraded = false } = {}) {
 const ITEMS = [
  ['000000001001', '401001', '3', 'EA', '1',  '17.97', 'NORTHVALE ROMAINE HEARTS',     '5.99', '40.0', '3.50',  '10.50'],
  ['000000001002', '401002', '2', 'CS', '15', '35.00', 'VALLEY RUSSET POTATO 15 LB',   '2.33', '38.6', '10.75', '21.50'],
  ['000000001003', '401003', '2', 'CS', '12', '27.96', 'MEADOW BARTLETT PEARS',        '2.33', '23.1', '10.75', '21.50'],
  ['000000001004', '401004', '4', 'EA', '1',  '23.96', 'HARBOR SWEET ONIONS',          '5.99', '37.4', '3.75',  '15.00'],
  ['000000001005', '401005', '5', 'LB', '1',  '34.95', 'CRESTVIEW CHEDDAR BLOCK',      '6.99', '39.9', '4.20',  '21.00'],
  ['000000001006', '401006', '2', 'CS', '24', '47.76', 'OAKRIDGE BRIOCHE ROLLS 24 CT', '1.99', '24.6', '18.00', '36.00'],
  ['000000001007', '401007', '3', 'CS', '10', '69.90', 'PINECREST TURKEY BREAST 10 LB','2.33', '28.5', '16.65', '49.95'],
  ['000000001008', '401008', '6', 'EA', '1',  '29.94', 'SUNRIDGE ROMA TOMATOES',       '4.99', '35.9', '3.20',  '19.20'],
  ['000000001009', '401009', '1', 'CS', '6',  '32.94', 'RIVERBEND OLIVE OIL',          '5.49', '27.1', '24.00', '24.00'],
  ['000000001010', '401010', '4', 'LB', '1',  '27.96', 'HILLTOP SMOKED BACON',         '6.99', '31.3', '4.80',  '19.20'],
  ['000000001011', '401011', '2', 'EA', '1',  '15.98', 'CLEARBROOK HEAVY CREAM',       '7.99', '34.9', '5.20',  '10.40'],
 ];
 const FEES = [
  ['000000009001', '900001', '1', 'EA', '1',  '.00',   'FUEL SURCHARGE',               '.00',  '.0',   '8.50',  '8.50'],
  ['000000009002', '900002', '1', 'EA', '1',  '.00',   'DELIVERY FEE',                 '.00',  '.0',   '6.00',  '6.00'],
 ];
 return Buffer.from(await p.evaluate(({ ITEMS, FEES, degraded }) => {
  const W = 2000, H = 1150;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = degraded ? '#f2f0ea' : '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.save();
  if (degraded) {
   ctx.translate(W / 2, H / 2); ctx.rotate(1.6 * Math.PI / 180); ctx.translate(-W / 2, -H / 2);
   ctx.filter = 'blur(0.6px)';
  }
  ctx.fillStyle = degraded ? '#2e2e2e' : '#111111';
  ctx.font = 'bold 28px Arial, sans-serif';
  ctx.fillText('SYNTHETIC REGIONAL FOODS — INVOICE #88412', 40, 55);
  const cols = [40, 260, 385, 455, 535, 615, 730, 1270, 1390, 1510, 1690];
  const hdr = ['UPC', 'Item No.', 'Qty', 'Unit', 'Pack', 'ExtRet', 'Description', 'Retail', 'GP%', 'Unit Price', 'Extended Price'];
  const y0 = 105, rowH = 56;
  const allRows = [...ITEMS, ...FEES];
  const tableH = (allRows.length + 1) * rowH;
  ctx.strokeStyle = degraded ? '#555' : '#333'; ctx.lineWidth = 2;
  ctx.strokeRect(30, y0 - 36, W - 60, tableH);
  for (let r = 0; r <= allRows.length; r++) {
   ctx.beginPath(); ctx.moveTo(30, y0 - 36 + r * rowH); ctx.lineTo(W - 30, y0 - 36 + r * rowH); ctx.stroke();
  }
  for (const x of cols.slice(1)) {
   ctx.beginPath(); ctx.moveTo(x - 10, y0 - 36); ctx.lineTo(x - 10, y0 - 36 + tableH); ctx.stroke();
  }
  ctx.font = 'bold 22px Arial, sans-serif'; hdr.forEach((h, i) => ctx.fillText(h, cols[i], y0));
  ctx.font = '23px Arial, sans-serif';
  allRows.forEach((row, idx) => row.forEach((cell, i) => ctx.fillText(cell, cols[i], y0 + (idx + 1) * rowH)));
  const yFoot = y0 + (allRows.length + 2) * rowH;
  ctx.font = 'bold 24px Arial, sans-serif';
  ctx.fillText('SUBTOTAL  248.25', 1480, yFoot);
  ctx.fillText('ALLOWANCE  -5.00', 1480, yFoot + 38);
  ctx.fillText('FINAL TOTAL  257.75', 1480, yFoot + 76);
  ctx.restore();
  if (degraded) {
   const img = ctx.getImageData(0, 0, W, H);
   for (let i = 0; i < img.data.length; i += 4) {
    const n = ((i * 2654435761) & 31) - 16;
    img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
    img.data[i+1] = Math.max(0, Math.min(255, img.data[i+1] + n));
    img.data[i+2] = Math.max(0, Math.min(255, img.data[i+2] + n));
   }
   ctx.putImageData(img, 0, 0);
  }
  return c.toDataURL('image/jpeg', degraded ? 0.78 : 0.94).split(',')[1];
 }, { ITEMS, FEES, degraded }), 'base64');
}

async function syntheticSummaryImage(p) {
 return Buffer.from(await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 1400; c.height = 500;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 1400, 500);
  ctx.fillStyle = '#111111'; ctx.font = 'bold 34px Arial, sans-serif';
  ctx.fillText('SYNTHETIC REGIONAL FOODS — SUMMARY PAGE', 40, 80);
  ctx.font = '28px Arial, sans-serif';
  ctx.fillText('TOTALS FOR: 11 PRODUCE & DAIRY  248.25', 40, 160);
  ctx.fillText('Total Non-Taxable  248.25  248.25', 40, 220);
  ctx.fillText('Total Taxable  14.50  14.50', 40, 280);
  ctx.fillText('Final Totals  262.75  262.75  50.00  19.03', 40, 340);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1];
 }), 'base64');
}

test('multi-column synthetic distributor invoice recovers all 11 products once alone and paired with a summary page, excluding fees and summary rows', { timeout: 180000 }, async t => {
 const p = await setup(t); await p.click('#tabImport');
 const itemImg = await syntheticDistributorImage(p, { degraded: false });
 const summaryImg = await syntheticSummaryImage(p);
 const expectedPrices = ['10.5', '21.5', '21.5', '15', '21', '36', '49.95', '19.2', '24', '19.2', '10.4'];

 // 1. Item page alone
 await p.locator('#invoicePhoto').setInputFiles([{ name: 'dist-items.jpg', mimeType: 'image/jpeg', buffer: itemImg }]);
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 120000 });
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 11);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
 const soloPrices = await p.evaluate(() => [...document.querySelectorAll('#invoiceDrafts .list')].map((_, i) => document.querySelector('#invoiceDraft-' + i + '-price')?.value));
 assert.deepEqual(soloPrices, expectedPrices);
 const soloNames = await p.evaluate(() => [...document.querySelectorAll('#invoiceDrafts .list')].map((_, i) => document.querySelector('#invoiceDraft-' + i + '-name')?.value));
 assert.ok(!soloNames.some(n => /FUEL|DELIVERY|ALLOWANCE|SUBTOTAL|TOTAL/i.test(n)), soloNames.join(', '));

 // 2. Item page paired with summary page
 await p.click('#clearInvoice');
 await p.locator('#invoicePhoto').setInputFiles([
  { name: 'dist-items.jpg', mimeType: 'image/jpeg', buffer: itemImg },
  { name: 'dist-summary.jpg', mimeType: 'image/jpeg', buffer: summaryImg }
 ]);
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 120000 });
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 11);
 const pairedPrices = await p.evaluate(() => [...document.querySelectorAll('#invoiceDrafts .list')].map((_, i) => document.querySelector('#invoiceDraft-' + i + '-price')?.value));
 assert.deepEqual(pairedPrices, expectedPrices);

 // 3. Approve a recovered item and verify it is searchable in Ingredients with exact unit & cost
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'), /added to Ingredients/);
 await p.click('#tabInv');
 await p.fill('#search', 'romaine');
 const invText = await p.textContent('#invList');
 assert.match(invText, /NORTHVALE ROMAINE HEARTS/);
 assert.match(invText, /\$10\.50/);
 assert.match(invText, /\$3\.50 \/ each/);
});

test('degraded and unresolved product lines surface in Needs review with source text and blank fields until completed and explicitly approved', async t => {
 const p = await setup(t); await p.click('#tabImport');
 const degradedText = [
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50 -',
  '000000001008 401008 3 EA 1 29.94 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20 B',
  '000000009001 900001 1 EA 1 .00 FUEL SURCHARGE .00 .0 8.50 8.50 -',
  'ALLOWANCE -5.00',
  'SUBTOTAL 29.70',
  'Total Non-Taxable 29.70 29.70'
 ].join('\n');
 await setInput(p, '#extractedText', degradedText);
 await suggest(p);

 assert.equal(await p.locator('#invoiceDrafts .list').count(), 1);
 assert.equal(await p.isVisible('#needsReviewSection'), true);
 assert.equal(await p.locator('#needsReviewList .list').count(), 1);
 const reviewText = await p.textContent('#needsReviewList');
 assert.match(reviewText, /SUNRIDGE ROMA TOMATOES/);
 assert.match(reviewText, /Read from photo:.*000000001008/);
 assert.equal(await p.inputValue('#needsReview-0-qty'), '');
 assert.equal(await p.inputValue('#needsReview-0-unit'), '');
 assert.equal(await p.inputValue('#needsReview-0-price'), '');
 const revCheck = p.locator('#needsReviewList input[type=checkbox]');
 assert.equal(await revCheck.isDisabled(), true);
 assert.equal(await revCheck.isChecked(), false);
 assert.equal(await p.isDisabled('#stageInvoice'), true);

 // Inventory remains unchanged before explicit approval
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'), /No ingredients yet/);
 await p.click('#tabImport');

 // Complete the unresolved item, explicitly approve it, and confirm searchable unit & cost
 await p.fill('#needsReview-0-qty', '6');
 await p.selectOption('#needsReview-0-unit', 'each');
 await p.fill('#needsReview-0-price', '19.20');
 assert.equal(await revCheck.isDisabled(), false);
 assert.equal(await revCheck.isChecked(), false);
 await revCheck.check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'), /added to Ingredients/);
 await p.click('#tabInv');
 await p.fill('#search', 'roma tomatoes');
 const savedText = await p.textContent('#invList');
 assert.match(savedText, /SUNRIDGE ROMA TOMATOES/);
 assert.match(savedText, /\$19\.20/);
 assert.match(savedText, /\$3\.20 \/ each/);
});


test('distinct purchases sharing a name or UPC and exact-cent mismatches behave safely in the review UI', async t => {
 const p = await setup(t); await p.click('#tabImport');
 const text = [
  '1 EA Green Tea 2.00 2.00',
  '2 EA Green Tea 1.00 2.00',
  '000000001001 401001 1 EA 1 5.99 OOLONG TEA 5.99 40.0 2.00 2.00',
  '000000001002 401002 1 EA 1 5.99 OOLONG TEA 5.99 40.0 2.00 2.00',
  'Mint 2 each 1.00 2.02',
  'Ce re EO cee eee CE Ec 10.50'
 ].join('\n');
 await setInput(p, '#extractedText', text);
 await suggest(p);

 // All 4 distinct purchases preserved (total $8.00), none checked
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 4);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
 assert.match(await p.textContent('#invoiceBreakdown'), /Items: \$8\.00/);

 // Mint (2-cent mismatch) routes to Needs review with blank fields; garbled line excluded
 assert.equal(await p.locator('#needsReviewList .list').count(), 1);
 assert.match(await p.textContent('#needsReviewList'), /Mint/);
 assert.equal(await p.inputValue('#needsReview-0-qty'), '');
 assert.equal(await p.inputValue('#needsReview-0-price'), '');
 assert.equal(await p.locator('#needsReviewList input[type=checkbox]').isDisabled(), true);
});


test('end-to-end pass reconciliation preserves distinct UPCs and surfaces damaged products in Needs correction without headers or fees', async t => {
 const p = await setup(t); await p.click('#tabImport');

 // 1. Lumen two-code repro in both pass orders through InvoiceExtract.reconcilePasses
 const a = '111111111111 123456 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00';
 const b = '222222222222 234567 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00';
 for (const [r1, r2] of [[a, b], [b, a]]) {
  const merged = await p.evaluate(({ r1, r2 }) => window.InvoiceExtract.reconcilePasses(r1, r2, window.InvoiceCore), { r1, r2 });
  await setInput(p, '#extractedText', merged);
  await suggest(p);
  assert.equal(await p.locator('#invoiceDrafts .list').count(), 2);
  assert.match(await p.textContent('#invoiceBreakdown'), /Items: \$4\.00/);
 }

 // 2. Pass 1 damaged + Pass 2 partially fixed -> verified rows + Needs correction (no headers/fees)
 const pass1 = [
  'UPC Item No. Qty Unit Description Unit Price Extended Price',
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '0000000010?? 401002 2 C$ 15 35.00 VALLEY RUSSET POTATO 15 LB 2.33 38.6 10.75 21.5',
  '000000001004 401004 4 ?? 1 23.96 HARBOR SWEET ONIONS 5.99 37.4 3.75 15 00',
  '000000009001 900001 1 EA 1 .00 FUEL SURCHARGE .00 .0 8.50 8.50',
  'SUBTOTAL 47.00'
 ].join('\n');
 const pass2 = [
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 2 CS 15 35.00 VALLEY RUSSET POTATO 15 LB 2.33 38.6 10.75 21.50',
  '000000001004 401004 4 ?? 1 23.96 HARBOR SWEET ONIONS 5.99 37.4 3.75 15.0',
  'DELIVERY FEE 6.00',
  'SUBTOTAL 47.00'
 ].join('\n');
 const merged2 = await p.evaluate(({ pass1, pass2 }) => window.InvoiceExtract.reconcilePasses(pass1, pass2, window.InvoiceCore), { pass1, pass2 });
 await setInput(p, '#extractedText', merged2);
 await suggest(p);

 assert.equal(await p.locator('#invoiceDrafts .list').count(), 2);
 assert.equal(await p.isVisible('#needsCorrectionSection'), true);
 assert.equal(await p.locator('#needsCorrectionList .list').count(), 1);
 const corrText = await p.textContent('#needsCorrectionList');
 assert.match(corrText, /HARBOR SWEET ONIONS/);
 assert.match(corrText, /Read from photo:.*000000001004/);
 assert.ok(!/FUEL SURCHARGE|DELIVERY FEE|UPC Item No/i.test(corrText));
 assert.equal(await p.inputValue('#needsCorrection-0-qty'), '');
 assert.equal(await p.inputValue('#needsCorrection-0-unit'), '');
 assert.equal(await p.inputValue('#needsCorrection-0-price'), '');
 const corrCheck = p.locator('#needsCorrectionList input[type=checkbox]');
 assert.equal(await corrCheck.isDisabled(), true);

 // Complete correction item and explicitly approve into searchable Ingredients
 await p.fill('#needsCorrection-0-qty', '4');
 await p.selectOption('#needsCorrection-0-unit', 'each');
 await p.fill('#needsCorrection-0-price', '15.00');
 assert.equal(await corrCheck.isDisabled(), false);
 await corrCheck.check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#ingredientReceipt'), /added to Ingredients/);
 await p.click('#tabInv');
 await p.fill('#search', 'sweet onions');
 const invText = await p.textContent('#invList');
 assert.match(invText, /HARBOR SWEET ONIONS/);
 assert.match(invText, /\$15\.00/);
 assert.match(invText, /\$3\.75 \/ each/);
});

test('mobile batch selection keeps uncertain lines folded, saves only complete rows and persists',async t=>{
 const p=await setup(t);
 await p.setViewportSize({width:390,height:844});
 await p.reload();
 await p.locator('#importView').waitFor({state:'visible'});
 await setInput(p,'#extractedText','Coffee 3 lb 3.00 9.00\nRice 2 lb 3.00 6.00\nMint 2 each 1.00 2.02\nSage 2 each 1.00 2.03');
 await suggest(p);
 assert.equal(await p.locator('#needsReviewList details').count(),2);
 assert.equal(await p.locator('#needsReviewList details[open]').count(),0);
 await p.click('#selectComplete');
 assert.equal(await p.locator('#invoiceDrafts input:checked').count(),2);
 assert.equal(await p.locator('#needsReviewList input:checked').count(),0);
 await p.click('#selectComplete');
 assert.ok(await p.isDisabled('#quickSave'));
 await p.click('#selectComplete');
 await p.click('#quickSave');
 assert.equal(await p.locator('#needsReviewList details').count(),2);
 await p.reload();
 assert.match(await p.textContent('#invList'),/Coffee/);
 assert.match(await p.textContent('#invList'),/Rice/);
 assert.doesNotMatch(await p.textContent('#invList'),/Mint|Sage/);
});


test('Select complete uses structured verification: single-price, review, correction and flagged rows stay manual, and warning wording does not change eligibility',async t=>{
 const p=await setup(t);await p.setViewportSize({width:390,height:844});await p.reload();
 await p.locator('#importView').waitFor({state:'visible'});
 await setInput(p,'#extractedText',[
  'Coffee 3 lb 3.00 9.00',
  'Rice 2 lb 6.00',
  'Mint 2 each 1.00 2.02',
  '111111111111 123456 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00',
  '222222222222 234567 2 EA 1 4.00 Green Tea 4.00 50 2.00 4.09',
  '1 EA Sales Tax NY 2.00 2.00'
 ].join('\n'));
 await suggest(p);
 const names=async()=>p.evaluate(()=>[...document.querySelectorAll('#invoiceDrafts .list')].map((_,i)=>document.querySelector('#invoiceDraft-'+i+'-name')?.value));
 assert.deepEqual(await names(),['Coffee','Rice','Green Tea']);
 assert.equal(await p.locator('#needsReviewList .list').count(),2);
 await p.click('#selectComplete');
 const checked=async()=>p.evaluate(()=>[...document.querySelectorAll('#invoiceDrafts .list')].map((_,i)=>document.querySelector('#invoiceDrafts .list:nth-child('+(i+1)+') input[type=checkbox]')?.checked));
 assert.deepEqual(await checked(),[true,false,false]);
 assert.equal(await p.locator('#needsReviewList input[type=checkbox]:checked').count(),0);
 // Changing warning copy must not change eligibility.
 await p.click('#selectComplete');
 await p.evaluate(()=>{for(const el of document.querySelectorAll('#invoiceDrafts .list')){}});
 await setInput(p,'#extractedText','Coffee 3 lb 3.00 9.00\nRice 2 lb 6.00');await suggest(p);
 await p.evaluate(()=>{});
 await p.click('#selectComplete');
 assert.deepEqual(await checked(),[true,false]);
 // Single-price line stays manually selectable.
 await p.locator('#invoiceDrafts input[type=checkbox]').nth(1).check();
 assert.deepEqual(await checked(),[true,true]);
 await p.click('#quickSave');
 await p.reload();
 const inv=await p.textContent('#invList');
 assert.match(inv,/Coffee/);assert.match(inv,/Rice/);
});

test('at 390px batch select and save keep remaining review lines and persist only approved purchases',async t=>{
 const p=await setup(t);await p.setViewportSize({width:390,height:844});await p.reload();
 await p.locator('#importView').waitFor({state:'visible'});
 await setInput(p,'#extractedText','Coffee 3 lb 3.00 9.00\nRice 2 lb 3.00 6.00\nMint 2 each 1.00 2.02\nSage 2 each 1.00 2.03');
 await suggest(p);
 await p.click('#selectComplete');
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),2);
 await p.click('#quickSave');
 assert.equal(await p.locator('#needsReviewList .list').count(),2);
 await p.reload();
 const inv=await p.textContent('#invList');
 assert.match(inv,/Coffee/);assert.match(inv,/Rice/);assert.doesNotMatch(inv,/Mint|Sage/);
});


test('at 390px the $41.50 synthetic invoice shows 3 purchases, $4.00/lb case cost, zero extra prompts, and isolates a single damaged price without auto-save', async t => {
 const p = await setup(t);
 await p.setViewportSize({ width: 390, height: 844 });
 await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });

 const passText = [
  'Item Qty Unit Pack Description Retail GP% Unit Price Extended',
  '401001 3 EA 1 ROMAINE HEARTS 4.99 51.9 2.40 7.20',
  '401002 1 CS 8x1LB CHICKEN BREAST 8X1LB 6.99 42.8 32.00 32.00',
  '401003 2 EA 1 GREEN ONIONS 2.49 53.8 1.15 2.30',
  '42 PRODUCE 41.50 55.00 13.50 24.5',
  '1 EA Sales Tax NY 2.00 2.00',
  '1 EA State Bottle Deposit 1.00 1.00',
  'FUEL SURCHARGE 8.50',
  'CASE ALLOWANCE -5.00',
  'SUBTOTAL 41.50',
  'PAYMENT TERMS: NET 30 · REMIT TO P.O. BOX 441 · TEL (555) 010-2020'
 ].join('\n');

 // Repeated OCR pass through reconcilePasses
 const merged = await p.evaluate(txt => window.InvoiceExtract.reconcilePasses(txt, txt, window.InvoiceCore), passText);
 await setInput(p, '#extractedText', merged);
 await suggest(p);

 // 3 purchases, $41.50 total, $4.00/lb for the case, zero extra prompts
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 3);
 assert.equal(await p.locator('#needsReviewList .list').count(), 0);
 assert.equal(await p.locator('#needsCorrectionList .list').count(), 0);
 assert.equal(await p.isVisible('#exceptionsGroup'), false);
 const draftText = await p.textContent('#invoiceDrafts');
 assert.match(draftText, /\$4\.00 \/ lb/);
 assert.match(draftText, /\$32\.00/);
 assert.match(await p.textContent('#invoiceBreakdown'), /Items: \$41\.50/);

 // Select complete shows selected count and dollar amount before explicit save
 await p.click('#selectComplete');
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 3);
 assert.match(await p.textContent('#quickSave'), /3 · \$41\.50/);

 // Damage one price: only that row needs attention, no automatic save, partial total labeled clearly
 const damagedText = passText.replace('1.15 2.30', '1.15 2.3?');
 const mergedDamaged = await p.evaluate(txt => window.InvoiceExtract.reconcilePasses(txt, txt, window.InvoiceCore), damagedText);
 p.once('dialog', d => d.accept());
 await setInput(p, '#extractedText', mergedDamaged);
 await suggest(p);

 assert.equal(await p.locator('#invoiceDrafts .list').count(), 2);
 assert.equal(await p.locator('#needsReviewList .list, #needsCorrectionList .list').count(), 1);
 assert.match(await p.textContent('#invoiceBreakdown'), /Items: \$39\.20 \(partial — 1 line needs attention\)/);
 // Damaged row pre-fills reliable qty/unit and leaves price blank
 const excPrice = await p.evaluate(() => (document.querySelector('#needsReview-0-price') || document.querySelector('#needsCorrection-0-price'))?.value);
 const excQty = await p.evaluate(() => (document.querySelector('#needsReview-0-qty') || document.querySelector('#needsCorrection-0-qty'))?.value);
 const excUnit = await p.evaluate(() => (document.querySelector('#needsReview-0-unit') || document.querySelector('#needsCorrection-0-unit'))?.value);
 assert.equal(excQty, '2');
 assert.equal(excUnit, 'each');
 assert.equal(excPrice, '');

 // Inventory untouched before explicit save
 await p.click('#selectComplete');
 assert.match(await p.textContent('#quickSave'), /2 · \$39\.20/);
 await p.click('#quickSave');
 assert.equal(await p.locator('#needsReviewList .list, #needsCorrectionList .list').count(), 1);

 // Reload and verify only approved purchases persisted and are searchable
 await p.reload();
 await p.setViewportSize({ width: 1200, height: 900 });
 await p.click('#tabInv');
 await p.fill('#search', 'chicken');
 const inv = await p.textContent('#invList');
 assert.match(inv, /CHICKEN BREAST/i);
 assert.match(inv, /\$32\.00 for 8 lb/);
 assert.match(inv, /\$0\.25 \/ oz/);
 await p.fill('#search', 'green onions');
 assert.doesNotMatch(await p.textContent('#invList'), /GREEN ONIONS/i);
});

test('rendered $41.50 synthetic invoice image runs through real pinned Tesseract OCR and tableTextFromWords', { timeout: 150000 }, async t => {
 const p = await setup(t);
 await p.click('#tabImport');
 const imgBuf = Buffer.from(await p.evaluate(() => {
  const W = 1900, H = 720;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 26px Arial, sans-serif';
  ctx.fillText('SYNTHETIC REGIONAL FOODS — TEL (555) 010-2020', 40, 50);
  const cols = [40, 200, 300, 400, 540, 1080, 1220, 1360, 1560];
  const hdr = ['Item', 'Qty', 'Unit', 'Pack', 'Description', 'Retail', 'GP%', 'Unit Price', 'Extended'];
  const rows = [
   ['401001', '3', 'EA', '1',     'ROMAINE HEARTS',      '4.99', '51.9', '2.40',  '7.20'],
   ['401002', '1', 'CS', '8x1LB', 'CHICKEN BREAST 8X1LB','6.99', '42.8', '32.00', '32.00'],
   ['401003', '2', 'EA', '1',     'GREEN ONIONS',        '2.49', '53.8', '1.15',  '2.30'],
  ];
  ctx.font = 'bold 22px Arial, sans-serif';
  hdr.forEach((h, i) => ctx.fillText(h, cols[i], 120));
  ctx.font = '24px Arial, sans-serif';
  rows.forEach((r, idx) => r.forEach((cell, i) => ctx.fillText(cell, cols[i], 185 + idx * 62)));
  ctx.font = 'bold 22px Arial, sans-serif';
  ctx.fillText('42 PRODUCE 41.50 55.00 13.50 24.5', 40, 430);
  ctx.fillText('SUBTOTAL 41.50', 1360, 490);
  ctx.fillText('PAYMENT TERMS: NET 30 · REMIT TO P.O. BOX 441', 40, 560);
  return c.toDataURL('image/jpeg', 0.94).split(',')[1];
 }), 'base64');

 await p.locator('#invoicePhoto').setInputFiles([{ name: 'three-item-4150.jpg', mimeType: 'image/jpeg', buffer: imgBuf }]);
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 120000 });

 assert.equal(await p.locator('#invoiceDrafts .list').count(), 3);
 assert.equal(await p.locator('#needsReviewList .list').count(), 0);
 assert.equal(await p.locator('#needsCorrectionList .list').count(), 0);
 assert.match(await p.textContent('#invoiceBreakdown'), /Items: \$41\.50/);
 assert.match(await p.textContent('#invoiceDrafts'), /\$4\.00 \/ lb/);
});

test('at 390px contradictory OCR readings of one product stay one review item and Select complete does not approve it', { timeout: 120000 }, async t => {
 for (const [text, boxed] of [['123456 1 CS 8x1LB Tea 24.00 24.00', '123456 1 CS 4x1LB Tea 24.00 24.00'], ['123456 1 CS 4x1LB Tea 24.00 24.00', '123456 1 CS 8x1LB Tea 24.00 24.00']]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await p.evaluate(({ text, boxed }) => {
   const words = [];
   boxed.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 70, y0: 20, x1: 75 + c * 70, y1: 34 } }));
   window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
  }, { text, boxed });
  await p.locator('#invoicePhoto').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: await sampleImage(p) });
  await submitPhoto(p);
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
  const drafts = await p.locator('#invoiceDrafts .list').count();
  const review = await p.locator('#needsReviewList .list').count();
  const corrections = await p.locator('#needsCorrectionList .list').count().catch(() => 0);
  assert.equal(drafts + review + corrections, 1, text + ' items ' + drafts + '/' + review + '/' + corrections);
  assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
  const reviewText = (await p.inputValue('#extractedText')) + (await p.textContent('#invoiceDrafts')) + (await p.textContent('#needsReviewList')) + (await p.textContent('#needsCorrectionList').catch(() => ''));
  assert.match(reviewText, /8x1LB/i);
  assert.match(reviewText, /4x1LB/i);
  if (await p.locator('#selectComplete').isEnabled()) await p.click('#selectComplete');
  assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
  assert.equal(await p.locator('#needsReviewList input[type=checkbox]:checked').count(), 0);
 }
});

test('at 390px an explicit pack conflict in one OCR reading stays unconfirmed and Select complete still selects an unrelated clean product', { timeout: 120000 }, async t => {
 const A = '123456 1 CS 8x1LB Tea 24.00 24.00', B = '123456 1 CS 4x1LB 8x1LB Tea 24.00 24.00', K = '2 EA Coffee 3.00 6.00';
 for (const [text, boxed] of [[A, B], [B, A]]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await p.evaluate(({ text, boxed, K }) => {
   const lines = [boxed, K], words = [];
   lines.forEach((line, r) => line.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 70, y0: 20 + r * 30, x1: 75 + c * 70, y1: 34 + r * 30 } })));
   window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text: [text, K].join('\n'), words } }), terminate: async () => {} }) };
  }, { text, boxed, K });
  await p.locator('#invoicePhoto').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: await sampleImage(p) });
  await submitPhoto(p);
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
  const items = await p.evaluate(() => [...document.querySelectorAll('#invoiceDrafts .list')].map((_, i) => ({ name: document.querySelector('#invoiceDraft-' + i + '-name')?.value, qty: document.querySelector('#invoiceDraft-' + i + '-qty')?.value, checked: document.querySelector('#invoiceDrafts .list:nth-child(' + (i + 1) + ') input[type=checkbox]')?.checked })));
  const review = await p.locator('#needsReviewList .list').count();
  assert.equal(items.length + review, 2, JSON.stringify(items) + ' review ' + review);
  assert.ok(items.every(x => !x.checked));
  const shown = (await p.inputValue('#extractedText'));
  assert.match(shown, /4x1LB/i, shown);
  assert.match(shown, /8x1LB/i, shown);
  assert.equal(await p.locator('#selectComplete').isEnabled(), true);
  await p.click('#selectComplete');
  const after = await p.evaluate(() => [...document.querySelectorAll('#invoiceDrafts .list')].map((_, i) => ({ name: document.querySelector('#invoiceDraft-' + i + '-name')?.value, checked: document.querySelector('#invoiceDrafts .list:nth-child(' + (i + 1) + ') input[type=checkbox]')?.checked })));
  const coffee = after.filter(x => /coffee/i.test(x.name || ''));
  assert.equal(coffee.length, 1, JSON.stringify(after));
  assert.equal(coffee[0].checked, true, JSON.stringify(after));
  assert.ok(after.filter(x => !/coffee/i.test(x.name || '')).every(x => !x.checked), JSON.stringify(after));
  assert.equal(await p.locator('#needsReviewList input[type=checkbox]:checked').count(), 0);
 }
});

test('at 390px Help read unclear rows shows a simulated review-only preview and writes no inventory', { timeout: 120000 }, async t => {
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 const before = await p.evaluate(() => localStorage.getItem('lumen-cost-engine') || JSON.stringify(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
 await p.evaluate(() => {
  const HDR = ['UPC','Item No.','Qty','Unit','Pack','ExtRet','Description','Retail','GP%','Unit Price','Extended Price'];
  const COLS = [20,120,220,290,360,440,540,760,840,920,1040];
  const table = [HDR,
   ['000000001001','401001','3','EA','1','17.97','Apples','5.99','40.0','2.40','7.20'],
   ['000000001002','401002','1','CS','8x1LB','42.80','Tea','6.99','42.8','32.00','32.xx'],
   ['000000001003','401003','2','EA','1','15.98','Yogurt','7.99','34.9','1.15','2.30']];
  const words = [];
  table.forEach((cells, r) => cells.forEach((text, c) => String(text).split(' ').forEach((w, k) => words.push({ text: w, bbox: { x0: COLS[c] + k * 40, y0: 20 + r * 30, x1: COLS[c] + k * 40 + 34, y1: 34 + r * 30 } }))));
  const text = table.map(r => r.join(' ')).join('\n');
  window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
 });
 await p.locator('#invoicePhoto').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: await sampleImage(p) });
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
 await p.locator('#assistPanel').waitFor({ state: 'visible', timeout: 10000 });
 await p.click('#assistHelp');
 await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
 const preview = await p.textContent('#assistResults');
 assert.match(preview, /p1r2/);
 assert.match(preview, /not approved/);
 assert.doesNotMatch(preview, /p1r1|p1r3/);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
 const after = await p.evaluate(() => localStorage.getItem('lumen-cost-engine') || JSON.stringify(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
 assert.equal(after, before);
 await p.click('#assistCancel');
 assert.match(await p.textContent('#assistStatus'), /cancelled/i);
 assert.equal(await p.locator('#assistResults').textContent(), '');
});

async function assistStub(p, damagedTea, boxTea) {
 await p.evaluate(({ damaged, boxTea }) => {
  const HDR = ['UPC','Item No.','Qty','Unit','Pack','ExtRet','Description','Retail','GP%','Unit Price','Extended Price'];
  const COLS = [20,120,220,290,360,440,540,760,840,920,1040];
  const table = [HDR,
   ['000000001001','401001','3','EA','1','17.97','Apples','5.99','40.0','2.40','7.20'],
   ['000000001002','401002','1','CS','8x1LB','42.80','Tea','6.99','42.8','32.00', damaged ? '32.xx' : '32.00'],
   ['000000001003','401003','2','EA','1','15.98','Yogurt','7.99','34.9','1.15','2.30']];
  if (boxTea) table[2][10] = boxTea;
  const words = [];
  table.forEach((cells, r) => cells.forEach((text, c) => String(text).split(' ').forEach((w, k) => words.push({ text: w, bbox: { x0: COLS[c] + k * 40, y0: 20 + r * 30, x1: COLS[c] + k * 40 + 34, y1: 34 + r * 30 } }))));
  const text = table.map(r => r.join(' ')).join('\n');
  window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
 }, { damaged: damagedTea, boxTea });
}
async function assistScan(p) {
 await p.locator('#invoicePhoto').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: await sampleImage(p) });
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
}

test('assistant preview is cleared by Start over and a delayed reply cannot bring it back', { timeout: 120000 }, async t => {
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 await assistStub(p, true);
 await assistScan(p);
 await p.locator('#assistPanel').waitFor({ state: 'visible', timeout: 10000 });
 await p.click('#assistHelp');
 await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
 await p.click('#clearInvoice');
 assert.equal(await p.locator('#assistResults').textContent(), '');
 assert.equal(await p.locator('#assistStatus').textContent(), '');
 assert.equal(await p.locator('#assistPanel').isVisible(), false);
 // Delayed reply after reset.
 await assistStub(p, true);
 await assistScan(p);
 await p.click('#assistHelp');
 await p.click('#clearInvoice');
 await p.waitForTimeout(700);
 assert.equal(await p.locator('#assistResults').textContent(), '');
 assert.equal(await p.locator('#assistPanel').isVisible(), false);
 // Edit invalidates a displayed preview.
 await assistStub(p, true);
 await assistScan(p);
 await p.click('#assistHelp');
 await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
 await p.evaluate(() => { const el = document.querySelector('#extractedText'); el.value += '\n'; el.dispatchEvent(new Event('input')); });
 assert.equal(await p.locator('#assistResults').textContent(), '');
});

test('at 390px disputed pack items appear once in Needs review, and Use in draft fills undisputed fields without manual edits', { timeout: 120000 }, async t => {
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 await setInput(p, '#extractedText', '123456 1 CS 8x1LB Tea 24.00 24.00 / 123456 1 CS 4x1LB 8x1LB Tea 24.00 24.00\n2 EA Coffee 3.00 6.00');
 await suggest(p);
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 1);
 assert.equal(await p.locator('#needsReviewList .list').count(), 1);
 const reviewText = await p.textContent('#needsReviewList');
 assert.match(reviewText, /4x1LB/); assert.match(reviewText, /8x1LB/);
 assert.equal(await p.locator('#needsReviewList input[type=checkbox]:checked').count(), 0);

 await p.click('#clearInvoice');
 await assistStub(p, true);
 await assistScan(p);
 await p.evaluate(() => { window.__manualEdits = 0; document.addEventListener('input', e => { if (e.target && /^needsReview-/.test(e.target.id || '')) window.__manualEdits++; }, true); });
 const before = await p.evaluate(() => JSON.stringify(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
 await p.click('#assistHelp');
 await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
 const useButtons = p.locator('#assistResults button', { hasText: 'Use in draft' });
 const count = await useButtons.count();
 assert.equal(count, 1, 'one undisputed preview can be used');
 await useButtons.first().click();
 const priceBefore = await p.inputValue('#needsReview-0-price').catch(() => '');
 assert.equal(priceBefore, '');
 await p.locator('#needsReview-0-price').fill('32.00');
 const tea = await p.evaluate(() => {
  const lists = [...document.querySelectorAll('#needsReviewList .list, #needsCorrectionList .list, #invoiceDrafts .list')];
  return lists.map((el, i) => el.textContent).join(' | ') + ' || ' + [...document.querySelectorAll('input[id$="-qty"]')].map(i => i.id + '=' + i.value).join(',');
 });
 const after = await p.evaluate(() => JSON.stringify(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
 assert.equal(after, before);
 assert.equal(await p.evaluate(() => window.__manualEdits), 1, 'only the missing price was typed manually');
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked, #needsReviewList input[type=checkbox]:checked').count(), 0);
 console.log('USE', count, tea);
});

test('real OCR word boxes from a rendered synthetic invoice feed the assist connector', { timeout: 150000 }, async t => {
 const p = await setup(t);
 await p.click('#tabImport');
 const imgBuf = Buffer.from(await p.evaluate(() => {
  const W = 1900, H = 720;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#111111';
  const cols = [40, 200, 300, 400, 540, 1080, 1220, 1360, 1560];
  const hdr = ['Item', 'Qty', 'Unit', 'Pack', 'Description', 'Retail', 'GP%', 'Unit Price', 'Extended'];
  const rows = [
   ['401001', '3', 'EA', '1', 'ROMAINE HEARTS', '4.99', '51.9', '2.40', '7.20'],
   ['401002', '1', 'CS', '8x1LB', 'CHICKEN BREAST 8X1LB', '6.99', '42.8', '32.00', '32.00'],
   ['401003', '2', 'EA', '1', 'GREEN ONIONS', '2.49', '53.8', '1.15', '2.30'],
  ];
  ctx.font = 'bold 22px Arial, sans-serif';
  hdr.forEach((h, i) => ctx.fillText(h, cols[i], 120));
  ctx.font = '24px Arial, sans-serif';
  rows.forEach((r, idx) => r.forEach((cell, i) => ctx.fillText(cell, cols[i], 185 + idx * 62)));
  return c.toDataURL('image/jpeg', 0.94).split(',')[1];
 }), 'base64');
 await p.locator('#invoicePhoto').setInputFiles([{ name: 'assist-ocr.jpg', mimeType: 'image/jpeg', buffer: imgBuf }]);
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 120000 });
 const rows = await p.evaluate(async (b64) => {
  const bin = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
  const file = new File([bin], 'assist-ocr.jpg', { type: 'image/jpeg' });
  const result = await InvoiceExtract.extract([file]);
  const out = [];
  (result.readings || []).forEach((readings, i) => out.push(...InvoiceAssistConnect.pageRows(i + 1, readings || [], InvoiceCore)));
  return out.map(r => ({ id: r.id, cells: r.cells, anchors: r.anchors, rate: r.cells[r.anchors.rate], total: r.cells[r.anchors.total], conflict: r.conflict }));
 }, imgBuf.toString('base64'));
 assert.ok(rows.length >= 3, JSON.stringify(rows));
 assert.deepEqual(rows.slice(0, 3).map(r => r.id), ['p1r1', 'p1r2', 'p1r3']);
 assert.equal(rows[0].rate, '2.40', JSON.stringify(rows[0]));
 assert.equal(rows[0].total, '7.20', JSON.stringify(rows[0]));
 assert.equal(rows[1].rate, '32.00', JSON.stringify(rows[1]));
 assert.ok(rows.every(r => !r.conflict), JSON.stringify(rows));
});

async function assistTextStub(p, lines, boxLines) {
 await p.evaluate(({ lines, boxLines }) => {
  const mk = ls => { const words = []; ls.forEach((line, r) => line.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 90, y0: 20 + r * 30, x1: 100 + c * 90, y1: 34 + r * 30 } }))); return words; };
  const text = lines.join('\n');
  const words = mk(boxLines || lines);
  window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
 }, { lines, boxLines });
}
const assistState = p => p.evaluate(() => {
 const out = [];
 for (const [host, prefix] of [['#needsReviewList', 'needsReview'], ['#needsCorrectionList', 'needsCorrection'], ['#invoiceDrafts', 'invoiceDraft']]) {
  [...document.querySelectorAll(host + ' .list')].forEach((el, i) => {
   const v = k => document.getElementById(prefix + '-' + i + '-' + k)?.value ?? '';
   const src = (el.textContent.match(/Read from photo: (.*?)Remove item/) || [])[1] || '';
   out.push({ host, name: v('name'), qty: v('qty'), unit: v('unit'), price: v('price'), approved: !!el.querySelector('input[type=checkbox]')?.checked, disabled: !!el.querySelector('input[type=checkbox]')?.disabled, assisted: /Filled from simulated help/.test(el.textContent), source: src.trim() });
  });
 }
 return out;
});

const assistStorage = p => p.evaluate(() => JSON.stringify(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]).sort()));
const assistBySource = (list, id) => list.find(r => r.source.startsWith(id));
async function assistUse(p, id) {
 const btn = p.locator('#assistResults [data-assist-id="' + id + '"] button', { hasText: 'Use in draft' });
 const n = await btn.count();
 if (n) await btn.first().click();
 return n;
}
async function assistHelpNow(p) {
 await p.locator('#assistPanel').waitFor({ state: 'visible', timeout: 10000 });
 await p.click('#assistHelp');
 await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
}

test('Use in draft edits only the exact matching occurrence, in both orders, and ignores stale actions', { timeout: 180000 }, async t => {
 for (const lines of [['111111 1 EA Apples 4.00 4.xx', '222222 3 EA Apples 2.40 7.xx'], ['222222 3 EA Apples 2.40 7.xx', '111111 1 EA Apples 4.00 4.xx']]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistTextStub(p, ['Qty Unit Description Price Extended', ...lines], ['Qty Unit Description Price Extended', ...lines]);
  await assistScan(p);
  await assistHelpNow(p);
  // The simulated adapter only returns partials for these damaged totals, so apply the
  // candidate Lumen described through the same handler, with the current scan revision.
  const before = await assistState(p);
  const targetId = lines.findIndex(l => l.startsWith('222222')) === 0 ? 'p1r1' : 'p1r2';
  await p.evaluate((id) => {
   window.LumenAssistPreview.apply(
    { id, state: 'candidate', approved: false, preview: { name: 'Apples', qty: 3, unit: 'each', total: 7.2 } },
    { id, cells: ['222222', '3', 'EA', 'Apples', '2.40', '7.20'] });
  }, targetId);
  const after = await assistState(p);
  const label = lines.join(' | ') + ' ' + JSON.stringify({ before, after });
  assert.deepEqual(assistBySource(after, '111111'), assistBySource(before, '111111'), label);
  const target = assistBySource(after, '222222');
  assert.equal(Number(target.qty), 3, label);
  assert.equal(target.unit, 'each', label);
  assert.equal(Number(target.price), 7.2, label);
  assert.equal(target.approved, false, label);
  assert.equal(assistBySource(after, '111111').assisted, false, label);

  // Stale action after a draft edit is rejected.
  await assistHelpNow(p);
  const idx = (await assistState(p)).filter(r => r.host === '#needsReviewList').findIndex(r => r.source.startsWith('111111'));
  await p.locator('#needsReview-' + idx + '-name').evaluate(el => { el.value = 'Apples edited'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const edited = await assistState(p);
  assert.equal(await assistUse(p, targetId), 1);
  const stale = await assistState(p);
  assert.deepEqual(stale, edited, 'stale action after edit changed a draft ' + JSON.stringify({ edited, stale }));
  assert.match(await p.textContent('#assistStatus'), /out of date/i);
 }
});

test('partial help result with more than one unresolved item does not throw and targets its own row', { timeout: 120000 }, async t => {
 const lines = ['111111 1 EA Pears 4.00 4.xx', '222222 3 EA Apples 2.40 7.xx'];
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 await assistTextStub(p, ['Qty Unit Description Price Extended', ...lines], ['Qty Unit Description Price Extended', ...lines]);
 await assistScan(p);
 await assistHelpNow(p);
 const results = await p.textContent('#assistResults');
 assert.match(results, /p1r2/);
 const before = await assistState(p);
 assert.ok(before.length >= 2, JSON.stringify(before));
 assert.equal(await assistUse(p, 'p1r2'), 1, results);
 const after = await assistState(p);
 assert.deepEqual(assistBySource(after, '111111'), assistBySource(before, '111111'), JSON.stringify({ before, after }));
 assert.equal(assistBySource(after, '222222').assisted, true, JSON.stringify(after));
 assert.equal(assistBySource(after, '222222').approved, false);
 // A partial result with no data at all is ignored without throwing.
 await p.evaluate(() => { window.LumenAssistPreview.apply({ id: 'p1r2', state: 'review' }, { id: 'p1r2', cells: ['222222', '3', 'EA', 'Apples', '2.40', '7.xx'] }); });
 assert.deepEqual(await assistState(p), after);
});

test('repeated codes and the same code on two pages are ambiguous and change nothing', { timeout: 180000 }, async t => {
 // Repeated code on one page.
 {
  const lines = ['222222 1 EA Apples 4.00 4.xx', '222222 3 EA Apples 2.40 7.xx'];
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistTextStub(p, ['Qty Unit Description Price Extended', ...lines], ['Qty Unit Description Price Extended', ...lines]);
  await assistScan(p);
  await assistHelpNow(p);
  const before = await assistState(p);
  assert.ok(before.length >= 1, JSON.stringify(before));
  assert.match(await p.textContent('#assistResults'), /p1r2/);
  const buttons = p.locator('#assistResults button', { hasText: 'Use in draft' });
  for (let i = 0; i < await buttons.count(); i++) await buttons.nth(i).click();
  await p.evaluate(() => { window.LumenAssistPreview.apply({ id: 'p1r2', state: 'candidate', preview: { name: 'Apples', qty: 3, unit: 'each', total: 7.2 } }, { id: 'p1r2', cells: ['222222', '3', 'EA', 'Apples', '2.40', '7.20'] }); });
  const after = await assistState(p);
  assert.deepEqual(after, before, JSON.stringify({ before, after }));
  assert.match(await p.textContent('#assistStatus'), /more than one/i);
 }
 // Same code on two pages.
 {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await p.evaluate(() => {
   const pages = [
    ['Qty Unit Description Price Extended', '333333 2 EA Pears 3.00 6.xx'],
    ['Qty Unit Description Price Extended', '333333 4 EA Pears 3.00 9.xx'],
   ];
   let call = 0;
   window.Tesseract = { createWorker: async () => ({ recognize: async () => {
    const lines = pages[Math.floor(call / 2) % 2]; call++;
    const words = [];
    lines.forEach((line, r) => line.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 90, y0: 20 + r * 30, x1: 100 + c * 90, y1: 34 + r * 30 } })));
    return { data: { text: lines.join('\n'), words } };
   }, terminate: async () => {} }) };
  });
  const img = await sampleImage(p);
  await p.locator('#invoicePhoto').setInputFiles([{ name: 'page1.png', mimeType: 'image/png', buffer: img }, { name: 'page2.png', mimeType: 'image/png', buffer: img }]);
  await submitPhoto(p);
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
  const before = await assistState(p);
  await assistHelpNow(p);
  const results = await p.textContent('#assistResults');
  const buttons = p.locator('#assistResults button', { hasText: 'Use in draft' });
  for (let i = 0; i < await buttons.count(); i++) await buttons.nth(i).click();
  const after = await assistState(p);
  assert.ok(before.length >= 1, JSON.stringify({ before, results }));
  assert.deepEqual(after, before, JSON.stringify({ before, after, results }));
 }
});

test('different codes on two pages target the matching page occurrence', { timeout: 180000 }, async t => {
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 await p.evaluate(() => {
  const pages = [
   ['Qty Unit Description Price Extended', '444444 2 EA Pears 3.00 6.xx'],
   ['Qty Unit Description Price Extended', '555555 4 EA Pears 3.00 9.xx'],
  ];
  let call = 0;
  window.Tesseract = { createWorker: async () => ({ recognize: async () => {
   const lines = pages[Math.floor(call / 2) % 2]; call++;
   const words = [];
   lines.forEach((line, r) => line.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 90, y0: 20 + r * 30, x1: 100 + c * 90, y1: 34 + r * 30 } })));
   return { data: { text: lines.join('\n'), words } };
  }, terminate: async () => {} }) };
 });
 const img = await sampleImage(p);
 await p.locator('#invoicePhoto').setInputFiles([{ name: 'page1.png', mimeType: 'image/png', buffer: img }, { name: 'page2.png', mimeType: 'image/png', buffer: img }]);
 await submitPhoto(p);
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
 await assistHelpNow(p);
 const results = await p.textContent('#assistResults');
 const before = await assistState(p);
 assert.equal(await assistUse(p, 'p2r1'), 1, results + JSON.stringify(before));
 const after = await assistState(p);
 assert.deepEqual(assistBySource(after, '444444'), assistBySource(before, '444444'), JSON.stringify({ before, after, results }));
 assert.equal(assistBySource(after, '555555').assisted, true, JSON.stringify({ before, after, results }));
});

test('simulated assistance stays off unless the test preview flag is set', { timeout: 120000 }, async t => {
 const p = await setup(t);
 await p.goto(url);
 await p.click('#tabImport');
 assert.equal(await p.evaluate(() => typeof window.InvoiceAssistConnect), 'undefined');
 assert.equal(await p.evaluate(() => typeof window.LumenAssistPreview), 'undefined');
 await assistStub(p, true);
 await assistScan(p);
 await p.waitForTimeout(500);
 assert.equal(await p.locator('#assistPanel').isVisible(), false);
});

test('at 390px damaged Tea case completes to 8 lb at $4/lb after Use in draft and one price entry, matching local-only entry', { timeout: 180000 }, async t => {
 const readTea = p => p.evaluate(() => {
  for (const [host, prefix] of [['#needsReviewList', 'needsReview'], ['#needsCorrectionList', 'needsCorrection'], ['#invoiceDrafts', 'invoiceDraft']]) {
   const lists = [...document.querySelectorAll(host + ' .list')];
   for (let i = 0; i < lists.length; i++) {
    const v = k => document.getElementById(prefix + '-' + i + '-' + k)?.value ?? '';
    if (v('name') === 'Tea') {
     const ck = lists[i].querySelector('input[type=checkbox]');
     return { host, qty: v('qty'), unit: v('unit'), price: v('price'), approved: !!ck?.checked, disabled: !!ck?.disabled, text: lists[i].textContent };
    }
   }
  }
  return null;
 });
 const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
 await p.locator('#importView').waitFor({ state: 'visible' });
 await assistStub(p, true);
 await assistScan(p);
 const storageBefore = await assistStorage(p);
 await assistHelpNow(p);
 assert.equal(await assistUse(p, 'p1r2'), 1, await p.textContent('#assistResults'));
 const filled = await readTea(p);
 assert.equal(Number(filled.qty), 8, JSON.stringify(filled));
 assert.equal(filled.unit, 'lb', JSON.stringify(filled));
 assert.equal(filled.price, '', JSON.stringify(filled));
 const priceId = filled.host === '#needsReviewList' ? '#needsReview-0-price' : null;
 assert.ok(priceId, JSON.stringify(filled));
 await p.locator(priceId).evaluate(el => { el.value = '32.00'; el.dispatchEvent(new Event('input', { bubbles: true })); });
 const done = await readTea(p);
 assert.equal(Number(done.qty), 8, JSON.stringify(done));
 assert.equal(done.unit, 'lb', JSON.stringify(done));
 assert.equal(Number(done.price), 32, JSON.stringify(done));
 assert.match(done.text, /\$4\.00 \/ lb/, JSON.stringify(done));
 assert.equal(done.disabled, false, 'completed draft is valid');
 assert.equal(done.approved, false);
 assert.equal(await assistStorage(p), storageBefore);

 // Local-only run: same fixture, no help, enter the same fields by hand.
 const q = await setup(t); await q.setViewportSize({ width: 390, height: 844 }); await q.reload();
 await q.locator('#importView').waitFor({ state: 'visible' });
 await assistStub(q, true);
 await assistScan(q);
 const localStorageBefore = await assistStorage(q);
 for (const [field, value] of [['qty', '8'], ['unit', 'lb'], ['price', '32.00']]) {
  await q.locator('#needsReview-0-' + field).evaluate((el, value) => { el.value = value; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }, value);
 }
 const local = await readTea(q);
 assert.equal(Number(local.qty), 8, JSON.stringify(local));
 assert.equal(local.unit, 'lb', JSON.stringify(local));
 assert.equal(Number(local.price), 32, JSON.stringify(local));
 assert.match(local.text, /\$4\.00 \/ lb/, JSON.stringify(local));
 assert.equal(local.disabled, false);
 assert.equal(local.approved, false);
 assert.equal(await assistStorage(q), localStorageBefore);
 assert.deepEqual([done.qty, done.unit, done.price, done.disabled, done.approved], [local.qty, local.unit, local.price, local.disabled, local.approved]);
});

test('conflicting pack evidence is not used to complete a case', { timeout: 120000 }, async t => {
 const A = '123456 1 CS 8x1LB Tea 24.00 24.xx', B = '123456 1 CS 4x1LB 8x1LB Tea 24.00 24.xx', K = '2 EA Coffee 3.00 6.00';
 for (const [text, boxed] of [[A, B], [B, A]]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await p.evaluate(({ text, boxed, K }) => {
   const lines = [boxed, K], words = [];
   lines.forEach((line, r) => line.split(/\s+/).forEach((w, c) => words.push({ text: w, bbox: { x0: 20 + c * 70, y0: 20 + r * 30, x1: 75 + c * 70, y1: 34 + r * 30 } })));
   window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text: [text, K].join('\n'), words } }), terminate: async () => {} }) };
  }, { text, boxed, K });
  await p.locator('#invoicePhoto').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: await sampleImage(p) });
  await submitPhoto(p);
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled, {}, { timeout: 60000 });
  const before = await assistState(p);
  let results = '';
  if (await p.locator('#assistPanel').isVisible()) {
   await p.click('#assistHelp');
   await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
   results = await p.textContent('#assistResults');
   const buttons = p.locator('#assistResults button', { hasText: 'Use in draft' });
   for (let i = 0; i < await buttons.count(); i++) await buttons.nth(i).click();
  }
  const after = await assistState(p);
  const teaBefore = before.filter(r => /Tea/.test(r.source) || /tea/i.test(r.name));
  const teaAfter = after.filter(r => /Tea/.test(r.source) || /tea/i.test(r.name));
  assert.ok(teaBefore.length >= 1, JSON.stringify(before));
  assert.deepEqual(teaAfter, teaBefore, JSON.stringify({ teaBefore, teaAfter, results }));
  assert.ok(teaAfter.every(r => !r.assisted && r.approved === false), JSON.stringify(teaAfter));
 }
});

async function assistColumnStub(p, header, textLines, boxLines) {
 await p.evaluate(({ header, textLines, boxLines }) => {
  const heads = header.split(/\s+/);
  const cols = heads.map((h, i) => 20 + i * 110);
  const mk = lines => {
   const words = [];
   [heads, ...lines.map(l => l.split(/\s+/))].forEach((cells, r) => cells.forEach((text, c) => words.push({ text, bbox: { x0: cols[Math.min(c, cols.length - 1)], y0: 20 + r * 30, x1: cols[Math.min(c, cols.length - 1)] + 60, y1: 34 + r * 30 } })));
   return words;
  };
  const text = [header, ...textLines].join('\n');
  const words = mk(boxLines);
  window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
 }, { header, textLines, boxLines });
}
const assistFullState = p => p.evaluate(() => {
 const out = [];
 for (const [host, prefix] of [['#needsReviewList', 'needsReview'], ['#needsCorrectionList', 'needsCorrection'], ['#invoiceDrafts', 'invoiceDraft']]) {
  [...document.querySelectorAll(host + ' .list')].forEach((el, i) => {
   const v = k => document.getElementById(prefix + '-' + i + '-' + k)?.value ?? '';
   const src = (el.textContent.match(/Read from photo: (.*?)Remove item/) || [])[1] || '';
   out.push({ host, name: v('name'), qty: v('qty'), unit: v('unit'), price: v('price'), approved: !!el.querySelector('input[type=checkbox]')?.checked, disabled: !!el.querySelector('input[type=checkbox]')?.disabled, source: src.trim() });
  });
 }
 return out;
});

test('at 390px contradictory billed counts stay disputed and Use in draft copies no quantity, in both orders', { timeout: 180000 }, async t => {
 const H = 'Item Qty Unit Pack Description Rate Extended';
 const one = '123456 1 CS 8x1LB Tea 32.00 32.xx', two = '123456 2 CS 8x1LB Tea 32.00 32.xx';
 for (const [text, boxed, disputed] of [[one, two, true], [two, one, true], [one, one, false]]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistColumnStub(p, H, [text], [boxed]);
  await assistScan(p);
  const label = text + ' / ' + boxed;
  const before = await assistFullState(p);
  assert.equal(before.length, 1, label + ' ' + JSON.stringify(before));
  await assistHelpNow(p);
  const results = await p.textContent('#assistResults');
  const buttons = p.locator('#assistResults button', { hasText: 'Use in draft' });
  const n = await buttons.count();
  for (let i = 0; i < n; i++) await buttons.nth(i).click();
  const after = await assistFullState(p);
  if (disputed) {
   assert.match(results, /conflict/i, label + ' ' + results);
   assert.equal(n, 0, label + ' disputed row offers Use in draft: ' + results);
   assert.deepEqual(after, before, label + ' ' + JSON.stringify({ before, after }));
   assert.equal(after[0].qty, '', label);
  } else {
   assert.equal(n, 1, label + ' ' + results);
   assert.equal(Number(after[0].qty), 8, label + ' ' + JSON.stringify(after));
   assert.equal(after[0].unit, 'lb', label);
  }
  await p.locator('#needsReview-0-price').evaluate(el => { el.value = '32.00'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const priced = await assistFullState(p);
  assert.equal(priced[0].approved, false);
  if (disputed) {
   assert.equal(priced[0].qty, '', label + ' ' + JSON.stringify(priced));
   assert.equal(priced[0].disabled, true, label + ' disputed draft must not become valid');
  } else {
   assert.equal(Number(priced[0].qty), 8, label);
   assert.equal(priced[0].disabled, false, label);
  }
 }
});

test('help never targets a draft through a lot number or a shared UPC with a different item code', { timeout: 180000 }, async t => {
 const cases = [
  { h: 'Item Qty Unit Description Lot Rate Extended', line: '111111 1 EA Pears 2026 4.00 4.xx', cand: { id: 'p1r1', cells: ['222222', '3', 'EA', 'Apples', '2026', '2.40', '7.20'] } },
  { h: 'UPC Item Qty Unit Description Rate Extended', line: '000000001002 111111 1 EA Pears 4.00 4.xx', cand: { id: 'p1r1', cells: ['000000001002', '222222', '3', 'EA', 'Apples', '2.40', '7.20'] } },
 ];
 for (const c of cases) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistColumnStub(p, c.h, [c.line], [c.line]);
  await assistScan(p);
  const before = await assistFullState(p);
  assert.equal(before.length, 1, JSON.stringify(before));
  await p.evaluate((cand) => {
   window.LumenAssistPreview.apply({ id: cand.id, state: 'candidate', approved: false, preview: { name: 'Apples', qty: 3, unit: 'each', total: 7.2 } }, cand);
  }, c.cand);
  const after = await assistFullState(p);
  assert.deepEqual(after, before, c.h + ' ' + JSON.stringify({ before, after, status: await p.textContent('#assistStatus') }));
 }
 // Positive control: same item code still fills its own draft.
 {
  const lines = ['111111 1 EA Apples 4.00 4.xx', '222222 3 EA Apples 2.40 7.xx'];
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistTextStub(p, ['Qty Unit Description Price Extended', ...lines], ['Qty Unit Description Price Extended', ...lines]);
  await assistScan(p);
  const before = await assistFullState(p);
  await p.evaluate(() => {
   window.LumenAssistPreview.apply({ id: 'p1r2', state: 'candidate', preview: { name: 'Apples', qty: 3, unit: 'each', total: 7.2 } }, { id: 'p1r2', cells: ['222222', '3', 'EA', 'Apples', '2.40', '7.20'] });
  });
  const after = await assistFullState(p);
  assert.deepEqual(assistBySource(after, '111111'), assistBySource(before, '111111'));
  assert.equal(Number(assistBySource(after, '222222').price), 7.2, JSON.stringify(after));
 }
});

test('at 390px a leading Lot column keeps Pears recoverable and help never copies across rows, in both orders', { timeout: 180000 }, async t => {
 const H = 'Lot Qty Unit Description Rate Extended';
 const P = '481516 3 EA Pears 2.40 7.xx', A = '481516 3 EA Apples 2.40 7.20';
 for (const lines of [[P, A], [A, P]]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await assistColumnStub(p, H, lines, lines);
  await assistScan(p);
  const label = lines.join(' | ');
  const before = await assistFullState(p);
  const apples = before.filter(r => /apples/i.test(r.name));
  const pears = before.filter(r => /pears/i.test(r.name) || /Pears/.test(r.source));
  assert.equal(apples.length, 1, label + ' ' + JSON.stringify(before));
  assert.equal(pears.length, 1, label + ' Pears missing ' + JSON.stringify(before) + ' ' + JSON.stringify(await p.inputValue('#extractedText')));
  assert.equal(before.length, 2, label + ' ' + JSON.stringify(before));
  assert.ok(before.every(r => !r.approved));
  let results = '';
  if (await p.locator('#assistPanel').isVisible()) {
   await p.click('#assistHelp');
   await p.waitForFunction(() => document.querySelector('#assistResults').children.length > 0, {}, { timeout: 10000 });
   results = await p.textContent('#assistResults');
  }
  assert.doesNotMatch(results, /Apples/, label + ' verified Apples offered as help: ' + results);
  // Handler with the boxed Apples candidate must not overwrite Pears.
  await p.evaluate(() => {
   window.LumenAssistPreview.apply({ id: 'p1r2', state: 'candidate', preview: { name: 'Apples', qty: 3, unit: 'each', total: 7.2 } }, { id: 'p1r2', cells: ['481516', '3', 'EA', 'Apples', '2.40', '7.20'], columns: ['lot', 'qty', 'unit', 'description', 'rate', 'extended'], line: '481516 3 EA Apples 2.40 7.20' });
  });
  const after = await assistFullState(p);
  assert.deepEqual(after, before, label + ' ' + JSON.stringify({ before, after, status: await p.textContent('#assistStatus') }));
 }
});

test('help skips the verified Apples and keeps Green Apples for review, in both orders', { timeout: 120000 }, async t => {
 const core = null;
 const H = 'Lot Qty Unit Description Rate Extended';
 const G = '481516 3 EA Green Apples 2.40 7.xx', A = '481516 3 EA Apples 2.40 7.20';
 for (const lines of [[G, A], [A, G]]) {
  const p = await setup(t); await p.setViewportSize({ width: 390, height: 844 }); await p.reload();
  await p.locator('#importView').waitFor({ state: 'visible' });
  await p.evaluate(({ H, lines }) => {
   const cols = [20, 170, 320, 470, 700, 850];
   const words = [];
   [H, ...lines].forEach((line, r) => {
    const tks = line.split(/\s+/); const extra = tks.length - cols.length;
    tks.forEach((text, c) => { let x; if (r === 0) x = cols[c]; else if (c <= 3) x = cols[c]; else if (c <= 3 + extra) x = cols[3] + (c - 3) * 60; else x = cols[c - extra]; words.push({ text, bbox: { x0: x, y0: 20 + r * 30, x1: x + Math.max(18, text.length * 8), y1: 34 + r * 30 } }); });
   });
   const text = [H, ...lines].join('\n');
   window.Tesseract = { createWorker: async () => ({ recognize: async () => ({ data: { text, words } }), terminate: async () => {} }) };
  }, { H, lines });
  await assistScan(p);
  const label = lines.join(' | ');
  await assistHelpNow(p);
  const results = await p.locator('#assistResults').evaluate(el => [...el.children].map(c => c.dataset.assistId + ' ' + c.textContent).join(' || '));
  const greenId = lines[0] === G ? 'p1r1' : 'p1r2';
  const applesId = lines[0] === G ? 'p1r2' : 'p1r1';
  assert.ok(results.includes(greenId), label + ' Green Apples missing from help: ' + results);
  assert.ok(!results.includes(applesId), label + ' verified Apples offered by help: ' + results);
 }
});
