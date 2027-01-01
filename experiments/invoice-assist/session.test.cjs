'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../../invoice-core.js');
const {review}=require('./assist.cjs');
const {pageRows,unclearRows,simulateResponse,createSession}=require('./connect.cjs');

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
// Tea has a damaged extended price, so local parsing leaves it unresolved.
const table=[
  HDR,
  ['000000001001','401001','3','EA','1','17.97','Apples','5.99','40.0','2.40','7.20'],
  ['000000001002','401002','1','CS','8x1LB','42.80','Tea','6.99','42.8','32.00','32.00'],
  ['000000001003','401003','2','EA','1','15.98','Yogurt','7.99','34.9','1.15','2.30'],
];
const localText='401001 3 EA Apples 2.40 7.20\n401002 1 CS 8x1LB Tea 32.00 32.xx\n401003 2 EA Yogurt 1.15 2.30';

test('simulated help reads only unclear rows and never approves or writes inventory',()=>{
  const rows=pageRows(1,[{words:wordsOf(table),text:localText}],core);
  const unclear=unclearRows(rows,localText,core);
  assert.deepEqual(unclear.map(r=>r.id),['p1r2']);
  const session=createSession();
  session.start(1,localText,unclear);
  const out=session.apply(1,localText,simulateResponse(unclear),review);
  assert.equal(out.applied,true);
  assert.equal(out.results.length,1);
  assert.ok(out.results.every(x=>x.approved===false));
  assert.equal(out.results[0].state,'candidate');
  assert.equal(out.results[0].preview.qty,8);
  assert.equal(out.results[0].preview.unit,'lb');
  assert.equal(out.results[0].preview.unitCost,4);
});

test('stale and cancelled responses are discarded',()=>{
  const rows=pageRows(1,[{words:wordsOf(table),text:localText}],core);
  const unclear=unclearRows(rows,localText,core);
  const session=createSession();
  session.start(1,localText,unclear);
  assert.equal(session.apply(2,localText,simulateResponse(unclear),review).applied,false);
  assert.equal(session.apply(1,localText+'\nchanged',simulateResponse(unclear),review).applied,false);
  session.cancel();
  const c=session.apply(1,localText,simulateResponse(unclear),review);
  assert.equal(c.applied,false);
  assert.equal(c.reason,'cancelled');
});

test('conflicting packs stay in review even when the simulated response maps them',()=>{
  const conflictText=localText.replace('32.xx','32.00')+'\n401002 1 CS 4x1LB 8x1LB Tea 32.00 32.00';
  const rows=pageRows(1,[{words:wordsOf(table),text:localText},{words:wordsOf(table),text:conflictText}],core);
  const tea=rows.find(r=>r.id==='p1r2');
  assert.equal(tea.conflict,true);
  const out=review(rows,simulateResponse(rows));
  assert.equal(out.find(x=>x.id==='p1r2').state,'review');
});

test('typed fields: assisted review asks only for unresolved fields compared with local-only',()=>{
  const local=core.suggestions(localText);
  const localBlank=[...local.rows,...local.unresolved,...local.corrections].filter(x=>/tea/i.test(x.name+' '+x.source))
    .reduce((n,x)=>n+['qty','unit','price'].filter(k=>x[k]===''||x[k]===undefined||x[k]===null).length,0);
  const rows=pageRows(1,[{words:wordsOf(table),text:localText}],core);
  const unclear=unclearRows(rows,localText,core);
  const out=review(unclear,simulateResponse(unclear));
  const assistedBlank=out.reduce((n,x)=>n+(x.state==='candidate'?0:['billedQty'].filter(k=>!x.partial||x.partial[k]===undefined).length+1),0);
  assert.ok(assistedBlank<=localBlank,'assisted '+assistedBlank+' local '+localBlank);
  assert.equal(out[0].state,'candidate');
});
