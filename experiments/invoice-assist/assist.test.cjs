'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {request,review}=require('./assist.cjs');
const core=require('../../invoice-core.js');

function fixture(){
  const rows=[
    ['3','EA','Apples','','3.50','31.4','2.40','7.20'],
    ['1','CS','Tea','8 x 1 lb','39.00','18.0','32.00','32.00'],
    ['2','EA','Total Yogurt','','1.50','23.3','1.15','2.30']
  ].map((cells,i)=>({id:'p1r'+i,cells,anchors:{rate:6,total:7},localNote:'private'}));
  const map=rows.map(({id},i)=>({id,kind:'product',quantity:0,unit:1,description:2,
    pack:i===1?3:null,rate:6,total:7}));
  return {rows,map};
}
const run=({rows,map})=>review(rows,JSON.stringify(map));

test('synthetic response, reordered IDs, normalized case and no approval',()=>{
  const f=fixture();f.map.reverse();
  assert.doesNotMatch(JSON.stringify(request(f.rows)),/private|anchors/);
  const items=run(f);
  assert.equal(items.reduce((s,x)=>s+Math.round(x.preview.total*100),0),4150);
  assert.equal(items[1].preview.qty,8);
  assert.equal(items[1].preview.unitCost,4);
  assert.ok(items.every(x=>!x.approved&&!core.batchReady(x)));
});
test('missing or inconsistent prices isolate only the affected row',()=>{
  const missing=fixture();missing.map[0].total=null;
  assert.equal(run(missing)[0].partial.billedQty,3);
  for(const value of ['','7.21','7.xx','-7.20']){
    const f=fixture();f.rows[0].cells[7]=value;
    const [bad,...ok]=run(f);
    assert.equal(bad.state,'review');assert.equal(bad.partial.billedQty,3);
    assert.equal(bad.partial.total,undefined);
    assert.ok(ok.every(x=>x.state==='candidate'));
  }
});
test('retail price cannot pass by matching arithmetic',()=>{
  const f=fixture(); f.rows[0].cells[4]='2.40';f.map[0].rate=4;
  assert.equal(run(f)[0].state,'review');
});
test('missing or ambiguous packs and disagreeing readings require confirmation',()=>{
  for(const pack of ['','4 x 2 lb 3 x 1 lb','2 x 1 L 2 x 1 ml','12/8','unknown']){
    const f=fixture();f.rows[1].cells[3]=pack;
    assert.equal(run(f)[1].state,'review');
  }
  const f=fixture();f.rows[1].conflict=true;assert.equal(run(f)[1].state,'review');
});
test('fees, summaries and ignored products never become approved purchases',()=>{
  for(const name of ['Sales Tax NY','State Bottle Deposit','Delivery Fee','Subtotal']){
    const f=fixture();f.rows[0].cells[2]=name;assert.equal(run(f)[0].state,'review');
  }
  const f=fixture();f.map[0].kind='other';f.map.splice(1,1);
  assert.deepEqual(run(f).map(x=>x.state),['review','review','candidate']);
});
test('no invented cells, supplied prices, approval flags or duplicate IDs',()=>{
  for(const patch of [{quantity:10},{rate:7},{approved:true},{price:0},{total:'7.20'}]){
    const f=fixture();Object.assign(f.map[0],patch);assert.equal(run(f)[0].state,'review');
  }
  const f=fixture();f.map.push(f.map[0]);assert.ok(run(f).every(x=>x.state==='review'));
  for(const text of [null,'oops','{}','[{"id":"p9r9"}]','x'.repeat(65537)])
    assert.ok(review(f.rows,text).every(x=>x.state==='review'));
});
test('different column order and same names remain separate physical lines',()=>{
  const f=fixture();f.rows[2].cells[2]='Apples';
  [f.rows[2].cells[0],f.rows[2].cells[2]]=['Apples','2'];
  Object.assign(f.map[2],{description:0,quantity:2});
  const items=run(f);assert.equal(items[2].preview.name,'Apples');
  assert.equal(items[2].preview.billedQty,2);assert.notEqual(items[0].id,items[2].id);
});
