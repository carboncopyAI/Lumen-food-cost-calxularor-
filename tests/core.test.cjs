const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const InvoiceCore = require('../invoice-core.js');
const PriceHistory = require('../history-core.js');
const ReportCore = require('../report-core.js');
const InvoiceReview = require('../review-core.js');
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function setup({storageAvailable=true,initialStorage=null}={}) {
  class Element {
    constructor(text = '', value = '') {
      this.textContent = text;
      this.value = value;
      this.children = [];
      this.style = {};
      const classes=new Set();this.classList={add:(...c)=>c.forEach(x=>classes.add(x)),remove:(...c)=>c.forEach(x=>classes.delete(x)),toggle(){},contains:c=>classes.has(c)};
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    get options() { return this.children; }
    setAttribute() {} focus() {}
  }
  const ids = new Map();
  const storage = initialStorage || new Map();
  const messages = [];
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => {if(!storageAvailable)throw Error("Browser storage blocked");storage.set(key, String(value));},
    removeItem: key => storage.delete(key)
  };
  const document = {
    getElementById(id) { if (!ids.has(id)) ids.set(id, new Element()); return ids.get(id); },
    createElement() { return new Element(); },
    addEventListener() {}
  };
  const context = vm.createContext({
    document, window: {localStorage}, Option: Element, InvoiceCore, PriceHistory, ReportCore, InvoiceReview,
    alert: message => messages.push(message), confirm: () => true, prompt: () => 'Synthetic workspace'
  });
  // Exercise the actual functions inside the prototype, without copying their logic.
  const marker = 'renderI();renderM()})();';
  assert.ok(script.includes(marker));
  vm.runInContext(script.replace(marker, `renderI();renderM();
    globalThis.engine = {cost, compute, parsedCSV, csvRows, renderM,
      openDemo, setInventory(value){db.inventory=value}, setMenu(value){db.menu=value},
      getInventory(){return db.inventory}, setPending(value){pending=value},
      getPending(){return pending}, resetImport, validateBackup, getMenu(){return db.menu},
      editIngredient(id){editI(id?db.inventory.find(i=>i.id===id):null)}, deleteIngredient(id){deleteIngredient(id)},
      editRecipe(id){editM(db.menu.find(m=>m.id===id))}, duplicateRecipe(id){duplicateRecipe(id)}, deleteRecipe(id){deleteRecipe(id)}, forgetCodes(id){forgetSupplierCodes(id)}, setField(id,value){$(id).value=value}, getDB(){return db}, getActive(){return active}};
    })();`), context);
  return { engine: context.engine, ids, messages, storage, localStorage };
}
const ingredient = {id:'turkey', name:'Turkey', price:48, qty:10, unit:'lb', yield:80};
const recipe = {name:'Sandwich', servings:1, extra:0, target:30, sell:6,
  lines:[{ingredient:'turkey',quantity:4,unit:'oz'}]};

test('actual prototype initializes and computes usable ingredient cost', () => {
  const {engine} = setup();
  assert.equal(engine.cost(ingredient, 'oz'), 0.375);
  assert.equal(engine.cost(ingredient, 'lb'), 6);
  assert.equal(engine.cost({price:12,qty:1,unit:'dozen',yield:100}, 'each'),1);
  assert.equal(engine.cost({price:8,qty:1,unit:'gal',yield:100}, 'cup'),0.5);
});
test('recipe yields correct batch cost, target price, contribution and percentages', () => {
  const {engine, ids} = setup();
  engine.setInventory([ingredient]);
  const result = engine.compute(recipe);
  assert.equal(result.valid,true);
  assert.equal(result.batch,1.5);
  assert.equal(result.each,1.5);
  assert.equal(result.price,5);
  assert.equal(result.contribution,4.5);
  assert.equal(result.foodPct,25);
  assert.equal(result.marginPct,75);
  engine.setMenu([recipe]);
  engine.renderM(); // Regression for strict-mode undeclared heading variable.
  assert.equal(ids.get('menuList').children.length,1);
});
test('batch cost includes extras and divides by servings', () => {
  const {engine} = setup();
  engine.setInventory([ingredient]);
  const r=engine.compute({...recipe,servings:2,extra:0.5});
  assert.equal(r.batch,2);
  assert.equal(r.each,1);
  assert.equal(engine.compute({...recipe,sell:0}).marginPct,null);
});
test('recipe rejects missing ingredients, incompatible units, and invalid servings', () => {
  const {engine}=setup();
  assert.equal(engine.compute(recipe).valid,false);
  engine.setInventory([ingredient]);
  assert.equal(engine.compute({...recipe,lines:[{ingredient:'turkey',quantity:4,unit:'cup'}]}).valid,false);
  assert.equal(engine.compute({...recipe,servings:0}).valid,false);
  assert.equal(engine.compute({...recipe,target:110}).valid,false);
});
test('CSV handles quotes, yields, barcodes and existing inventory matches', () => {
  const {engine}=setup();
  engine.setInventory([ingredient]);
  const r=engine.parsedCSV('name,price,quantity,unit,yield,barcode\r\n"Turkey",60,10,lb,80,001\r\n"Rolls, large",12,24,each,,002\r\n');
  assert.equal(r.length,2);
  assert.equal(r[0].existingId,'turkey');
  assert.equal(r[0].barcode,'001');
  assert.equal(r[1].name,'Rolls, large');
  assert.equal(r[1].yield,100);
  assert.equal(engine.getInventory()[0].price,48);
});
test('CSV rejects malformed rows and prototype-property unit keys', () => {
  const {engine}=setup();
  for (const data of [
    'name,price,quantity,unit\nTurkey,,10,lb',
    'name,price,quantity,unit\nTurkey,12,0,lb',
    'name,price,quantity,unit\nTurkey,12,1,constructor',
    'name,price,quantity,unit\n"Turkey,12,1,lb',
    'name,price,quantity\nTurkey,12,1'
  ]) assert.throws(()=>engine.parsedCSV(data));
});
test('strict CSV accepts BOM, escaped quotes, embedded newlines, and reorders columns',()=>{
 const {engine}=setup();
 const r=engine.parsedCSV('\uFEFFbarcode,unit,quantity,price,name,yield\r\n00012, pounds ,10,60.25,"Turkey, ""premium""\r\nbreast",\r\n');
 assert.equal(r.length,1);assert.equal(r[0].name,'Turkey, "premium"\r\nbreast');
 assert.equal(r[0].unit,'lb');assert.equal(r[0].barcode,'00012');assert.equal(r[0].price,60.25);
});
test('strict CSV rejects duplicate headers, shifted columns, malformed quoting, and nondecimal numbers',()=>{
 const {engine}=setup();
 for(const data of [
  'name,price, PRICE ,quantity,unit\nTurkey,12,13,1,lb',
  'name,price,quantity,unit,\nTurkey,12,1,lb,',
  'name,price,quantity,unit,yield\nTurkey,12,1,lb',
  'name,price,quantity,unit\nTurkey,12,1,lb,99',
  'name,price,quantity,unit\nTur"key",12,1,lb',
  'name,price,quantity,unit\n"Turkey"x,12,1,lb',
  'name,price,quantity,unit\nTurkey,0x10,1,lb',
  'name,price,quantity,unit\nTurkey,12,1e2,lb',
  'name,price,quantity,unit\nTurkey,12,1,lb\n,,,',
  'name,price,quantity,unit\n'
 ])assert.throws(()=>engine.parsedCSV(data),data);
});
test('CSV requires explicit resolution when names and barcodes disagree and forbids duplicate barcode writes',()=>{
 const {engine,ids,messages}=setup();
 const turkey={...ingredient,barcode:'001'},cheese={...ingredient,id:'cheese',name:'Cheese',barcode:'002'};
 engine.setInventory([turkey,cheese]);engine.setMenu([recipe]);
 const rows=engine.parsedCSV('name,price,quantity,unit,barcode\nTurkey,60,10,lb,002');
 assert.equal(rows[0].unresolved,true);assert.match(rows[0].matchReason,/Conflicting/);
 engine.setPending(rows);ids.get('applyUpdates').onclick();assert.match(messages.at(-1),/Choose an inventory match/);
 assert.equal(engine.getInventory()[0].price,48);
 Object.assign(rows[0],{existingId:'turkey',unresolved:false,manualMatch:true});
 ids.get('applyUpdates').onclick();assert.match(messages.at(-1),/Barcode already belongs/);
 assert.equal(engine.getInventory()[0].price,48);
 Object.assign(rows[0],{existingId:'cheese'});
 ids.get('applyUpdates').onclick();
 assert.equal(engine.getInventory()[1].name,'Cheese');assert.equal(engine.getInventory()[1].price,60);
 assert.equal(engine.getInventory()[0].price,48);assert.equal(engine.compute(recipe).each,1.5);
 const dups=engine.parsedCSV('name,price,quantity,unit,barcode\nNew A,12,1,lb,003\nNew B,12,1,lb,003');
 engine.setPending(dups);ids.get('applyUpdates').onclick();assert.match(messages.at(-1),/appears twice/);
 assert.equal(engine.getInventory().length,2);
});
test('CSV matches preserve saved name, omitted yield and barcode; explicit yield can update costs',()=>{
 const {engine,ids}=setup();engine.setInventory([{...ingredient,barcode:'001'}]);engine.setMenu([recipe]);
 const rows=engine.parsedCSV('name,price,quantity,unit,barcode\nSupplier turkey description,60,10,lb,001');
 assert.equal(rows[0].existingId,'turkey');
 const preview=InvoiceReview.prepare(rows,engine.getInventory(),[recipe]);
 assert.equal(preview.impacts[0].after.each,1.875);
 engine.setPending(rows);ids.get('applyUpdates').onclick();
 const updated=engine.getInventory()[0];
 assert.equal(updated.name,'Turkey');assert.equal(updated.yield,80);assert.equal(updated.barcode,'001');
 assert.equal(engine.compute(recipe).each,1.875);
 engine.setPending(engine.parsedCSV('name,price,quantity,unit,yield\nTurkey,60,10,lb,100'));
 ids.get('applyUpdates').onclick();assert.equal(engine.getInventory()[0].yield,100);
 assert.equal(engine.getInventory()[0].barcode,'001');assert.equal(engine.compute(recipe).each,1.5);
});
test('CSV refuses stale automatic matches and flags duplicate names, changed codes and incompatible units',()=>{
 const {engine,ids,messages}=setup();const turkey={...ingredient,barcode:'001'};
 engine.setInventory([turkey]);
 for(const line of ['Turkey,60,10,lb,002','Turkey,60,10,each,001']){
  const r=engine.parsedCSV('name,price,quantity,unit,barcode\n'+line);
  assert.equal(r[0].unresolved,true);
 }
 const rows=engine.parsedCSV('name,price,quantity,unit\nTurkey,60,10,lb');
 engine.setInventory([turkey,{...ingredient,id:'second',name:' turkey '}]);
 assert.equal(engine.parsedCSV('name,price,quantity,unit\nTurkey,60,10,lb')[0].unresolved,true);
 engine.setPending(rows);ids.get('applyUpdates').onclick();assert.match(messages.at(-1),/match changed/);
 assert.equal(engine.getInventory()[0].price,48);
});
test('duplicate matches cannot overwrite a saved ingredient; one valid match updates cost', () => {
  const {engine, ids, messages}=setup();
  engine.setInventory([ingredient]);
  engine.setPending(engine.parsedCSV('name,price,quantity,unit,yield\nTurkey,60,10,lb,80\nTurkey,72,10,lb,80'));
  ids.get('applyUpdates').onclick();
  assert.match(messages.at(-1),/matched once/);
  assert.equal(engine.getInventory()[0].price,48);
  engine.getPending()[1].approved=false;
  ids.get('applyUpdates').onclick();
  assert.equal(engine.getInventory()[0].price,60);
  assert.equal(engine.compute(recipe).each,1.875);
});
test('resetting imports clears pending data before changing workspaces', () => {
  const {engine,ids}=setup();
  engine.setPending(engine.parsedCSV('name,price,quantity,unit\nTurkey,60,10,lb'));
  engine.resetImport();
  assert.equal(engine.getPending().length,0);
  assert.equal(ids.get('applyUpdates').disabled,true);
});

