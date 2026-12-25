const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
let server, browser, url;
before(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'));
  server = http.createServer((req, res) => {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end(html);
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
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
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
  assert.match(await p.textContent('#photoStatus'),/no data was imported or uploaded/i);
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
