'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../../invoice-core.js');
const {review}=require('./assist.cjs');
const connect=require('./connect.cjs');
const {pageRows,unclearRows,simulateResponse}=connect;

function words(lines, cols){const out=[];lines.forEach((cells,r)=>cells.forEach((text,c)=>{if(text==='')return;String(text).split(' ').forEach((t,k)=>out.push({text:t,bbox:{x0:cols[c]+k*40,y0:20+r*30,x1:cols[c]+k*40+34,y1:34+r*30}}));}));return out;}
const H=['Item','Qty','Unit','Description','Rate','Extended'], C=[20,120,200,300,520,640];

test('disagreeing prices between readings block the preview, in both orders',()=>{
  for(const [boxed,raw] of [['123456 3 EA Apples 2.40 7.20','123456 3 EA Apples 3.40 10.20'],['123456 3 EA Apples 3.40 10.20','123456 3 EA Apples 2.40 7.20']]){
    const rows=pageRows(1,[{words:words([H,boxed.split(' ')],C),text:boxed},{words:[],text:raw}],core);
    assert.equal(rows.length,1);
    assert.equal(rows[0].conflict,true,boxed+' vs '+raw);
    const [out]=review(rows,simulateResponse(rows));
    assert.equal(out.state,'review');
    assert.equal(out.preview,undefined);
    assert.ok(rows[0].evidence.includes(boxed)&&rows[0].evidence.includes(raw),JSON.stringify(rows[0].evidence));
  }
});

test('disagreeing packs without an item code block the preview, in both orders',()=>{
  const H2=['Qty','Unit','Description','Rate','Extended'], C2=[20,120,220,520,640];
  for(const [boxed,raw] of [['1 CS 8x1LB Tea 32.00 32.00','1 CS 4x1LB Tea 32.00 32.00'],['1 CS 4x1LB Tea 32.00 32.00','1 CS 8x1LB Tea 32.00 32.00']]){
    const rows=pageRows(1,[{words:words([H2,boxed.split(' ')],C2),text:boxed},{words:[],text:raw}],core);
    assert.equal(rows.length,1);
    assert.equal(rows[0].conflict,true,boxed+' vs '+raw);
    const [out]=review(rows,simulateResponse(rows));
    assert.equal(out.state,'review');
    assert.equal(out.preview,undefined);
  }
});

test('a reading that is genuinely absent is not a conflict',()=>{
  const boxed='123456 3 EA Apples 2.40 7.20';
  const rows=pageRows(1,[{words:words([H,boxed.split(' ')],C),text:boxed},{words:[],text:''}],core);
  assert.equal(rows[0].conflict,false);
  assert.equal(review(rows,simulateResponse(rows))[0].state,'candidate');
});

test('a second unresolved occurrence is not suppressed because one row with that code was verified',()=>{
  const rows=[
    {id:'p1r1',cells:['401002','1','CS','Tea'],columns:[]},
    {id:'p1r2',cells:['401002','1','CS','Tea'],columns:[]},
  ];
  const local='401002 1 CS 8x1LB Tea 32.00 32.00\n401002 1 CS 8x1LB Tea 32.00 32.xx';
  const unclear=unclearRows(rows,local,core);
  assert.equal(unclear.length,1,JSON.stringify(unclear.map(r=>r.id)));
});

test('adapter limits return review results instead of throwing',()=>{
  const many=Array.from({length:101},(_,i)=>({id:'p1r'+(i+1),cells:['1','EA','Apples','2.40','2.40'],anchors:{rate:3,total:4}}));
  let out;
  assert.doesNotThrow(()=>{out=connect.safeReview(many,'[]',review);});
  assert.equal(out.length,101);
  assert.ok(out.every(x=>x.state==='review'&&x.approved===false));
  const big=[{id:'p1r1',cells:['x'.repeat(200)],anchors:{}}];
  assert.doesNotThrow(()=>{out=connect.safeReview(big,'[]',review);});
  assert.equal(out[0].state,'review');
});

test('disputed pack items are listed once in Needs review with both sources',()=>{
  const r=core.suggestions('123456 1 CS 8x1LB Tea 24.00 24.00 / 123456 1 CS 4x1LB 8x1LB Tea 24.00 24.00\n2 EA Coffee 3.00 6.00');
  assert.equal(r.rows.filter(x=>/tea/i.test(x.name)).length,0);
  const tea=r.unresolved.filter(x=>/tea/i.test(x.name+' '+x.source));
  assert.equal(tea.length,1);
  assert.match(tea[0].source,/4x1LB/);
  assert.match(tea[0].source,/8x1LB/);
  assert.match(tea[0].name,/^Tea/);
  assert.equal(r.rows.filter(x=>/coffee/i.test(x.name)).length,1);
});