test('demo opens in a new local workspace without overwriting original data', () => {
  const {engine,ids}=setup();
  engine.setInventory([ingredient]);
  engine.openDemo();
  assert.equal(engine.getInventory().length,3);
  assert.equal(engine.getInventory()[0].name,'Sub rolls');
  assert.match(ids.get('menuList').children[0].children[0].children[0].textContent,/Turkey cheddar sandwich/);
  assert.equal(ids.get('profile').children.length,2);
});

test('invoice lines produce unchecked review suggestions with explicit line totals', () => {
 const x=InvoiceCore.suggestions('INVOICE 100\nTurkey breast 10 lbs $48.00\nCheddar cheese 10 lb 4.20 42.00\nSub rolls 48 each 36.00\nTOTAL 126.00');
 assert.deepEqual(x.rows.map(r=>[r.name,r.qty,r.unit,r.price,r.approved]),[
  ['Turkey breast',10,'lb',48,false],['Cheddar cheese',10,'lb',42,false],['Sub rolls',48,'each',36,false]
 ]);
});
test('ambiguous pack sizes, unsupported units and inconsistent unit prices are not guessed', () => {
 const x=InvoiceCore.suggestions('Packed 2 x 5 lb 48.00\nChips 4 cases 20.00\nMismatch 2 ea 2.00 99.00\nUnknown 20.00');
 assert.equal(x.rows.length,0);
 assert.equal(x.skipped.length,4);
});
test('invoice draft validation requires explicit valid ingredient values', () => {
 const good={name:'Turkey',qty:10,unit:'lb',price:48,yield:100};
 assert.equal(InvoiceCore.valid(good),true);
 for(const change of [{qty:0},{price:''},{price:null},{price:-1},{unit:'constructor'},{yield:101},{name:' '}])
   assert.equal(InvoiceCore.valid({...good,...change}),false);
});
test('positioned PDF text runs are assembled into visual rows', () => {
 const item=(str,x,y,width)=>({str,transform:[1,0,0,1,x,y],width});
 assert.equal(InvoiceCore.pdfLines([
   item('48.00',340,650,50),item('Turkey breast',30,650,100),item('INVOICE',30,710,100),item('10 lb',230,649.5,45)
 ]),'INVOICE\nTurkey breast 10 lb 48.00');
});

test('OCR lookalike unit correction is explicitly warned and remains unchecked', () => {
 const result=InvoiceCore.suggestions('Turkey breast 10 1b 48.00');
 assert.equal(result.rows[0].unit,'lb');
 assert.equal(result.rows[0].approved,false);
 assert.match(result.rows[0].warning,/Possible OCR correction/);
 assert.match(result.rows[0].source,/10 1b/);
});

