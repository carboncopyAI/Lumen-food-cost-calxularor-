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
  await page.goto(url);
  return page;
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
  await page.locator('#invoiceCSV').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(contents)});
  await page.waitForFunction(() => document.querySelectorAll('#pendingRows .list').length > 0);
}
test('ingredient yield, recipe pricing, margin and persistence', async t => {
  const p = await setup(t);
  await ingredient(p);
  await p.click('#tabMenu');
  await p.click('#newMenu');
  await p.fill('#mName','Demo sandwich');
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
 await p.fill('#barcodeInput','0002');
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
  await p.fill('#barcodeInput','123456789012');
  await p.locator('#barcodeIngredient').selectOption({label:'Turkey'});
  await p.click('#linkBarcode');
  await p.click('#lookupBarcode');
  assert.match(await p.textContent('#scanMessage'),/Found Turkey/);
  await p.locator('#invoicePhoto').setInputFiles({name:'sample.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')});
  await p.waitForFunction(()=>/Ready for local extraction/.test(document.querySelector('#photoStatus').textContent));
  assert.match(await p.textContent('#photoStatus'),/Ready for local extraction/);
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

const {makePdf,pdfStream}=require('../scripts/invoice-fixtures.cjs');
async function sampleImage(p, format='png', increased=false){
 return Buffer.from(await p.evaluate(({format,increased})=>{
  const canvas=document.createElement('canvas');canvas.width=1300;canvas.height=440;
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black';ctx.font='bold 44px Arial, sans-serif';
  ctx.fillText('SYNTHETIC INVOICE',45,82);ctx.fillText('Turkey breast 10 pounds '+(increased?'60.00':'48.00'),45,170);ctx.fillText('Cheddar cheese 10 pounds '+(increased?'52.00':'42.00'),45,250);ctx.fillText('SUBTOTAL '+(increased?'112.00':'90.00'),45,330);
  return canvas.toDataURL('image/'+format,0.96).split(',')[1];
 },{format,increased}),'base64');
}
function scannedPdf(jpeg){
 return makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
  pdfStream(jpeg,'/Type /XObject /Subtype /Image /Width 1300 /Height 440 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'),
  pdfStream('q 550 0 0 186.15 30 550 cm /Im1 Do Q')
 ]);
}
async function extractInvoice(p,name,mime,buffer){
 await p.click('#tabImport');
 await p.locator('#invoicePhoto').setInputFiles({name,mimeType:mime,buffer});
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 const status=await p.textContent('#photoStatus');
 assert.doesNotMatch(status,/could not finish|cancelled/i,status);
}
test('text PDF is read locally and unchecked until reviewed and approved', {timeout:150000}, async t=>{
 const p=await setup(t);
 await extractInvoice(p,'invoice.pdf','application/pdf',fs.readFileSync(path.join(__dirname,'..','dist','examples','sample-invoice.pdf')));
 assert.match(await p.textContent('#photoStatus'),/Selectable PDF text/);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 assert.match(await p.locator('#extractedText').inputValue(),/Turkey breast 10 lb 48.00/);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.equal(await p.locator('#pendingRows .list').count(),0);
 await p.locator('#invoiceDrafts input[type=checkbox]').first().check();
 await p.click('#stageInvoice');
 assert.equal(await p.locator('#pendingRows .list').count(),1);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/No ingredients yet/);
 await p.click('#tabImport');
 const accept=d=>d.accept();p.on('dialog',accept);
 await p.click('#applyUpdates');p.off('dialog',accept);
 await p.click('#tabInv');
 assert.match(await p.textContent('#invList'),/Turkey breast.*\$48\.00/s);
});
test('English OCR reads a synthetic photo without external network requests', {timeout:150000}, async t=>{
 const p=await setup(t);const image=await sampleImage(p);
 await extractInvoice(p,'invoice.png','image/png',image);
 assert.match(await p.textContent('#photoStatus'),/English image OCR/);
 const raw=await p.locator('#extractedText').inputValue();
 assert.match(raw,/Turkey breast\s+10\s+pounds\s+48\.00/i);
 assert.match(raw,/Cheddar cheese\s+10\s+pounds\s+42\.00/i);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2,raw);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});
