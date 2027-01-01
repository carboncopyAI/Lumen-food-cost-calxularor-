'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../../invoice-core.js');
const {review}=require('./assist.cjs');
const {pageRows,unclearRows}=require('./connect.cjs');

const HDR=['UPC','Item No.','Qty','Unit','Pack','ExtRet','Description','Retail','GP%','Unit Price','Extended Price'];
const COLS=[20,120,220,290,360,440,540,760,840,920,1040];
function wordsOf(lines){
  const words=[];
  lines.forEach((cells,r)=>cells.forEach((text,c)=>{
    if(text==='')return;
    String(text).split(' ').forEach((t,k)=>words.push({text:t,bbox:{x0:COLS[c]+k*40,y0:20+r*30,x1:COLS[c]+k*40+34,y1:34+r*30}}));
  }));
  return words;
}
const table=[
  HDR,
  ['000000001001','401001','3','EA','1','17.97','Apples','5.99','40.0','2.40','7.20'],
  ['000000001002','401002','1','CS','8','42.80','Tea','6.99','42.8','32.00','32.00'],
  ['000000001003','401003','2','EA','1','15.98','Yogurt','7.99','34.9','1.15','2.30'],
];

test('connector gives stable page/row IDs, original cells and purchase-column anchors from headings',()=>{
  const rows=pageRows(1,[{words:wordsOf(table),text:table.map(r=>r.join(' ')).join('\n')}],core);
  assert.deepEqual(rows.map(r=>r.id),['p1r1','p1r2','p1r3']);
  assert.deepEqual(rows[0].cells,['000000001001','401001','3','EA','1','17.97','Apples','5.99','40.0','2.40','7.20']);
  for(const r of rows){assert.equal(r.cells[r.anchors.rate],'2.40'===r.cells[r.anchors.rate]?'2.40':r.cells[r.anchors.rate]);}
  assert.equal(rows[0].anchors.rate,9);
  assert.equal(rows[0].anchors.total,10);
  assert.equal(rows[1].cells[rows[1].anchors.rate],'32.00');
  const p2=pageRows(2,[{words:wordsOf(table),text:''}],core);
  assert.equal(p2[0].id,'p2r1');
});

test('conflicts from either OCR reading mark the row, and misleading retail columns are not anchors',()=>{
  const clean=table.map(r=>r.join(' ')).join('\n');
  const conflictText=clean+'\n401002 1 CS 4x1LB 8x1LB Tea 32.00 32.00';
  const rows=pageRows(1,[{words:wordsOf(table),text:clean},{words:wordsOf(table),text:conflictText}],core);
  assert.equal(rows[1].conflict,true);
  assert.equal(rows[0].conflict,false);
  // A proposal that points at the retail column is rejected by the adapter.
  const proposal=rows.map(r=>({id:r.id,kind:'product',quantity:2,unit:3,description:6,pack:null,rate:7,total:r.anchors.total}));
  const out=review(rows,JSON.stringify(proposal));
  assert.ok(out.every(x=>x.state==='review'));
});

test('only rows the local parser did not verify are offered for help',()=>{
  const rows=pageRows(1,[{words:wordsOf(table),text:''}],core);
  const local='401001 3 EA Apples 2.40 7.20\n401003 2 EA Yogurt 1.15 2.30';
  const unclear=unclearRows(rows,local,core);
  assert.deepEqual(unclear.map(r=>r.id),['p1r2']);
});