test('explicit case counts and nested pack sizes convert to purchased base quantity', () => {
 const result=InvoiceCore.suggestions('SKU TRK-10 | Turkey breast 2 cases 6 x 5 lb 60.00 120.00\nSub rolls 2 cases 24 each 36.00\nOil 3 boxes 2 × 1 gal 30.00\nCream 2 packs 1.5 L 9.00');
 assert.deepEqual(result.rows.map(r=>[r.name,r.sku,r.qty,r.unit,r.price,r.approved]),[
  ['Turkey breast','TRK-10',60,'lb',120,false],['Sub rolls','',48,'each',36,false],
  ['Oil','',6,'gal',30,false],['Cream','',3,'L',9,false]
 ]);
 assert.match(result.rows[0].warning,/Verify the pack size/);
 assert.match(result.rows[0].packInfo,/= 60 lb/);
});
test('case parsing rejects unclear pack sizes, conflicting total and invalid counts', () => {
 const result=InvoiceCore.suggestions('Chips 4 cases 20.00\nTurkey 2 x 5 lb 48.00\nTurkey 2 cases 6 x 5 lb 60.00 119.00\nRolls 1.5 cases 24 each 36.00\nRolls 2 cases 0 x 24 each 36.00\nRolls 2 cases 1.5 each 36.00\nTurkey 2 cases 6 x 5 1b 120.00');
 assert.equal(result.rows.length,0);
 assert.equal(result.skipped.length,7);
});
test('supplier SKU matching is scoped, exact, compatible and conflict-aware', ()=>{
 const inv=[{id:'a',name:'Turkey breast',unit:'lb',supplierRefs:[{supplier:'Demo Foods',sku:'TRK-10'}]},
  {id:'b',name:'Cheddar cheese',unit:'lb',supplierRefs:[{supplier:'Other Foods',sku:'TRK-10'}]}];
 const match=(row,supplier='Demo Foods',inventory=inv)=>InvoiceCore.matchIngredient(row,inventory,supplier);
 assert.equal(match({name:'Deli Turkey',sku:'TRK-10',unit:'oz'}).id,'a');
 assert.equal(match({name:'Deli Turkey',sku:'TRK-10',unit:'lb'},'Other Foods').id,'b');
 assert.equal(match({name:'Deli Turkey',sku:'TRK-10',unit:'lb'},'Unknown').id,'');
 assert.equal(match({name:'Deli Turkey',sku:'trk-10',unit:'lb'}).id,'');
 assert.equal(match({name:' TURKEY   BREAST ',unit:'kg'}).id,'a');
 assert.match(match({name:'Cheddar cheese',sku:'TRK-10',unit:'lb'}).reason,/Conflicting/);
 assert.match(match({name:'Turkey breast',unit:'each'}).reason,/incompatible/);
 assert.match(match({name:'Turkey breast',unit:'lb'},'Demo Foods',[...inv,{...inv[0],id:'c'}]).reason,/duplicate/);
});
test('invoice update preserves saved ingredient identity and unedited yield, then remembers a verified SKU',()=>{
 const {engine,ids}=setup();
 engine.setInventory([ingredient]);engine.setMenu([recipe]);
 engine.setPending([{invoice:true,existingId:'turkey',name:'Prepped turkey',unit:'lb',qty:20,price:100,yield:100,approved:true,
   supplier:'Demo Foods',sku:'TRK-10',remember:true}]);
 ids.get('applyUpdates').onclick();
 const saved=engine.getInventory()[0];
 assert.equal(saved.name,'Turkey');assert.equal(saved.yield,80);assert.equal(saved.qty,20);
 assert.equal(engine.compute(recipe).each,1.5625);
 assert.equal(InvoiceCore.hasRef(saved,'demo foods','TRK-10'),true);
});
test('conflicting SKU assignment or unresolved match cannot change inventory',()=>{
 const {engine,ids,messages}=setup();
 const existing={...ingredient,supplierRefs:[{supplier:'Demo Foods',sku:'TRK-10'}]};
 engine.setInventory([existing]);
 const draft={invoice:true,existingId:'',name:'New turkey',unit:'lb',qty:20,price:100,yield:100,approved:true,supplier:'Demo Foods',sku:'TRK-10'};
 engine.setPending([{...draft,remember:true}]);ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/SKU already exists/);assert.equal(engine.getInventory().length,1);
 engine.setPending([{...draft,unresolved:true}]);ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Choose an inventory match/);assert.equal(engine.getInventory().length,1);
});

test('legacy ingredient changes capture an observed baseline and record normalized unit cost',()=>{
 const at='2026-12-25T18:00:00.000Z';
 const updated=PriceHistory.record(ingredient,{...ingredient,price:60},'invoice',at,'Demo Foods');
 assert.equal(updated.priceHistory.length,2);
 assert.deepEqual(updated.priceHistory.map(h=>[h.source,h.recordedAt,h.price]),[['baseline',at,48],['invoice',at,60]]);
 assert.equal(updated.priceHistory[1].supplier,'Demo Foods');
 const movement=PriceHistory.latestChange(updated);
 assert.equal(movement.from.cost,0.375);assert.equal(movement.to.cost,0.46875);
 assert.equal(movement.pct,25);
 assert.equal(PriceHistory.isAlert(movement,25),true);
 assert.equal(PriceHistory.isAlert(movement,26),false);
});
test('normalized costs compare package sizes and units; unchanged terms do not create history',()=>{
 const first=PriceHistory.record(null,{...ingredient},'manual');
 const same=PriceHistory.record(first,{...first,name:'Renamed'},'manual');
 assert.equal(same.priceHistory.length,1);
 const resized=PriceHistory.record(first,{...first,qty:160,unit:'oz'},'manual');
 assert.equal(PriceHistory.latestChange(resized).delta,0);
 assert.equal(PriceHistory.isAlert(PriceHistory.latestChange(resized),10),false);
 const changedYield=PriceHistory.record(resized,{...resized,yield:64},'manual');
 assert.equal(PriceHistory.latestChange(changedYield).pct,25);
});
test('price watch handles zero cost, incompatible units, and rolling history limits',()=>{
 const zero=PriceHistory.record(null,{...ingredient,price:0},'manual');
 const raised=PriceHistory.record(zero,{...zero,price:1},'manual');
 const m=PriceHistory.latestChange(raised);
 assert.equal(m.pct,null);assert.equal(PriceHistory.isAlert(m,100),true);
 const incompatible=PriceHistory.record(raised,{...raised,unit:'each'},'manual');
 assert.equal(PriceHistory.latestChange(incompatible).comparable,false);
 assert.equal(PriceHistory.isAlert(PriceHistory.latestChange(incompatible),1),false);
 let i=raised;
 for(let n=0;n<110;n++)i=PriceHistory.record(i,{...i,price:n+2},'manual');
 assert.equal(i.priceHistory.length,100);
 assert.equal(PriceHistory.latestChange(i).delta>0,true);
});
test('per-recipe impact handles repeated ingredients, portions and missing selling price',()=>{
 const updated=PriceHistory.record(ingredient,{...ingredient,price:60},'csv');
 const movement=PriceHistory.latestChange(updated);
 const batch={...recipe,servings:2,lines:[{ingredient:'turkey',quantity:4,unit:'oz'},{ingredient:'turkey',quantity:0.25,unit:'lb'},{ingredient:'other',quantity:99,unit:'each'}]};
 const impact=PriceHistory.recipeImpact(batch,'turkey',movement);
 assert.equal(impact.perServing,0.375);assert.equal(impact.marginPointLoss,6.25);
 assert.equal(PriceHistory.recipeImpact({...batch,sell:0},'turkey',movement).marginPointLoss,null);
 assert.equal(PriceHistory.recipeImpact(batch,'other',movement),null);
});
test('history import sanitization drops invalid observations and threshold falls back safely',()=>{
 const good={...ingredient,source:'manual',recordedAt:'2026-12-25T18:00:00Z'};
 const clean=PriceHistory.sanitize([good,{...good,price:-1},{...good,recordedAt:'not-a-date'},{...good,unit:'__proto__'},{...good,source:'unknown'}]);
 assert.equal(clean.length,1);assert.equal(clean[0].recordedAt,'2026-12-25T18:00:00.000Z');
 assert.equal(PriceHistory.threshold(0),10);assert.equal(PriceHistory.threshold(''),10);
 assert.equal(PriceHistory.threshold(15.5),15.5);
});
test('CSV import logs only accepted updates and source; no-change reviews do not duplicate observations',()=>{
 const {engine,ids}=setup();engine.setInventory([ingredient]);
 let rows=engine.parsedCSV('name,price,quantity,unit,yield\nTurkey,60,10,lb,80');
 engine.setPending(rows);assert.equal(engine.getInventory()[0].priceHistory,undefined);
 rows[0].approved=false;ids.get('applyUpdates').onclick();assert.equal(engine.getInventory()[0].priceHistory,undefined);
 rows[0].approved=true;ids.get('applyUpdates').onclick();
 assert.equal(engine.getInventory()[0].priceHistory.length,2);assert.equal(engine.getInventory()[0].priceHistory[1].source,'csv');
 engine.setPending(engine.parsedCSV('name,price,quantity,unit,yield\nTurkey,60,10,lb,80'));ids.get('applyUpdates').onclick();
 assert.equal(engine.getInventory()[0].priceHistory.length,2);
});