test('scanned PDF pages fall back to local OCR', {timeout:150000}, async t=>{
 const p=await setup(t);const image=await sampleImage(p,'jpeg');
 await extractInvoice(p,'scan.pdf','application/pdf',scannedPdf(image));
 assert.match(await p.textContent('#photoStatus'),/scanned-PDF OCR/);
 const raw=await p.locator('#extractedText').inputValue();
 assert.match(raw,/Turkey breast\s+10\s+pounds\s+48\.00/i);
 assert.match(raw,/Cheddar cheese\s+10\s+pounds\s+42\.00/i);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),2,raw);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});
test('pasted/manual invoice draft cannot cross workspaces or change inventory', async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await p.fill('#extractedText','Turkey breast 10 lb 48.00');
 await p.click('#suggestInvoice');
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
 await p.click('#tabImport');await p.locator('#demoScanTools summary').click();await p.click('#tryPackSample');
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
 await p.fill('#invoiceSupplier','Demo Foods');
 await p.fill('#extractedText','SKU TRK-10 | Deli sliced turkey 2 cases 2 x 5 lb 120.00');
 await p.click('#suggestInvoice');await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/Saved supplier SKU match/);
 assert.match(await p.textContent('#pendingRows'),/updates Turkey breast/);
 await p.click('#tabInv');
 assert.doesNotMatch(await p.textContent('#invList'),/Deli sliced turkey/);
});
test('ambiguous or incompatible matches require explicit resolution; drafts remain isolated',async t=>{
 const p=await setup(t);await ingredient(p,'Turkey breast');
 await p.click('#tabImport');await p.fill('#extractedText','Turkey breast 2 cases 24 each 36.00');
 await p.click('#suggestInvoice');await p.locator('#invoiceDrafts input[type=checkbox]').check();await p.click('#stageInvoice');
 assert.match(await p.textContent('#pendingRows'),/incompatible units/);
 assert.equal(await p.locator('#pendingMatch-0').inputValue(),'__choose__');
 assert.equal(await p.locator('#pendingMatch-0 option').count(),2);
 const dialog=p.waitForEvent('dialog');
 await Promise.all([p.click('#applyUpdates'),dialog.then(async d=>{assert.match(d.message(),/Choose an inventory match/);await d.accept()})]);
 await p.click('#tabInv');assert.match(await p.textContent('#invList'),/\$48\.00 for 10 lb/);
 await p.click('#tabImport');await p.fill('#invoiceSupplier','Demo Foods');
 p.once('dialog',d=>d.accept('Different kitchen'));await p.click('#newProfile');await p.click('#tabImport');
 assert.equal(await p.locator('#invoiceSupplier').inputValue(),'');
 assert.equal(await p.locator('#pendingRows .list').count(),0);
});

