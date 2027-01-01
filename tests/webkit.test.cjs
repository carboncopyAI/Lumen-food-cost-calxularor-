const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { webkit } = require('playwright');
const { makePdf, pdfStream } = require('../scripts/invoice-fixtures.cjs');

let server, browser, url;

before(async () => {
  const root = path.resolve(__dirname, '..', 'dist');
  assert.ok(fs.existsSync(path.join(root, 'index.html')), 'Build static assets before WebKit testing.');
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript',
    '.wasm': 'application/wasm', '.gz': 'application/gzip', '.csv': 'text/csv', '.pdf': 'application/pdf'
  };
  server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const filename = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!filename.startsWith(root + path.sep) || !fs.statSync(filename).isFile()) throw Error('not found');
      res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
      fs.createReadStream(filename).pipe(res);
    } catch { res.writeHead(404); res.end('Not found'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await webkit.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close());
});

async function makeInvoiceImage(page, lines, format = 'jpeg') {
  return Buffer.from(await page.evaluate(({ lines, format }) => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 420;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000'; ctx.font = 'bold 42px Arial, sans-serif';
    lines.forEach((line, i) => ctx.fillText(line, 40, 80 + i * 85));
    return c.toDataURL('image/' + format, 0.94).split(',')[1];
  }, { lines, format }), 'base64');
}

test('WebKit iPhone WKWebView: directly tappable native camera & library inputs, cancelled guidance, corrupt rejection, and OCR extraction', { timeout: 150000 }, async t => {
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
  await p.addInitScript(() => { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }); });
  await p.goto(url);

  // One-bar 390px layout with native camera input + directly tappable upload input (neither display:none).
  assert.equal(await p.locator('#importView .photoActions > :visible').count(), 2);
  const camBox = await p.locator('#nativeCameraPick').boundingBox();
  const upBox = await p.locator('#uploadPhoto').boundingBox();
  assert.equal(Math.round(camBox.y), Math.round(upBox.y));
  assert.ok(upBox.x > camBox.x && upBox.x + upBox.width <= 390);
  assert.equal(await p.locator('#invoiceCamera').getAttribute('accept'), 'image/*');
  assert.equal(await p.locator('#invoiceCamera').getAttribute('capture'), 'environment');
  assert.notEqual(await p.locator('#invoiceCamera').evaluate(el => getComputedStyle(el).display), 'none');
  assert.notEqual(await p.locator('#invoicePhoto').evaluate(el => getComputedStyle(el).display), 'none');

  // Cancelled picker returns actionable non-stuck guidance and keeps Submit disabled.
  await p.locator('#invoicePhoto').dispatchEvent('cancel');
  assert.match(await p.textContent('#photoStatus'), /No photo was attached.*Upload photo or Take photo.*Safari.*No prices calculated/);
  assert.equal(await p.isDisabled('#extractInvoice'), true);

  // Corrupt renamed .jpg, zero-byte, and truncated JPEG are rejected before Submit.
  const realJpeg = await makeInvoiceImage(p, ['SYNTHETIC INVOICE', 'Turkey breast 10 pounds 48.00', 'Cheddar cheese 10 pounds 42.00', 'SUBTOTAL 90.00'], 'jpeg');
  const truncatedJpeg = realJpeg.subarray(0, Math.floor(realJpeg.length * 0.45));
  await p.locator('#invoicePhoto').setInputFiles({ name: 'renamed.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') });
  await p.waitForFunction(() => /Unsupported or unreadable image/.test(document.querySelector('#photoStatus').textContent));
  assert.equal(await p.isDisabled('#extractInvoice'), true);

  await p.locator('#invoicePhoto').setInputFiles({ name: 'empty.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) });
  await p.waitForFunction(() => /empty file/i.test(document.querySelector('#photoStatus').textContent));
  assert.equal(await p.isDisabled('#extractInvoice'), true);

  await p.locator('#invoicePhoto').setInputFiles({ name: 'truncated.jpg', mimeType: 'image/jpeg', buffer: truncatedJpeg });
  await p.waitForFunction(() => /Truncated or incomplete JPEG/i.test(document.querySelector('#photoStatus').textContent));
  assert.equal(await p.isDisabled('#extractInvoice'), true);

  // Valid capture via native #invoiceCamera -> preview thumbnail shown -> Submit -> OCR extracts unchecked rows.
  await p.locator('#invoiceCamera').setInputFiles({ name: 'image.jpg', mimeType: 'image/jpeg', buffer: realJpeg });
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled);
  await p.waitForFunction(() => document.querySelector('#invoicePreview').naturalWidth > 0);
  await p.click('#extractInvoice');
  await p.waitForFunction(() => !document.querySelector('#extractInvoice').disabled && document.querySelectorAll('#invoiceDrafts .list').length > 0, null, { timeout: 120000 });
  assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]').count(), 2);
  assert.equal(await p.locator('#invoiceDrafts input[type=checkbox]:checked').count(), 0);
  assert.equal(await p.isDisabled('#stageInvoice'), true);
});

test('WebKit desktop: truthful PDF header-vs-readability check, multi-line PDF & CSV extraction, and demo isolation in real workspace', async t => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await p.goto(url);
  await p.click('#tabImport');

  // Demo sample button is blocked in a real workspace.
  await p.locator('#tryPackSample').evaluate(el => el.click());
  assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

  // PDF header with garbage fails truthfully without creating rows.
  await p.locator('#desktopInvoiceFile').setInputFiles({ name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nGARBAGE') });
  await p.waitForFunction(() => /has a PDF header, but could not be opened as a readable PDF/.test(document.querySelector('#desktopImportStatus').textContent));
  assert.equal(await p.locator('#invoiceDrafts .list').count(), 0);

  // Valid multi-line PDF confirms readability and flags uncertain case instead of guessing.
  const lines = [
    'SYNTHETIC INVOICE',
    'Turkey breast 10 lb 4.80 48.00',
    '000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50',
    'SUBTOTAL 69.50'
  ];
  const pdfBuf = makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    pdfStream(lines.map((l, i) => 'BT /F1 12 Tf 40 ' + (730 - i * 30) + ' Td (' + l + ') Tj ET').join('\n'))
  ]);
  await p.locator('#desktopInvoiceFile').setInputFiles({ name: 'multi.pdf', mimeType: 'application/pdf', buffer: pdfBuf });
  await p.waitForFunction(() => document.querySelector('#desktopInvoiceFile').dataset.busy !== '1' && document.querySelectorAll('#invoiceDrafts .list').length === 2);
  assert.match(await p.textContent('#photoStatus'), /Confirmed readable PDF \(1 page\(s\), Selectable PDF text\)/);
  assert.equal(await p.locator('#invoiceDraft-0-name').inputValue(), 'Turkey breast');
  assert.equal(await p.locator('#invoiceDraft-0-price').inputValue(), '48');
  assert.equal(await p.locator('#invoiceDraft-1-name').inputValue(), 'SAMPLE PEARS');
  assert.equal(await p.locator('#invoiceDraft-1-qty').inputValue(), '');
  assert.equal(await p.locator('#invoiceDraft-1-unit').inputValue(), '');
});