const reportAt='2026-12-25T20:00:00.000Z';
test('ingredient and menu reports use the same normalized costs as the recipe calculator',()=>{
 const db={inventory:[ingredient],menu:[recipe]};
 const ingredients=ReportCore.build('ingredients',db,'Demo','',reportAt);
 assert.deepEqual(ingredients.rows[0].slice(0,7),['Turkey',48,10,'lb',80,0.375,'oz']);
 const menu=ReportCore.build('menu',db,'Demo','',reportAt);
 assert.deepEqual(menu.rows[0],['Sandwich',1,1.5,1.5,6,30,25,5,4.5,75,'At or below target']);
 const {engine}=setup();engine.setInventory([ingredient]);
 assert.deepEqual(ReportCore.evaluateRecipe(recipe,db.inventory),engine.compute(recipe));
});
test('menu report flags invalid data, above-target recipes and unknown selling prices without fabricated profit',()=>{
 const db={inventory:[ingredient],menu:[
  {...recipe,name:'Missing',lines:[{ingredient:'lost',quantity:4,unit:'oz'}]},
  {...recipe,name:'No price',sell:0},
  {...recipe,name:'Above target',sell:4},
  {...recipe,name:'Bad quantity',lines:[{ingredient:'turkey',quantity:'',unit:'oz'}]},
  {...recipe,name:'Loss',sell:1}
 ]};
 const rows=ReportCore.build('menu',db,'Kitchen','',reportAt).rows;
 const byName=name=>rows.find(r=>r[0]===name);
 assert.equal(byName('Above target').at(-1),'Above target');
 assert.equal(byName('Above target')[6],37.5);
 assert.equal(byName('Missing')[3],null);assert.equal(byName('Missing').at(-1),'Invalid recipe');
 assert.equal(byName('Bad quantity').at(-1),'Invalid recipe');
 assert.equal(byName('No price')[3],1.5);assert.equal(byName('No price')[4],null);
 assert.equal(byName('No price')[8],null);assert.equal(byName('No price')[9],null);
 assert.equal(byName('No price')[7],5);
 assert.equal(byName('Loss')[8],-0.5);
 const malformed={...ingredient,yield:0};
 assert.equal(ReportCore.evaluateRecipe(recipe,[malformed]).valid,false);
 assert.equal(ReportCore.evaluateRecipe(recipe,[ingredient,ingredient]).valid,false);
});
test('history report exports only matching recorded observations, source and optional supplier',()=>{
 const updated=PriceHistory.record(ingredient,{...ingredient,price:60},'invoice',reportAt,'Supplier A');
 const report=ReportCore.build('history',{inventory:[updated,{...ingredient,id:'other',name:'Cheese'}]},'Kitchen','turK',reportAt);
 assert.equal(report.rows.length,2);
 assert.deepEqual(report.rows[0],['Turkey',reportAt,'Approved invoice','Supplier A',60,10,'lb',80,0.46875,'oz']);
 assert.equal(report.rows[1][2],'Prior saved terms (baseline)');
 assert.equal(ReportCore.build('history',{inventory:[ingredient]},'Kitchen','',reportAt).rows.length,0);
});
test('report CSV handles quotes, commas, line breaks, formula-like text and real negative numbers',()=>{
 const db={inventory:[{...ingredient,name:'\t=SUM(1,2)'}],menu:[{...recipe,name:'"A, B"\nCombo',sell:1}]};
 const out=ReportCore.csv(ReportCore.build('menu',db,'+Kitchen','',reportAt));
 assert.ok(out.startsWith('\ufeff'));
 const {engine}=setup(),parsed=engine.csvRows(out.slice(1));
 assert.equal(parsed.length,2);
 assert.equal(parsed[1][0],"'+Kitchen");
 assert.equal(parsed[1][2],'"A, B"\nCombo');
 assert.equal(parsed[1][10],'-0.5');
 const inv=engine.csvRows(ReportCore.csv(ReportCore.build('ingredients',db,'Kitchen','',reportAt)).slice(1));
 assert.equal(inv[1][2],"'\t=SUM(1,2)");
});
test('reports filter by name and retain all matching rows for CSV, with an explicit empty result',()=>{
 const db={inventory:Array.from({length:201},(_,n)=>({...ingredient,id:String(n),name:'Turkey '+n})),menu:[]};
 const report=ReportCore.build('ingredients',db,'Kitchen',' TURKEY ',reportAt);
 assert.equal(report.rows.length,201);
 const {engine}=setup();
 assert.equal(engine.csvRows(ReportCore.csv(report).slice(1)).length,202);
 assert.equal(ReportCore.build('ingredients',db,'Kitchen','cheddar',reportAt).rows.length,0);
 assert.throws(()=>ReportCore.build('constructor',db,'Kitchen','',reportAt));
});