test('price watch tracks approved cost changes, recipe impact, thresholds and persistence',async t=>{
 const p=await setup(t);await ingredient(p);
 await p.click('#tabMenu');await p.click('#newMenu');await p.fill('#mName','Demo sandwich');await p.locator('#recipeLines input').fill('4');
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
 await p.click('#tabImport');await p.fill('#invoiceSupplier','Demo Produce');await p.fill('#extractedText','Turkey breast 10 lb 60.00');await p.click('#suggestInvoice');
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
 await p.click('#tabImport');await p.fill('#extractedText','Turkey breast 10 lb 80.00');await p.click('#suggestInvoice');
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
 await p.click('#tabReports');
 assert.equal(await p.locator('#reportRows .report-record').count(),200);
 assert.equal(await p.isDisabled('#printReport'),true);assert.equal(await p.isDisabled('#downloadReport'),false);
 assert.match(await p.textContent('#reportStatus'),/first 200 of 201/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 const promise=p.waitForEvent('download');await p.click('#downloadReport');const downloaded=await promise;
 const data=fs.readFileSync(await downloaded.path(),'utf8');assert.equal(data.trimEnd().split('\r\n').length,202);
 await p.fill('#reportSearch','Ingredient 200');assert.equal(await p.locator('#reportRows .report-record').count(),1);assert.equal(await p.isDisabled('#printReport'),false);
});

for(const format of ['photo','scanned PDF']){
 test('locked approval chain: '+format+' OCR → subtotal → inventory → recipe margin → report', {timeout:150000}, async t=>{
  const p=await setup(t);await p.click('#demoProfile');
  const picture=await sampleImage(p,format==='photo'?'png':'jpeg',true);
  await extractInvoice(p,format==='photo'?'invoice.png':'invoice.pdf',format==='photo'?'image/png':'application/pdf',format==='photo'?picture:scannedPdf(picture));
  assert.match(await p.textContent('#photoStatus'),format==='photo'?/English image OCR/:/scanned-PDF OCR/);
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
 await p.fill('#extractedText','Turkey breast 10 lb 60.00\nSUBTOTAL 70.00');await p.click('#suggestInvoice');
 assert.match(await p.textContent('#invoiceBreakdown'),/differs.*\$10\.00 \(below\)/);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await p.fill('#extractedText','Turkey breast 10 lb 70.00\nSUBTOTAL 70.00');
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 assert.match(await p.textContent('#draftStatus'),/Extracted text changed/);
 p.once('dialog',d=>d.accept());await p.click('#suggestInvoice');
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
 await p.fill('#extractedText','Turkey 10 lb 60.00');
 await p.click('#suggestInvoice');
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
 await p.fill('#barcodeInput','555');await p.click('#lookupBarcode');
 assert.match(await p.textContent('#scanMessage'),/shared by 2 ingredients/);
 assert.doesNotMatch(await p.textContent('#scanMessage'),/Found/);
 assert.equal(await p.locator('#barcodeIngredient').inputValue(),'');
 await p.fill('#barcodeInput','002');await p.click('#lookupBarcode');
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
 await p.fill('#extractedText','Turkey 10 lb 60.00');
 await p.click('#suggestInvoice');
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
 await p.fill('#barcodeInput','00123');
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
 await p.waitForFunction(()=>/Ready for local extraction/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#photoStatus'),/page-1\.jpg, page-2\.png.*Ready for local extraction/);
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 const raw=await p.locator('#extractedText').inputValue();
 assert.match(await p.textContent('#photoStatus'),/English image OCR · 2 page\(s\) · 2 suggestions/);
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
 assert.match(await p.textContent('#photoStatus'),/one PDF by itself/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 await photo.setInputFiles({name:'iphone.heic',mimeType:'image/heic',buffer:Buffer.from('invalid heic')});
 await p.waitForFunction(()=>/cannot open this HEIC\/HEIF/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#photoStatus'),/cannot open this HEIC\/HEIF.*screenshot/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.locator('#invoicePreview').isVisible(),false);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(),0);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.click('#clearInvoice');
 assert.equal(await photo.inputValue(),'');
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});

test('dedicated camera chooser captures multiple invoice pages in order and keeps inventory unchanged',{timeout:150000},async t=>{
 const p=await setup(t);await p.click('#demoProfile');await p.click('#tabImport');
 const camera=p.locator('#invoiceCamera');
 assert.equal(await camera.getAttribute('accept'),'image/*');
 assert.equal(await camera.getAttribute('capture'),'environment');
 assert.equal(await camera.getAttribute('multiple'),null);
 async function capture(lines){
  const jpeg=Buffer.from(await p.evaluate(lines=>{
   const canvas=document.createElement('canvas');canvas.width=1300;canvas.height=400;
   const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,1300,400);c.fillStyle='black';c.font='bold 44px Arial, sans-serif';
   lines.forEach((line,i)=>c.fillText(line,45,85+i*90));
   return canvas.toDataURL('image/jpeg',0.96).split(',')[1];
  },lines),'base64');
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),camera.click()]);
  assert.equal(chooser.isMultiple(),false);
  // Simulate iOS using the same default filename on repeated captures.
  await chooser.setFiles({name:'image.jpg',mimeType:'image/jpeg',buffer:jpeg});
 }
 const before=await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active')));
 await capture(['SYNTHETIC INVOICE','Turkey breast 10 pounds 48.00']);
 await p.waitForFunction(()=>/1 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/1 file\(s\) ready/);
 await capture(['Cheddar cheese 10 pounds 42.00','SUBTOTAL 90.00']);
 await p.waitForFunction(()=>/2 file\(s\) ready/.test(document.querySelector('#invoiceSelection').textContent));
 assert.match(await p.textContent('#invoiceSelection'),/2 file\(s\) ready: 1\. image\.jpg · 2\. image\.jpg/);
 assert.equal(await camera.inputValue(),'');
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled,{},{timeout:120000});
 assert.match(await p.textContent('#photoStatus'),/2 page\(s\) · 2 suggestions/);
 assert.match(await p.textContent('#invoiceBreakdown'),/Detected subtotal \$90\.00 matches/);
 assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(),0);
 assert.equal(await p.evaluate(()=>localStorage.getItem('lumen-v3-'+localStorage.getItem('lumen-v3-active'))),before);
 await p.click('#clearInvoice');
 assert.match(await p.textContent('#invoiceSelection'),/No invoice selected/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});
