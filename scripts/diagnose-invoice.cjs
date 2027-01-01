#!/usr/bin/env node
'use strict';
// Local-only diagnostic tool: reads OCR text from a file path or stdin and prints
// per-line classification (VALID, UNRESOLVED, HEADER/CHARGE/SUMMARY, or SKIPPED)
// so private invoices can be diagnosed locally without uploading any data.
const fs = require('node:fs');
const path = require('node:path');
const InvoiceCore = require(path.join(__dirname, '..', 'invoice-core.js'));

const file = process.argv[2];
const text = file ? fs.readFileSync(file, 'utf8') : fs.readFileSync(0, 'utf8');
const lines = text.split(/\r?\n/);
const full = InvoiceCore.suggestions(text);

console.log('=== SUMMARY ===');
console.log('Validated rows:', full.rows.length, '| Passing InvoiceCore.valid:', full.rows.filter(r => InvoiceCore.valid(r)).length);
console.log('Needs review (unresolved):', full.unresolved.length, '| Skipped count:', full.skippedCount);
console.log('\n=== PER-LINE DIAGNOSTICS ===');

lines.forEach((raw, idx) => {
  const line = raw.replace(/\u00a0/g, ' ').trim().replace(/[\t ]+/g, ' ');
  if (!line) return;
  const one = InvoiceCore.suggestions(line);
  let verdict = 'IGNORED (header/charge/summary)';
  let detail = '';
  if (one.rows.length) {
    const r = one.rows[0];
    const ok = InvoiceCore.valid(r);
    verdict = ok ? 'VALID' : 'PARTIAL_ROW (needs qty/unit confirmation)';
    detail = JSON.stringify({ name: r.name, qty: r.qty, unit: r.unit, rate: r.printedRate, price: r.price, warning: r.warning });
  } else if (one.unresolved.length) {
    const u = one.unresolved[0];
    verdict = 'UNRESOLVED (Needs review)';
    detail = JSON.stringify({ name: u.name, warning: u.warning });
  } else if (one.skippedCount) {
    verdict = 'SKIPPED (dropped)';
    detail = 'Did not pass column/price validation or plausibility filter';
  }
  console.log('L' + String(idx + 1).padStart(3, '0') + ' [' + verdict + '] ' + line);
  if (detail) console.log('      -> ' + detail);
});