test('invoice totals reconcile only a single explicit subtotal; selection totals remain separate',()=>{
 const rows=[{price:60,approved:true},{price:52,approved:false}];
 const t=InvoiceReview.totals(rows,'SUBTOTAL $112.00\nTAX 8.00\nTOTAL DUE 120.00');
 assert.equal(t.total,112);assert.equal(t.selected,60);assert.equal(t.diff,0);
 assert.equal(InvoiceReview.totals(rows,'Merchandise subtotal: 120.00').diff,-8);
 assert.equal(InvoiceReview.totals(rows,'TOTAL 120.00').declared.value,null);
 assert.equal(InvoiceReview.totals(rows,'Subtotal 112.00\nSubtotal 112.00').declared.ambiguous,true);
 assert.equal(InvoiceReview.totals([{price:'',approved:true}],'subtotal 5.00').diff,null);
});
test('combined invoice projection is non-mutating and reflects unchecked rows, yield and actual selling price',()=>{
 const cheese={id:'cheese',name:'Cheddar',price:42,qty:10,unit:'lb',yield:100};
 const inventory=[ingredient,cheese],menu=[{...recipe,lines:[...recipe.lines,{ingredient:'cheese',quantity:2,unit:'oz'}]}];
 const pending=[{invoice:true,approved:true,existingId:'turkey',name:'Renamed on invoice',price:60,qty:10,unit:'lb',yield:100},
  {invoice:true,approved:true,existingId:'cheese',name:'Cheddar',price:52,qty:10,unit:'lb',yield:100}];
 const original=JSON.stringify({inventory,menu,pending});
 const expected=InvoiceReview.prepare(pending,inventory,menu);
 assert.equal(expected.ok,true);assert.equal(expected.selectedTotal,112);
 assert.equal(expected.updated,2);assert.equal(expected.changes[0].next.name,'Turkey');assert.equal(expected.changes[0].next.yield,80);
 assert.equal(expected.impacts.length,1);assert.equal(expected.impacts[0].sell,6);
 assert.equal(expected.impacts[0].before.each,2.025);assert.equal(expected.impacts[0].after.each,2.525);
 assert.equal(JSON.stringify({inventory,menu,pending}),original);
 pending[1].approved=false;const partial=InvoiceReview.prepare(pending,inventory,menu);
 assert.equal(partial.selectedTotal,60);assert.equal(partial.impacts[0].after.each,2.4);
});
test('projection and commit share validation for duplicate names, incompatible units and missing price terms',()=>{
 const row={invoice:true,approved:true,name:'Turkey',price:60,qty:10,unit:'lb',yield:100,existingId:''};
 assert.match(InvoiceReview.prepare([row],[ingredient],[recipe]).error,/Duplicate new ingredient/);
 const a={...row,name:'New'},b={...row,name:' new '};
 assert.match(InvoiceReview.prepare([a,b],[ingredient],[recipe]).error,/Duplicate new ingredient/);
 assert.match(InvoiceReview.prepare([{...row,existingId:'turkey',unit:'each'}],[ingredient],[recipe]).error,/Incompatible/);
 assert.match(InvoiceReview.prepare([{...row,existingId:'turkey',price:''}],[ingredient],[recipe]).error,/Invalid/);
 assert.equal(InvoiceReview.prepare([{...row,existingId:'turkey'}],[ingredient],[{...recipe,sell:0}]).impacts[0].after.foodPct,null);
});
test('extraction exposes unmatched line count and parser truncation limits',()=>{
 const x=InvoiceCore.suggestions('Unknown 4.00\nTurkey 10 lb 60.00\nMerchandise subtotal 64.00');
 assert.equal(x.rows.length,1);assert.equal(x.skippedCount,1);
 const capped=InvoiceCore.suggestions(Array.from({length:101},(_,i)=>'Turkey '+i+' 10 lb 60.00').join('\n'));
 assert.equal(capped.rows.length,100);assert.equal(capped.truncated,true);
});

test('legacy duplicate barcodes do not block updates that leave barcodes unchanged',()=>{
 const {engine,ids,messages}=setup();
 // Main 0.8.1 could save two new CSV ingredients that shared one barcode.
 const legacy=[{...ingredient,barcode:'555'},{...ingredient,id:'ham',name:'Ham',price:50,barcode:'555'}];
 engine.setInventory(legacy.map(i=>({...i})));
 const invoiceRow={id:'p1',name:'Turkey',price:60,qty:10,unit:'lb',yield:100,yieldEdited:false,barcode:'',invoice:true,supplier:'',sku:'',unresolved:false,remember:false,existingId:'turkey',approved:true};
 engine.setPending([invoiceRow]);messages.length=0;ids.get('applyUpdates').onclick();
 assert.equal(engine.getInventory()[0].price,60,messages.at(-1));
 assert.equal(engine.getInventory()[0].barcode,'555');
 engine.setInventory(legacy.map(i=>({...i})));
 engine.setPending(engine.parsedCSV('name,price,quantity,unit\nTurkey,62,10,lb'));
 messages.length=0;ids.get('applyUpdates').onclick();
 assert.equal(engine.getInventory()[0].price,62,messages.at(-1));
 assert.equal(engine.getInventory()[1].price,50);
 // Updates that newly assign a barcode already saved elsewhere are still blocked.
 engine.setInventory([{...ingredient,barcode:''},{...ingredient,id:'ham',name:'Ham',price:50,barcode:'555'}]);
 const claim=engine.parsedCSV('name,price,quantity,unit,barcode\nTurkey,62,10,lb,555');
 Object.assign(claim[0],{existingId:'turkey',unresolved:false,manualMatch:true});
 engine.setPending(claim);
 messages.length=0;ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Barcode already belongs/);
 assert.equal(engine.getInventory()[0].price,48);
});
test('backup validation accepts saved numeric strings and versionless compatible records',()=>{
 const {engine}=setup();
 const backup={inventory:[ingredient],menu:[{...recipe,id:'recipe1',servings:'1',sell:'6'}]};
 const result=engine.validateBackup(backup);
 assert.equal(result.data.inventory[0].price,48);
 assert.equal(result.data.menu[0].sell,6);
 assert.equal(result.data.watchThreshold,10);
 assert.equal(result.warnings,0);
 assert.equal(engine.getInventory().length,0);
});
test('backup validation rejects malformed IDs, unsafe units and ambiguous lookup codes',()=>{
 const {engine}=setup(),valid={version:3,inventory:[ingredient],menu:[{...recipe,id:'recipe1'}]};
 for(const bad of [
  {...valid,version:4},
  {...valid,inventory:[{...ingredient,name:12}]},
  {...valid,inventory:[{...ingredient,id:null}]},
  {...valid,inventory:[ingredient,ingredient]},
  {...valid,inventory:[{...ingredient,unit:'constructor'}]},
  {...valid,inventory:[{...ingredient,price:null}]},
  {...valid,inventory:[{...ingredient,qty:'Infinity'}]},
  {...valid,inventory:[{...ingredient,priceHistory:[null]}]},
  {...valid,inventory:[{...ingredient,barcode:12}]},{...valid,inventory:[{...ingredient,barcode:{}}]},
  {...valid,inventory:[{...ingredient,supplierRefs:[{supplier:'Demo',sku:'SKU1'}]},{...ingredient,id:'other',supplierRefs:[{supplier:' demo ',sku:'SKU1'}]}]},
  {...valid,menu:[{...recipe,id:'recipe1',lines:[null]}]},
  {...valid,menu:[{...recipe,id:'recipe1'},{...recipe,id:'recipe1'}]},
  {...valid,watchThreshold:101}
 ])assert.throws(()=>engine.validateBackup(bad));
 assert.equal(engine.getInventory().length,0);
});
test('backup preserves recipes that need attention without inventing ingredient matches',()=>{
 const {engine}=setup();
 const result=engine.validateBackup({version:3,inventory:[],menu:[{...recipe,id:'recipe1'}]});
 assert.equal(result.warnings,1);
 assert.equal(result.data.menu[0].lines[0].ingredient,'turkey');
});

test('legacy backups with duplicate barcodes restore every ingredient, ID and recipe reference',()=>{
 const {engine,ids,messages}=setup();
 // Synthetic legacy export: main 0.8.1 could save two new CSV ingredients sharing a barcode.
 const legacy={version:3,workspace:'Legacy kitchen',inventory:[
  {...ingredient,barcode:'555'},
  {...ingredient,id:'ham',name:'Ham',price:50,barcode:'555'},
  {...ingredient,id:'cheese',name:'Cheese',price:42,yield:100,barcode:'002'}
 ],menu:[{...recipe,id:'recipe1'},{...recipe,id:'recipe2',name:'Ham plate',lines:[{ingredient:'ham',quantity:4,unit:'oz'}]}]};
 const result=engine.validateBackup(legacy);
 assert.deepEqual(result.data.inventory.map(i=>[i.id,i.name,i.barcode]),[['turkey','Turkey','555'],['ham','Ham','555'],['cheese','Cheese','002']]);
 assert.deepEqual(result.data.menu.map(m=>[m.id,m.lines[0].ingredient]),[['recipe1','turkey'],['recipe2','ham']]);
 assert.equal(result.warnings,0);
 assert.equal(result.duplicateBarcodes,1);
 assert.equal(engine.validateBackup({...legacy,inventory:[legacy.inventory[2]]}).duplicateBarcodes,0);
 // CSV rows carrying a shared barcode must not silently pick one of the duplicates.
 engine.setInventory(result.data.inventory);
 const rows=engine.parsedCSV('name,price,quantity,unit,barcode\nSupplier item,60,10,lb,555\nCheese,45,10,lb,002\nRolls,12,24,each,');
 assert.equal(rows[0].existingId,'');assert.equal(rows[0].unresolved,true);
 assert.equal(rows[1].existingId,'cheese');assert.notEqual(rows[1].unresolved,true);
 assert.equal(rows[2].existingId,'');assert.notEqual(rows[2].unresolved,true);
 engine.setPending(rows);messages.length=0;ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Choose an inventory match/);
 assert.equal(engine.getInventory()[0].price,48);assert.equal(engine.getInventory()[1].price,50);
});