test('camera selection validates batches, retains valid photos on rejected capture and clears across workspaces',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 const camera=p.locator('#invoiceCamera'),gallery=p.locator('#invoicePhoto');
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
 await gallery.setInputFiles({name:'invoice.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')});
 await p.waitForFunction(()=>/1 file\(s\) ready: 1\. invoice\.pdf/.test(document.querySelector('#invoiceSelection').textContent));
 await camera.setInputFiles(jpeg);
 await p.waitForFunction(()=>/one PDF by itself.*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.isDisabled('#extractInvoice'),false);
 p.once('dialog',d=>d.accept('Other kitchen'));
 await p.click('#newProfile');await p.click('#tabImport');
 assert.match(await p.textContent('#invoiceSelection'),/No invoice selected/);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
});

test('blank or cancelled invoice selection never generates example prices; clearing text removes stale suggestions',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 assert.equal(await p.locator('#extractedText').inputValue(),'');
 assert.equal(await p.locator('#extractedText').getAttribute('placeholder'),'No invoice text yet');
 assert.equal(await p.locator('#demoScanTools').isVisible(),false);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.locator('#invoicePhoto').getAttribute('accept'),'image/*,.heic,.heif');
 assert.equal(await p.locator('#invoicePDF').getAttribute('accept'),'.pdf,application/pdf');
 await p.locator('#invoicePhoto').dispatchEvent('cancel');
 assert.equal(await p.textContent('#photoStatus'),'');
 assert.equal(await p.locator('#photoStatus').evaluate(el=>el.classList.contains('error')),false);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 await p.click('#suggestInvoice');
 assert.match(await p.textContent('#photoStatus'),/No invoice text was received.*No prices calculated/);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.fill('#extractedText','Actual item 10 lb 63.25');await p.click('#suggestInvoice');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
 await p.locator('#invoiceDrafts input[type=checkbox]').check();
 await p.fill('#extractedText',' ');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
 await p.click('#tabInv');await p.click('#newInv');
 await p.fill('#iQty','10');
 assert.equal(await p.textContent('#unitPreview'),'');
});
test('live camera fallback captures a local JPEG without a file picker and releases camera on clear',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 // Emulate a browser media stream with a synthetic document, not a real camera or network.
 await p.evaluate(()=>{
  const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=400;
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1200,400);
  ctx.fillStyle='black';ctx.font='bold 48px Arial';ctx.fillText('Sample material 10 lb 63.25',30,100);
  const stream=canvas.captureStream(8);
  window.__testInvoiceStream=stream;
  Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>stream});
  window.__testInvoicePaint=setInterval(()=>{ctx.fillStyle='black';ctx.fillRect(0,0,2,2)},100);
 });
 await p.click('#startInvoiceCamera');
 await p.waitForFunction(()=>!document.querySelector('#captureInvoiceFrame').disabled&&document.querySelector('#invoiceVideo').videoWidth>0);
 await p.click('#captureInvoiceFrame');
 await p.waitForFunction(()=>document.querySelector('#invoiceSelection').textContent.includes('invoice-page-1.jpg'));
 assert.equal(await p.isDisabled('#extractInvoice'),false);
 await p.waitForFunction(()=>document.querySelector('#invoicePreview').naturalWidth>0);
 await p.click('#captureInvoiceFrame');
 await p.waitForFunction(()=>document.querySelector('#invoiceSelection').textContent.includes('invoice-page-2.jpg'));
 await p.click('#clearInvoice');
 assert.equal(await p.locator('#invoiceCameraPanel').isVisible(),false);
 assert.equal(await p.locator('#invoicePreview').isVisible(),false);
 assert.equal(await p.isDisabled('#extractInvoice'),true);
 assert.equal(await p.evaluate(()=>{clearInterval(window.__testInvoicePaint);return window.__testInvoiceStream.getTracks().every(track=>track.readyState==='ended')}),true);
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
});
test('a failed re-extraction never leaves old draft pricing or permits staging',async t=>{
 const p=await setup(t);await p.click('#tabImport');
 await p.locator('#invoicePDF').setInputFiles({name:'corrupt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\ncorrupt-body')});
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled);
 await p.fill('#extractedText','Real item 10 lb 63.25');await p.click('#suggestInvoice');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),1);
 await p.click('#extractInvoice');
 await p.waitForFunction(()=>!document.querySelector('#extractInvoice').disabled&&/Extraction could not finish/.test(document.querySelector('#photoStatus').textContent));
 assert.match(await p.textContent('#photoStatus'),/Extraction could not finish.*No prices calculated/);
 assert.equal(await p.locator('#extractedText').inputValue(),'');
 assert.equal(await p.locator('#invoiceDrafts .list').count(),0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(),false);
 assert.equal(await p.isDisabled('#stageInvoice'),true);
});

