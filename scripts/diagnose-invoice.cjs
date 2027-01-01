#!/usr/bin/env node
'use strict';
// Local-only diagnostic tool:
//   Single pass: node scripts/diagnose-invoice.cjs <ocr.txt>   (or stdin)
//   Two passes:  node scripts/diagnose-invoice.cjs <pass1.txt> <pass2.txt>
// Prints counts for valid / partial / needs review / correction / ignored / dropped
// per pass and after InvoiceExtract.reconcilePasses(), keeping all private data local.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const InvoiceCore = require(path.join(root, 'invoice-core.js'));
const extBox = { window: { InvoiceCore }, console, URL, Blob, File, Uint8Array, Int32Array, Uint32Array };
vm.runInNewContext(fs.readFileSync(path.join(root, 'invoice-extract.js'), 'utf8'), extBox);
const { reconcilePasses } = extBox.window.InvoiceExtract;

function report(label, text) {
  const full = InvoiceCore.suggestions(text);
  const validRows = full.rows.filter(r => InvoiceCore.valid(r)).length;
  const partialRows = full.rows.length - validRows;
  const lines = text.split(/\r?\n/);
  let ignored = 0, dropped = 0;
  const details = [];
  lines.forEach((raw, idx) => {
    const line = raw.replace(/\u00a0/g, ' ').trim().replace(/[\t ]+/g, ' ');
    if (!line) return;
    const one = InvoiceCore.suggestions(line);
    let verdict, info = '';
    if (one.rows.length) {
      const r = one.rows[0];
      verdict = InvoiceCore.valid(r) ? 'VALID' : 'PARTIAL';
      info = JSON.stringify({ name: r.name, qty: r.qty, unit: r.unit, rate: r.printedRate, price: r.price, pid: r.productId || '', warning: r.warning });
    } else if (one.unresolved.length) {
      verdict = 'NEEDS_REVIEW';
      info = JSON.stringify({ name: one.unresolved[0].name, warning: one.unresolved[0].warning });
    } else if (one.corrections && one.corrections.length) {
      verdict = 'CORRECTION';
      info = JSON.stringify({ name: one.corrections[0].name, warning: one.corrections[0].warning });
    } else if (one.skippedCount) {
      dropped++;
      verdict = 'DROPPED_NOISE';
    } else {
      ignored++;
      verdict = 'IGNORED';
    }
    details.push({ n: idx + 1, verdict, line, info });
  });
  console.log('\n=== ' + label + ' ===');
  console.log(
    'valid: ' + validRows +
    ' | partial: ' + partialRows +
    ' | needs review: ' + full.unresolved.length +
    ' | correction: ' + (full.corrections ? full.corrections.length : 0) +
    ' | ignored (header/charge/summary): ' + ignored +
    ' | dropped noise: ' + dropped
  );
  for (const d of details) {
    console.log('L' + String(d.n).padStart(3, '0') + ' [' + d.verdict + '] ' + d.line);
    if (d.info) console.log('      -> ' + d.info);
  }
}

const args = process.argv.slice(2);
if (args.length >= 2) {
  const p1 = fs.readFileSync(args[0], 'utf8');
  const p2 = fs.readFileSync(args[1], 'utf8');
  report('PASS 1 (' + args[0] + ')', p1);
  report('PASS 2 (' + args[1] + ')', p2);
  report('MERGED (reconcilePasses)', reconcilePasses(p1, p2, InvoiceCore));
} else {
  const text = args[0] ? fs.readFileSync(args[0], 'utf8') : fs.readFileSync(0, 'utf8');
  report(args[0] ? 'SINGLE PASS (' + args[0] + ')' : 'STDIN', text);
}