test('failed CSV storage write leaves all ingredient terms, history, menu costs and reviewed rows intact; retry saves once',()=>{
 const {engine,ids,messages,storage,localStorage}=setup();engine.openDemo();
 const key='lumen-v3-'+storage.get('lumen-v3-active'),before=storage.get(key),saved=JSON.parse(before),menu=saved.menu[0];
 const original=JSON.stringify(engine.getInventory()),prior=engine.compute(menu).each;
 const rows=engine.parsedCSV('name,price,quantity,unit\nTurkey breast,60,10,lb\nNew ingredient,12,2,lb');
 engine.setPending(rows);
 const realSet=localStorage.setItem;
 localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v)};
 ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Could not save inventory updates/);
 assert.match(ids.get('importStatus').textContent,/reviewed lines are still here/);
 assert.equal(storage.get(key),before);assert.equal(JSON.stringify(engine.getInventory()),original);
 assert.equal(engine.compute(menu).each,prior);assert.equal(engine.getPending().length,2);
 localStorage.setItem=realSet;ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Inventory updated/);assert.equal(engine.getPending().length,0);
 const after=JSON.parse(storage.get(key)),turkey=after.inventory.find(i=>i.id==='demo-turkey');
 assert.equal(turkey.price,60);assert.equal(turkey.yield,80);
 assert.equal(turkey.priceHistory.length,saved.inventory.find(i=>i.id==='demo-turkey').priceHistory.length+1);
 assert.equal(after.inventory.filter(i=>i.name==='New ingredient').length,1);
 assert.deepEqual(after.menu,saved.menu);assert.equal(engine.compute(menu).each,prior+0.375);
});
test('failed invoice storage write does not save supplier code or price history; successful retry retains recipe identity and selling price',()=>{
 const {engine,ids,messages,storage,localStorage}=setup();engine.openDemo();
 const key='lumen-v3-'+storage.get('lumen-v3-active'),before=storage.get(key),saved=JSON.parse(before);
 const row={id:'p1',name:'Supplier turkey',price:60,qty:10,unit:'lb',yield:100,yieldEdited:false,barcode:'',invoice:true,supplier:'Synthetic Supplier',sku:'TRK-1',unresolved:false,remember:true,existingId:'demo-turkey',approved:true};
 engine.setPending([row]);
 const realSet=localStorage.setItem;localStorage.setItem=(k,v)=>{if(k===key)throw Error('storage blocked');return realSet(k,v)};
 ids.get('applyUpdates').onclick();
 assert.match(messages.at(-1),/Could not save inventory updates/);
 assert.equal(storage.get(key),before);
 assert.equal(JSON.stringify(engine.getInventory()),JSON.stringify(saved.inventory));
 assert.equal(engine.getPending().length,1);
 localStorage.setItem=realSet;ids.get('applyUpdates').onclick();
 const after=JSON.parse(storage.get(key)),turkey=after.inventory.find(i=>i.id==='demo-turkey');
 assert.equal(turkey.name,'Turkey breast');assert.equal(turkey.yield,80);assert.equal(turkey.price,60);
 assert.deepEqual(turkey.supplierRefs,[{supplier:'Synthetic Supplier',sku:'TRK-1'}]);
 assert.equal(turkey.priceHistory.at(-1).source,'invoice');
 assert.equal(turkey.priceHistory.length,saved.inventory.find(i=>i.id==='demo-turkey').priceHistory.length+1);
 assert.deepEqual(after.menu,saved.menu);assert.equal(engine.getPending().length,0);
});
test('import approval refuses preview-only storage and an unsaved workspace instead of reporting success',()=>{
 for(const available of [false,true]){
  const {engine,ids,messages,storage}=setup({storageAvailable:available});
  engine.setInventory([{...ingredient}]);engine.setMenu([recipe]);
  if(available)storage.set('lumen-v3-workspaces','[]');
  const before=JSON.stringify([...storage]);
  engine.setPending(engine.parsedCSV('name,price,quantity,unit\nTurkey,60,10,lb'));
  ids.get('applyUpdates').onclick();
  assert.match(messages.at(-1),/Could not save inventory updates/);
  assert.equal(JSON.stringify([...storage]),before);
  assert.equal(engine.getInventory()[0].price,48);assert.equal(engine.compute(recipe).each,1.5);
  assert.equal(engine.getPending().length,1);
 }
});