test('P0 iOS attachment: invalid/corrupt files are rejected before Submit, valid photos show preview and allow re-selecting same filename', async t => {
 const p = await setup(t);
 await p.click('#tabImport');
 const validPng = Buffer.from(await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 24; c.height = 16;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 24, 16);
  return c.toDataURL('image/png').split(',')[1];
 }), 'base64');

 // 1. Corrupt PNG rejected at attachment time; Submit stays disabled; preview stays hidden; clear error shown.
 await p.locator('#invoicePhoto').setInputFiles({ name: 'corrupt.png', mimeType: 'image/png', buffer: Buffer.from('not-a-png') });
 await p.waitForFunction(() => /unreadable image/i.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.isDisabled('#extractInvoice'), true);
 assert.equal(await p.locator('#invoicePreview').isVisible(), false);
 assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), true);
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

 // 2. Fake PDF (missing %PDF- header) rejected at attachment time; Submit stays disabled.
 await p.locator('#invoicePDF').setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
 await p.waitForFunction(() => /unreadable PDF/i.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.isDisabled('#extractInvoice'), true);

 // 3. Empty submission forced click guard: even if disabled is bypassed, refuses to run and re-disables Submit.
 await p.evaluate(() => { const b = document.querySelector('#extractInvoice'); b.disabled = false; b.click(); });
 assert.equal(await p.isDisabled('#extractInvoice'), true);
 assert.match(await p.textContent('#photoStatus'), /Attach a valid invoice|No file/i);
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

 // 4. Valid photo selection shows preview thumbnail + filename and enables Submit; input value resets so same filename can be re-selected.
 await p.locator('#invoicePhoto').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: validPng });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
 await p.waitForFunction(() => document.querySelector('#invoicePreview').naturalWidth === 24);
 assert.equal(await p.locator('#invoicePreview').isVisible(), true);
 assert.match(await p.textContent('#invoiceSelection'), /1\. image\.png/);
 assert.equal(await p.locator('#invoicePhoto').inputValue(), '');

 // 5. Cancelled selection leaves valid state unchanged with no error spam.
 const statusBeforeCancel = await p.textContent('#photoStatus');
 await p.locator('#invoicePhoto').dispatchEvent('cancel');
 assert.equal(await p.textContent('#photoStatus'), statusBeforeCancel);
 assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), false);
 assert.equal(await p.isDisabled('#extractInvoice'), false);
 assert.equal(await p.locator('#invoicePreview').isVisible(), true);

 // 6. Re-selecting an invalid file after a valid photo keeps the valid selection intact.
 await p.locator('#invoicePhoto').setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('broken') });
 await p.waitForFunction(() => /Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.isDisabled('#extractInvoice'), false);
 assert.match(await p.textContent('#invoiceSelection'), /1\. image\.png/);
 assert.equal(await p.locator('#invoicePreview').isVisible(), true);
});