test('failed manual ingredient save or delete keeps stored and in-memory records unchanged; retry saves once',()=>{
 const {engine,ids,messages,storage,localStorage}=setup();engine.openDemo();
 const key='lumen-v3-'+storage.get('lumen-v3-active'),before=storage.get(key),saved=JSON.parse(before);
 const original=JSON.stringify(engine.getInventory()),menu=saved.menu[0],prior=engine.compute(menu).each;
 const realSet=localStorage.setItem;
 const fail=()=>{localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v)}};
 // Edit Turkey breast price.
 engine.editIngredient('demo-turkey');
 ids.get('iPrice').value='60';
 fail();messages.length=0;ids.get('saveInv').onclick();
 assert.match(messages.at(-1),/Could not save/);
 assert.equal(storage.get(key),before);assert.equal(JSON.stringify(engine.getInventory()),original);
 assert.equal(engine.compute(menu).each,prior);
 assert.equal(ids.get('iPrice').value,'60');assert.equal(ids.get('invForm').classList.contains('hidden'),false);
 localStorage.setItem=realSet;ids.get('saveInv').onclick();
 let after=JSON.parse(storage.get(key));
 assert.equal(after.inventory.find(i=>i.id==='demo-turkey').price,60);
 assert.equal(after.inventory.find(i=>i.id==='demo-turkey').yield,80);
 assert.equal(engine.getInventory().find(i=>i.id==='demo-turkey').price,60);
 // Delete an ingredient.
 const mid=storage.get(key),midInv=JSON.stringify(engine.getInventory());
 fail();messages.length=0;engine.deleteIngredient('demo-cheese');
 assert.match(messages.at(-1),/Could not save/);
 assert.equal(storage.get(key),mid);assert.equal(JSON.stringify(engine.getInventory()),midInv);
 localStorage.setItem=realSet;engine.deleteIngredient('demo-cheese');
 after=JSON.parse(storage.get(key));
 assert.equal(after.inventory.some(i=>i.id==='demo-cheese'),false);
 assert.deepEqual(after.inventory,JSON.parse(JSON.stringify(engine.getInventory())));
});
test('failed manual recipe save, duplicate or delete keeps stored and in-memory menu unchanged; retry saves once',()=>{
 const {engine,ids,messages,storage,localStorage}=setup();engine.openDemo();
 const key='lumen-v3-'+storage.get('lumen-v3-active'),before=storage.get(key);
 const realSet=localStorage.setItem;
 const fail=()=>{localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v)}};
 engine.editRecipe('demo-sandwich');
 ids.get('mSell').value='11';
 fail();messages.length=0;ids.get('saveMenu').onclick();
 assert.match(messages.at(-1),/Could not save/);
 assert.equal(storage.get(key),before);assert.equal(engine.getMenu()[0].sell,9.5);
 assert.equal(ids.get('mSell').value,'11');assert.equal(ids.get('menuForm').classList.contains('hidden'),false);
 localStorage.setItem=realSet;ids.get('saveMenu').onclick();
 assert.equal(Number(JSON.parse(storage.get(key)).menu[0].sell),11);assert.equal(Number(engine.getMenu()[0].sell),11);
 const mid=storage.get(key);
 fail();messages.length=0;engine.duplicateRecipe('demo-sandwich');
 assert.match(messages.at(-1),/Could not save/);
 assert.equal(storage.get(key),mid);assert.equal(engine.getMenu().length,1);
 localStorage.setItem=realSet;engine.duplicateRecipe('demo-sandwich');
 assert.equal(engine.getMenu().length,2);assert.equal(JSON.parse(storage.get(key)).menu.length,2);
 const mid2=storage.get(key);
 fail();messages.length=0;engine.deleteRecipe('demo-sandwich');
 assert.match(messages.at(-1),/Could not save/);
 assert.equal(storage.get(key),mid2);assert.equal(engine.getMenu().length,2);
 localStorage.setItem=realSet;engine.deleteRecipe('demo-sandwich');
 assert.equal(engine.getMenu().length,1);assert.equal(JSON.parse(storage.get(key)).menu.length,1);
});
test('failed barcode link or supplier-code removal keeps stored records unchanged; preview-only storage still allows manual edits in memory',()=>{
 const {engine,ids,messages,storage,localStorage}=setup();engine.openDemo();
 const key='lumen-v3-'+storage.get('lumen-v3-active'),before=storage.get(key);
 const realSet=localStorage.setItem;
 localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v)};
 engine.setField('barcodeInput','00123');engine.setField('barcodeIngredient','demo-roll');
 messages.length=0;ids.get('linkBarcode').onclick();
 assert.match(messages.at(-1),/Could not save/);
 assert.doesNotMatch(ids.get('scanMessage').textContent,/linked and saved/);
 assert.equal(storage.get(key),before);assert.equal(engine.getInventory().find(i=>i.id==='demo-roll').barcode,'');
 assert.equal(ids.get('scanMessage').textContent,'Barcode not linked. Nothing was changed.');
 assert.equal(ids.get('barcodeInput').value,'00123');assert.equal(ids.get('barcodeIngredient').value,'demo-roll');
 localStorage.setItem=realSet;ids.get('linkBarcode').onclick();
 assert.equal(JSON.parse(storage.get(key)).inventory.find(i=>i.id==='demo-roll').barcode,'00123');

 assert.equal(engine.getInventory().find(i=>i.id==='demo-roll').barcode,'00123');
 assert.equal(ids.get('scanMessage').textContent,'Barcode linked and saved for this workspace.');
 const seeded=JSON.parse(storage.get(key));
 seeded.inventory.find(i=>i.id==='demo-turkey').supplierRefs=[{supplier:'Synthetic Foods',sku:'TUR-001'}];
 seeded.inventory.find(i=>i.id==='demo-cheese').supplierRefs=[{supplier:'Synthetic Foods',sku:'CHE-002'}];
 storage.set(key,JSON.stringify(seeded));
 const supplier=setup({initialStorage:storage});
 const forget=()=>{
   const row=supplier.ids.get('invList').children.find(row=>row.children[0]?.children[0]?.textContent==='Turkey breast');
   return row?.children.flatMap(child=>child.children).find(child=>child.textContent==='Forget supplier codes');
 };
 const supplierBefore=JSON.stringify([...storage]),supplierMemory=JSON.stringify(supplier.engine.getDB());
 const supplierOriginal=supplier.engine.getInventory().find(i=>i.id==='demo-turkey');
 supplier.localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');storage.set(k,String(v));};
 assert.ok(forget(),'Forget supplier codes button is rendered');
 supplier.messages.length=0;forget().onclick();
 assert.match(supplier.messages.at(-1),/Could not save the supplier code removal.*Nothing was changed/);
 assert.equal(JSON.stringify([...storage]),supplierBefore);
 assert.equal(JSON.stringify(supplier.engine.getDB()),supplierMemory);
 assert.deepEqual(JSON.parse(JSON.stringify(supplierOriginal.supplierRefs)),[{supplier:'Synthetic Foods',sku:'TUR-001'}]);
 assert.ok(forget(),'the supplier code control remains after failure');
 supplier.localStorage.setItem=(k,v)=>storage.set(k,String(v));
 forget().onclick();
 const {supplierRefs:removed,...expectedTurkey}=seeded.inventory.find(i=>i.id==='demo-turkey');
 const expected={...seeded,watchThreshold:PriceHistory.threshold(seeded.watchThreshold),inventory:seeded.inventory.map(i=>i.id==='demo-turkey'?expectedTurkey:i)};
 assert.deepEqual(JSON.parse(storage.get(key)),expected);
 assert.deepEqual(JSON.parse(JSON.stringify(supplier.engine.getDB())),expected);
 assert.equal(forget(),undefined);
 assert.deepEqual(JSON.parse(storage.get(key)).inventory.find(i=>i.id==='demo-cheese').supplierRefs,[{supplier:'Synthetic Foods',sku:'CHE-002'}]);
 const preview=setup({storageAvailable:false});preview.engine.openDemo();
 preview.engine.editIngredient(null);
 preview.engine.setField('iName','Preview ham');preview.engine.setField('iPrice','5');preview.engine.setField('iQty','1');preview.engine.setField('iYield','100');preview.engine.setField('iUnit','lb');
 preview.messages.length=0;preview.ids.get('saveInv').onclick();
 assert.ok(!preview.messages.some(m=>/Could not save/.test(m)),preview.messages.join(' | '));
 assert.equal(preview.engine.getInventory().filter(i=>i.name==='Preview ham').length,1);
});

const plain=value=>JSON.parse(JSON.stringify(value));
function prepareNewIngredient(t,name='First synthetic ingredient'){
 t.ids.get('newInv').onclick();
 for(const [id,value] of Object.entries({iName:name,iPrice:'12',iQty:'2',iUnit:'lb',iYield:'100'}))t.engine.setField(id,value);
}
function prepareNewRecipe(t,name='First synthetic recipe'){
 t.ids.get('newMenu').onclick();
 for(const [id,value] of Object.entries({mName:name,mServings:'1',mExtra:'0',mTarget:'30',mSell:'8'}))t.engine.setField(id,value);
}
function addFirstManualEdits(t){
 const id=t.engine.getActive(),key='lumen-v3-'+id;
 const others=JSON.stringify([...t.storage].filter(([k])=>k!==key));
 const before=plain(t.engine.getDB());
 prepareNewIngredient(t);t.ids.get('saveInv').onclick();
 assert.deepEqual(plain(t.messages),[]);
 assert.equal(t.ids.get('invForm').classList.contains('hidden'),true);
 let saved=JSON.parse(t.storage.get(key));
 assert.equal(saved.inventory.length,before.inventory.length+1);
 assert.equal(saved.inventory.at(-1).name,'First synthetic ingredient');
 assert.equal(saved.inventory.at(-1).price,12);

 prepareNewRecipe(t);t.ids.get('saveMenu').onclick();
 assert.deepEqual(plain(t.messages),[]);
 assert.equal(t.ids.get('menuForm').classList.contains('hidden'),true);
 saved=JSON.parse(t.storage.get(key));
 assert.equal(saved.menu.length,before.menu.length+1);
 assert.equal(saved.menu.at(-1).name,'First synthetic recipe');
 assert.deepEqual(plain(t.engine.getDB()),saved);
 assert.equal(JSON.stringify([...t.storage].filter(([k])=>k!==key)),others);
 const reloaded=setup({initialStorage:new Map(t.storage)});
 assert.equal(reloaded.engine.getActive(),id);
 assert.deepEqual(plain(reloaded.engine.getDB()),{...saved,watchThreshold:PriceHistory.threshold(saved.watchThreshold)});
}

test('failed creation of a new ingredient and a new recipe keeps forms for retry and saves each once',()=>{
 const t=setup();
 const key='lumen-v3-default';
 const fail=()=>{t.localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');t.storage.set(k,String(v));}};
 const restore=()=>{t.localStorage.setItem=(k,v)=>t.storage.set(k,String(v));};
 const initial=JSON.stringify([...t.storage]);
 prepareNewIngredient(t);fail();t.ids.get('saveInv').onclick();
 assert.match(t.messages.at(-1),/Could not save this ingredient/);
 assert.equal(JSON.stringify([...t.storage]),initial);
 assert.equal(t.engine.getInventory().length,0);
 assert.equal(t.ids.get('iName').value,'First synthetic ingredient');
 assert.equal(t.ids.get('invForm').classList.contains('hidden'),false);
 restore();t.ids.get('saveInv').onclick();
 assert.equal(t.engine.getInventory().length,1);
 assert.equal(JSON.parse(t.storage.get(key)).inventory.length,1);

 const before=JSON.stringify([...t.storage]),memory=JSON.stringify(t.engine.getDB());
 prepareNewRecipe(t);fail();t.messages.length=0;t.ids.get('saveMenu').onclick();
 assert.match(t.messages.at(-1),/Could not save this menu item/);
 assert.equal(JSON.stringify([...t.storage]),before);
 assert.equal(JSON.stringify(t.engine.getDB()),memory);
 assert.equal(t.ids.get('mName').value,'First synthetic recipe');
 assert.equal(t.ids.get('menuForm').classList.contains('hidden'),false);
 restore();t.ids.get('saveMenu').onclick();
 assert.equal(t.engine.getMenu().length,1);
 assert.equal(JSON.parse(t.storage.get(key)).menu.length,1);
});

test('brand-new user with empty storage saves first manual ingredient and recipe',()=>{
 const t=setup();
 assert.equal(t.engine.getActive(),'default');
 assert.equal(t.storage.has('lumen-v3-default'),false);
 assert.equal(t.engine.getInventory().length,0);
 addFirstManualEdits(t);
});

test('newly created workspace saves first manual ingredient and recipe without changing other workspaces',()=>{
 const t=setup();
 prepareNewIngredient(t,'Default kitchen ingredient');t.ids.get('saveInv').onclick();
 const original=t.storage.get('lumen-v3-default');
 t.ids.get('newProfile').onclick();
 assert.match(t.engine.getActive(),/^p-/);
 assert.equal(t.engine.getInventory().length,0);
 addFirstManualEdits(t);
 assert.equal(t.storage.get('lumen-v3-default'),original);
});

test('demo workspace saves manual ingredients and recipes and retains earlier demo edits',()=>{
 const t=setup();
 t.ids.get('demoProfile').onclick();
 assert.match(t.engine.getActive(),/^demo-/);
 t.engine.editIngredient('demo-turkey');t.engine.setField('iPrice','55');t.ids.get('saveInv').onclick();
 t.engine.editRecipe('demo-sandwich');t.engine.setField('mSell','10');t.ids.get('saveMenu').onclick();
 assert.deepEqual(plain(t.messages),[]);
 addFirstManualEdits(t);
 assert.equal(t.engine.getInventory().find(i=>i.id==='demo-turkey').price,55);
 assert.equal(Number(t.engine.getMenu().find(m=>m.id==='demo-sandwich').sell),10);
 assert.equal(t.storage.has('lumen-v3-default'),false);
});

const legacyKitchen=()=>({
 inventory:[
  {id:'turkey',name:'Turkey',price:48,qty:10,unit:'lb',yield:80},
  {id:'cheese',name:'Cheese',price:42,qty:10,unit:'lb',yield:100,barcode:'00999'},
  {id:'ham',name:'Ham',price:30,qty:10,unit:'lb',yield:100,barcode:'00999'}
 ],
 menu:[{id:'old-sandwich',...recipe}]
});
const legacyCases=[
 ['pre-workspace data under lumen-v3',()=>new Map([['lumen-v3',JSON.stringify(legacyKitchen())]]),'default'],
 ['default workspace without an active-workspace key',()=>new Map([
   ['lumen-v3-workspaces',JSON.stringify([{id:'default',name:'My Kitchen'}])],
   ['lumen-v3-default',JSON.stringify(legacyKitchen())]
 ]), 'default'],
 ...['default','p-earlier','demo-earlier','restore-earlier'].map(id=>[
   'earlier workspace '+id,()=>new Map([
    ['lumen-v3-workspaces',JSON.stringify(id==='default'?[{id,name:'Earlier kitchen'}]:[{id:'default',name:'My Kitchen'},{id,name:'Earlier kitchen'}])],
    ['lumen-v3-active',id],
    ['lumen-v3-'+id,JSON.stringify(legacyKitchen())],
    ...(id==='default'?[]:[['lumen-v3-default',JSON.stringify({inventory:[],menu:[]})]])
   ]),id
 ])
];
for(const [label,initial,id] of legacyCases){
 test('manual edits still save in '+label,()=>{
  const storage=initial(),t=setup({initialStorage:storage}),key='lumen-v3-'+id;
  assert.equal(t.engine.getActive(),id);
  assert.equal(t.engine.getInventory().length,3);
  const others=JSON.stringify([...storage].filter(([k])=>k!==key));
  const before=JSON.stringify([...storage]),memory=JSON.stringify(t.engine.getDB());
  t.engine.editIngredient('turkey');t.engine.setField('iPrice','52');
  const realSet=t.localStorage.setItem;
  t.localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v);};
  t.ids.get('saveInv').onclick();
  assert.match(t.messages.at(-1),/Could not save this ingredient/);
  assert.equal(JSON.stringify([...storage]),before);assert.equal(JSON.stringify(t.engine.getDB()),memory);
  assert.equal(t.ids.get('iPrice').value,'52');
  t.localStorage.setItem=realSet;t.messages.length=0;t.ids.get('saveInv').onclick();
  assert.deepEqual(plain(t.messages),[]);
  let saved=JSON.parse(storage.get(key));
  assert.deepEqual(saved.inventory[0].priceHistory.map(h=>[h.source,h.price]),[['baseline',48],['manual',52]]);
  assert.deepEqual(saved.inventory.slice(1),legacyKitchen().inventory.slice(1));
  assert.deepEqual(saved.menu,legacyKitchen().menu);

  t.engine.editIngredient('cheese');t.engine.setField('iName','Cheddar');t.ids.get('saveInv').onclick();
  t.engine.editRecipe('old-sandwich');t.engine.setField('mSell','7');t.ids.get('saveMenu').onclick();
  assert.deepEqual(plain(t.messages),[]);
  saved=JSON.parse(storage.get(key));
  assert.equal(saved.inventory[1].name,'Cheddar');assert.equal(saved.inventory[1].barcode,'00999');
  assert.equal(Number(saved.menu[0].sell),7);
  assert.equal(JSON.stringify([...storage].filter(([k])=>k!==key)),others);
  addFirstManualEdits(t);
 });
}