test('P0 iOS ChatGPT WKWebView emulation: missing getUserMedia fails clearly, visible photo input attaches valid image, blank invoice yields zero rows', { timeout: 150000 }, async t => {
 const context = await browser.newContext({
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ChatGPT',
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true
 });
 t.after(() => context.close());
 const p = await context.newPage();
 const errors = [];
 p.on('pageerror', e => errors.push(e.message));
 t.after(() => assert.deepEqual(errors, []));
 await p.addInitScript(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
 });
 await p.goto(url);
 await p.click('#tabImport');

 // Live camera unavailable in WKWebView -> clear error, Submit remains disabled.
 await p.click('#startInvoiceCamera');
 assert.match(await p.textContent('#photoStatus'), /unavailable|Safari/i);
 assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), true);
 assert.equal(await p.isDisabled('#extractInvoice'), true);

 // Photo input must remain visible (not display:none) for WKWebView compatibility.
 assert.notEqual(await p.locator('#invoicePhoto').evaluate(el => getComputedStyle(el).display), 'none');

 // Blank/unreadable invoice image decodes cleanly, runs OCR, produces 0 rows and 0 calculations (never fabricated data).
 const blankPng = Buffer.from(await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 400; c.height = 200;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 400, 200);
  return c.toDataURL('image/png').split(',')[1];
 }), 'base64');
 await p.locator('#invoicePhoto').setInputFiles({ name: 'blank.png', mimeType: 'image/png', buffer: blankPng });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
 await p.waitForFunction(() => document.querySelector('#invoicePreview').naturalWidth === 400);
 await p.click('#extractInvoice');
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled && /no readable purchase lines/i.test(document.querySelector('#photoStatus').textContent), {}, { timeout: 120000 });
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
 assert.equal(await p.isDisabled('#stageInvoice'), true);
});

test('P0 adversarial attachments: renamed .jpg, zero-byte, truncated JPEG, oversized file, and PDF header with garbage all fail closed and keep earlier verified data intact', async t => {
 const p = await setup(t);
 // Seed verified inventory first so we can prove it is never touched.
 await ingredient(p, 'Verified Turkey', '50', '10', '100');
 const savedBefore = await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active')));
 await p.click('#tabImport');

 // Create a real valid JPEG and a truncated half of that exact JPEG (starts with FF D8, missing FF D9).
 const realJpeg = Buffer.from(await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 400; c.height = 200;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 400, 200);
  ctx.fillStyle = '#000'; ctx.font = 'bold 28px Arial'; ctx.fillText('Turkey breast 10 lb 48.00', 20, 100);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1];
 }), 'base64');
 const truncatedJpeg = realJpeg.subarray(0, Math.floor(realJpeg.length * 0.45));

 // Attach a verified valid photo first.
 await p.locator('#invoicePhoto').setInputFiles({ name: 'verified.jpg', mimeType: 'image/jpeg', buffer: realJpeg });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
 await p.waitForFunction(() => document.querySelector('#invoicePreview').naturalWidth === 400);

 async function assertEarlierIntactAndZeroCalc() {
  assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
  assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
  assert.equal(await p.isDisabled('#stageInvoice'), true);
  assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), true);
  assert.match(await p.textContent('#invoiceSelection'), /1\. verified\.jpg/);
  assert.equal(await p.locator('#invoicePreview').isVisible(), true);
  assert.equal(await p.isDisabled('#extractInvoice'), false);
  assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);
 }

 // 1. Non-image text file renamed .jpg
 await p.locator('#invoicePhoto').setInputFiles({ name: 'not-an-image.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('plain text masquerading as a jpg') });
 await p.waitForFunction(() => /Unsupported or unreadable image.*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 await assertEarlierIntactAndZeroCalc();

 // 2. Zero-byte image and zero-byte PDF
 await p.locator('#invoicePhoto').setInputFiles({ name: 'zero.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) });
 await p.waitForFunction(() => /empty file.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertEarlierIntactAndZeroCalc();
 await p.locator('#invoicePDF').setInputFiles({ name: 'zero.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
 await p.waitForFunction(() => /empty file.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertEarlierIntactAndZeroCalc();

 // 3. Truncated JPEG (valid FF D8 header cut off before FF D9 EOI)
 await p.locator('#invoicePhoto').setInputFiles({ name: 'truncated.jpg', mimeType: 'image/jpeg', buffer: truncatedJpeg });
 await p.waitForFunction(() => /Truncated or incomplete JPEG.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertEarlierIntactAndZeroCalc();

 // 4. Oversized file (> 24 MB photo) via DataTransfer-style synthetic File exceeding 24 MiB
 await p.evaluate(() => {
  const big = new File([new Uint8Array(16)], 'oversized.jpg', { type: 'image/jpeg' });
  Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 });
  const input = document.querySelector('#invoicePhoto');
  Object.defineProperty(input, 'files', { configurable: true, get: () => [big] });
  input.dispatchEvent(new Event('change'));
  delete input.files;
 });
 await p.waitForFunction(() => /under 24 MB.*Previous selection kept/i.test(document.querySelector('#photoStatus').textContent));
 await assertEarlierIntactAndZeroCalc();

 // 5. PDF header with garbage after it: fails cleanly during extraction, 0 rows, 0 calculations, inventory untouched.
 await p.locator('#invoicePDF').setInputFiles({ name: 'garbage.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n\x00\xffGARBAGE_NOT_A_REAL_PDF_STRUCTURE') });
 await p.waitForFunction(() => /1\. garbage\.pdf/.test(document.querySelector('#invoiceSelection').textContent));
 await p.click('#extractInvoice');
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled && /Extraction could not finish/.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
 assert.equal(await p.isDisabled('#stageInvoice'), true);
 assert.equal(await p.locator('#photoStatus').evaluate(el => el.classList.contains('error')), true);
 assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);

 // 6. Direct processing boundary calls from page context with null, [], and fake File object all reject cleanly.
 const directErrors = await p.evaluate(async () => {
  const out = [];
  for (const bad of [null, [], [{ name: 'fake.jpg', type: 'image/jpeg', size: 128 }]]) {
   try { await window.InvoiceExtract.extract(bad); out.push('UNEXPECTED_OK'); }
   catch (e) { out.push(e.message); }
  }
  return out;
 });
 assert.match(directErrors[0], /Choose invoice photos or a PDF first/);
 assert.match(directErrors[1], /Choose invoice photos or a PDF first/);
 assert.match(directErrors[2], /invalid or unreadable file/i);
});

test('P0 adversarial concurrency: double Submit click runs once, and cancelling or selecting mid-processing aborts cleanly with zero stale rows', async t => {
 const p = await setup(t);
 await ingredient(p, 'Verified Cheese', '40', '10', '100');
 const savedBefore = await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active')));
 await p.click('#tabImport');

 const validPng = Buffer.from(await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 24; c.height = 16;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 24, 16);
  return c.toDataURL('image/png').split(',')[1];
 }), 'base64');

 await p.locator('#invoicePhoto').setInputFiles({ name: 'page1.png', mimeType: 'image/png', buffer: validPng });
 await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);

 // Intercept InvoiceExtract.extract with a controllable deferred promise to deterministically test double-click, cancel mid-flight, and re-select mid-flight.
 await p.evaluate(() => {
  window.__extractCalls = 0;
  window.__aborts = 0;
  window.__resolvers = [];
  const orig = window.InvoiceExtract;
  window.InvoiceExtract = Object.freeze({
   validateSelection: orig.validateSelection,
   verifySelection: orig.verifySelection,
   extract: (files, opts = {}) => {
    window.__extractCalls++;
    return new Promise((resolve, reject) => {
     opts.signal?.addEventListener('abort', () => {
      window.__aborts++;
      reject(new DOMException('Extraction cancelled', 'AbortError'));
     }, { once: true });
     window.__resolvers.push(resolve);
    });
   }
  });
 });

 // 1. Double Submit click (even forcing onclick twice synchronously) only triggers ONE extract call.
 await p.evaluate(() => {
  const btn = document.querySelector('#extractInvoice');
  btn.click();
  btn.disabled = false;
  btn.click();
 });
 assert.equal(await p.evaluate(() => window.__extractCalls), 1);
 assert.equal(await p.isDisabled('#cancelExtraction'), false);

 // 2. Cancel mid-processing aborts the in-flight extraction, yields 0 rows, 0 calculations, keeps verified selection intact.
 await p.click('#cancelExtraction');
 assert.equal(await p.evaluate(() => window.__aborts), 1);
 assert.match(await p.textContent('#photoStatus'), /Extraction cancelled.*No prices calculated/);
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
 assert.equal(await p.isDisabled('#stageInvoice'), true);
 assert.match(await p.textContent('#invoiceSelection'), /1\. page1\.png/);

 // Resolve the aborted call's stale promise (no-op) and verify no stale rows appear.
 await p.evaluate(() => window.__resolvers[0]({ text: 'Stale item 10 lb 99.00', pages: 1, method: 'test' }));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

 // 3. Start extraction again, then select an INVALID file mid-processing: aborts in-flight extraction, shows clear error, keeps page1.png intact, 0 rows.
 await p.click('#extractInvoice');
 assert.equal(await p.evaluate(() => window.__extractCalls), 2);
 await p.locator('#invoicePhoto').setInputFiles({ name: 'bad-mid.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not-jpeg') });
 await p.waitForFunction(() => /Unsupported or unreadable image.*Previous selection kept/.test(document.querySelector('#photoStatus').textContent));
 assert.equal(await p.evaluate(() => window.__aborts), 2);
 await p.evaluate(() => window.__resolvers[1]({ text: 'Stale item 2 10 lb 88.00', pages: 1, method: 'test' }));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.locator('#invoiceBreakdown').isVisible(), false);
 assert.match(await p.textContent('#invoiceSelection'), /1\. page1\.png/);

 // 4. Start extraction again, then select a NEW valid file mid-processing: aborts in-flight extraction, switches to page2.png, 0 stale rows.
 await p.click('#extractInvoice');
 assert.equal(await p.evaluate(() => window.__extractCalls), 3);
 await p.locator('#invoicePhoto').setInputFiles({ name: 'page2.png', mimeType: 'image/png', buffer: validPng });
 await p.waitForFunction(() => /1\. page2\.png/.test(document.querySelector('#invoiceSelection').textContent));
 assert.equal(await p.evaluate(() => window.__aborts), 3);
 await p.evaluate(() => window.__resolvers[2]({ text: 'Stale item 3 10 lb 77.00', pages: 1, method: 'test' }));
 assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);
 assert.equal(await p.evaluate(() => localStorage.getItem('lumen-v3-' + localStorage.getItem('lumen-v3-active'))), savedBefore);
});
