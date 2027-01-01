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
      const classes = new Set();
      this.classList = { add(c) {classes.add(c)}, remove(c) {classes.delete(c)},
        toggle(c,force) {if(force===true||(force===undefined&&!classes.has(c)))classes.add(c);else classes.delete(c)},
        contains(c) {return classes.has(c)} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    get options() { return this.children; }
    setAttribute() {}
    addEventListener() {}
    removeAttribute() {}
    focus() {}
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
    document, window: {localStorage,addEventListener() {}}, Option: Element, InvoiceCore, PriceHistory, ReportCore, InvoiceReview,
    alert: message => messages.push(message), confirm: () => true, prompt: () => 'Synthetic workspace'
  });
  // Exercise the actual functions inside the prototype, without copying their logic.
  const marker = 'renderI();renderM()})();';
  assert.ok(script.includes(marker));
  vm.runInContext(script.replace(marker, `renderI();renderM();
    globalThis.engine = {cost, compute, parsedCSV, csvRows, renderM,
      openDemo, setInventory(value){db.inventory=value}, setMenu(value){db.menu=value},
      getInventory(){return db.inventory}, getMenu(){return db.menu}, getThreshold(){return db.watchThreshold}, setPending(value){pending=value},
      getPending(){return pending}, resetImport, validateBackup, getActive(){return active}, getDB(){return db}, setField(id,value){$(id).value=value}};
    })();`), context);
  return { context, engine: context.engine, ids, messages, storage, localStorage };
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

function findAction(root,label,record){
 const row=record?root.children.find(r=>r.children[0]?.children[0]?.textContent===record):root;
 assert.ok(row,'Missing '+record);
 function search(e){return e.textContent===label&&typeof e.onclick==='function'?e:e.children.map(search).find(Boolean)}
 const result=search(row);assert.ok(result,'Missing '+label+' for '+record);return result.onclick;
}
function blockedKitchen(){
 const state=setup();state.engine.openDemo();
 const key='lumen-v3-'+state.storage.get('lumen-v3-active');
 const set=state.localStorage.setItem;
 return {...state,key,block(){state.localStorage.setItem=(k,v)=>{if(k===key)throw Error('quota failure');return set(k,v)}},
  unblock(){state.localStorage.setItem=set},
  stored(){return JSON.parse(state.storage.get(key))},
  verifyUnchanged(before){
   assert.match(state.messages.at(-1),/Could not save changes.*No changes were applied/);
   assert.equal(state.storage.get(key),before);
   const persisted=JSON.parse(before);
   assert.equal(JSON.stringify(state.engine.getInventory()),JSON.stringify(persisted.inventory));
   assert.equal(JSON.stringify(state.engine.getMenu()),JSON.stringify(persisted.menu));
   assert.equal(state.engine.getThreshold(),persisted.watchThreshold);
  }
 };
}
test('manual ingredient edits and additions keep the open editor and saved records on failure; retry updates history once',()=>{
 const k=blockedKitchen(),{ids,engine,storage,key}=k;
 const before=storage.get(key),original=k.stored(),prior=engine.compute(original.menu[0]).each;
 findAction(ids.get('invList'),'Edit','Turkey breast')();
 ids.get('iPrice').value='60';k.block();ids.get('saveInv').onclick();k.verifyUnchanged(before);
 assert.equal(ids.get('iPrice').value,'60');assert.equal(ids.get('invForm').classList.contains('hidden'),false);
 assert.equal(engine.compute(original.menu[0]).each,prior);
 k.unblock();ids.get('saveInv').onclick();
 const after=k.stored(),turkey=after.inventory.find(i=>i.id==='demo-turkey');
 assert.equal(turkey.price,60);assert.equal(turkey.yield,80);
 assert.equal(turkey.priceHistory.length,original.inventory.find(i=>i.id==='demo-turkey').priceHistory.length+1);
 assert.deepEqual(after.menu,original.menu);assert.equal(engine.compute(after.menu[0]).each,prior+0.375);
 assert.equal(ids.get('invForm').classList.contains('hidden'),true);
 ids.get('newInv').onclick();ids.get('iName').value='New item';ids.get('iPrice').value='10';ids.get('iQty').value='2';
 const beforeAdd=storage.get(key);k.block();ids.get('saveInv').onclick();k.verifyUnchanged(beforeAdd);
 assert.equal(ids.get('iName').value,'New item');assert.equal(ids.get('invForm').classList.contains('hidden'),false);
 k.unblock();ids.get('saveInv').onclick();assert.equal(k.stored().inventory.filter(i=>i.name==='New item').length,1);
});
test('recipe edits and additions retain the draft on failure and save only once on retry',()=>{
 const k=blockedKitchen(),{ids,storage,key}=k;
 findAction(ids.get('menuList'),'Edit recipe','Turkey cheddar sandwich')();
 ids.get('mSell').value='10.50';const before=storage.get(key);
 k.block();ids.get('saveMenu').onclick();k.verifyUnchanged(before);
 assert.equal(ids.get('mSell').value,'10.50');assert.equal(ids.get('menuForm').classList.contains('hidden'),false);
 k.unblock();ids.get('saveMenu').onclick();assert.equal(Number(k.stored().menu[0].sell),10.5);
 assert.equal(k.stored().menu.length,1);
 ids.get('newMenu').onclick();ids.get('mName').value='New recipe';
 selectRecipeLine(ids,'demo-turkey');
 const beforeAdd=storage.get(key);k.block();ids.get('saveMenu').onclick();k.verifyUnchanged(beforeAdd);
 assert.equal(ids.get('mName').value,'New recipe');assert.equal(ids.get('menuForm').classList.contains('hidden'),false);
 k.unblock();ids.get('saveMenu').onclick();assert.equal(k.stored().menu.filter(m=>m.name==='New recipe').length,1);
});
test('failed ingredient/recipe deletion and recipe duplication do not alter saved or active records',()=>{
 const k=blockedKitchen(),{ids,storage,key}=k;
 for(const [host,label,name] of [['invList','Delete','Turkey breast'],['menuList','Delete','Turkey cheddar sandwich'],['menuList','Duplicate','Turkey cheddar sandwich']]){
  const before=storage.get(key);k.block();findAction(ids.get(host),label,name)();k.verifyUnchanged(before);
 }
 k.unblock();findAction(ids.get('menuList'),'Duplicate','Turkey cheddar sandwich')();
 const duplicated=k.stored().menu;assert.equal(duplicated.length,2);assert.notEqual(duplicated[0].id,duplicated[1].id);assert.deepEqual(duplicated[0].lines,duplicated[1].lines);
 findAction(ids.get('menuList'),'Delete','Turkey cheddar sandwich (copy)')();assert.equal(k.stored().menu.length,1);
 findAction(ids.get('invList'),'Delete','Turkey breast')();assert.equal(k.stored().inventory.some(i=>i.id==='demo-turkey'),false);
 assert.equal(k.engine.compute(k.stored().menu[0]).valid,false);
});
test('barcode linking, supplier-code removal and threshold save are atomic and report failure accurately',()=>{
 const k=blockedKitchen(),{engine,ids,storage,key}=k;
 engine.setPending([{id:'p1',name:'Supplier turkey',price:60,qty:10,unit:'lb',yield:100,yieldEdited:false,barcode:'',invoice:true,supplier:'Synthetic Supplier',sku:'TRK-1',unresolved:false,remember:true,existingId:'demo-turkey',approved:true}]);
 ids.get('applyUpdates').onclick();const before=storage.get(key);
 ids.get('barcodeInput').value='12345';ids.get('barcodeIngredient').value='demo-turkey';
 k.block();ids.get('linkBarcode').onclick();k.verifyUnchanged(before);assert.match(ids.get('scanMessage').textContent,/Could not save/);
 findAction(ids.get('invList'),'Forget supplier codes','Turkey breast')();k.verifyUnchanged(before);
 ids.get('watchThreshold').value='20';ids.get('saveThreshold').onclick();k.verifyUnchanged(before);
 assert.match(ids.get('thresholdStatus').textContent,/Could not save/);assert.equal(ids.get('watchThreshold').value,'20');
 k.unblock();ids.get('linkBarcode').onclick();assert.equal(k.stored().inventory.find(i=>i.id==='demo-turkey').barcode,'12345');
 findAction(ids.get('invList'),'Forget supplier codes','Turkey breast')();
 const turkey=k.stored().inventory.find(i=>i.id==='demo-turkey');assert.equal(turkey.supplierRefs,undefined);assert.equal(turkey.barcode,'12345');
 ids.get('saveThreshold').onclick();assert.equal(k.stored().watchThreshold,20);assert.match(ids.get('thresholdStatus').textContent,/Saved for this workspace/);
});
test('manual saves require a persistently listed workspace even in temporary previews',()=>{
 for(const available of [true,false]){
  const {engine,ids,messages,storage}=setup({storageAvailable:available});engine.openDemo();
  if(available)storage.set('lumen-v3-workspaces','[]');
  const original=JSON.stringify(engine.getInventory()),before=JSON.stringify([...storage]);
  findAction(ids.get('invList'),'Edit','Turkey breast')();ids.get('iPrice').value='60';ids.get('saveInv').onclick();
  assert.match(messages.at(-1),/Could not save changes/);
  assert.equal(JSON.stringify(engine.getInventory()),original);assert.equal(JSON.stringify([...storage]),before);
  assert.equal(ids.get('invForm').classList.contains('hidden'),false);
 }
});

const plain=value=>JSON.parse(JSON.stringify(value));
function fillIngredient(t,name){
 t.ids.get('newInv').onclick();
 t.ids.get('iName').value=name; t.ids.get('iPrice').value='12'; t.ids.get('iQty').value='2'; t.ids.get('iUnit').value='lb'; t.ids.get('iYield').value='100';
}
function fillRecipe(t,name,ingredientName){
 t.ids.get('newMenu').onclick();
 t.ids.get('mName').value=name; t.ids.get('mServings').value='1'; t.ids.get('mExtra').value='0'; t.ids.get('mTarget').value='30'; t.ids.get('mSell').value='8';
 const inventory=t.engine.getInventory();
 selectRecipeLine(t.ids,ingredientName?inventory.find(i=>i.name===ingredientName).id:inventory[0].id);
}
function selectRecipeLine(ids,id){
 const field=index=>ids.get('recipeLines').children[0].children[index].children[1];
 assert.equal(field(0).value,'');
 assert.equal(field(1).value,'');
 assert.equal(ids.get('servingResult').textContent,'—');
 field(0).value=id;field(0).onchange();
 assert.equal(ids.get('servingResult').textContent,'—');
 field(1).value='1';field(1).oninput();
}
function saveFirstEdits(t){
 const id=t.engine.getActive(), key='lumen-v3-'+id;
 const others=JSON.stringify([...t.storage].filter(([k])=>k!==key));
 const before=plain(t.engine.getDB());
 fillIngredient(t,'First synthetic ingredient');
 t.messages.length=0; t.ids.get('saveInv').onclick();
 assert.deepEqual(plain(t.messages),[]);
 assert.equal(t.ids.get('invForm').classList.contains('hidden'),true);
 fillRecipe(t,'First synthetic recipe','First synthetic ingredient');
 t.messages.length=0; t.ids.get('saveMenu').onclick();
 assert.deepEqual(plain(t.messages),[]);
 assert.equal(t.ids.get('menuForm').classList.contains('hidden'),true);
 const saved=JSON.parse(t.storage.get(key));
 assert.equal(saved.inventory.length,before.inventory.length+1);
 assert.equal(saved.inventory.at(-1).name,'First synthetic ingredient');
 assert.equal(saved.menu.length,before.menu.length+1);
 assert.equal(saved.menu.at(-1).name,'First synthetic recipe');
 assert.equal(saved.menu.at(-1).lines[0].ingredient,saved.inventory.at(-1).id);
 assert.deepEqual(plain(t.engine.getDB()),saved);
 assert.equal(JSON.stringify([...t.storage].filter(([k])=>k!==key)),others);
 const reloaded=setup({initialStorage:new Map(t.storage)});
 assert.equal(reloaded.engine.getActive(),id);
 assert.equal(reloaded.engine.getInventory().filter(i=>i.name==='First synthetic ingredient').length,1);
 assert.equal(reloaded.engine.getMenu().filter(m=>m.name==='First synthetic recipe').length,1);
}

test('brand-new user with empty storage saves first manual ingredient and recipe',()=>{
 const t=setup();
 assert.equal(t.engine.getActive(),'default');
 assert.equal(t.storage.has('lumen-v3-default'),false);
 saveFirstEdits(t);
});

test('newly created workspace saves first manual ingredient and recipe without changing other workspaces',()=>{
 const t=setup();
 fillIngredient(t,'Default kitchen ingredient'); t.ids.get('saveInv').onclick();
 const original=t.storage.get('lumen-v3-default');
 t.ids.get('newProfile').onclick();
 assert.match(t.engine.getActive(),/^p-/);
 assert.equal(t.engine.getInventory().length,0);
 saveFirstEdits(t);
 assert.equal(t.storage.get('lumen-v3-default'),original);
});

test('demo workspace saves later manual ingredients and recipes and keeps earlier demo edits',()=>{
 const t=setup();
 t.ids.get('demoProfile').onclick();
 assert.match(t.engine.getActive(),/^demo-/);
 findAction(t.ids.get('invList'),'Edit','Turkey breast')();
 t.ids.get('iPrice').value='55'; t.ids.get('saveInv').onclick();
 findAction(t.ids.get('menuList'),'Edit recipe','Turkey cheddar sandwich')();
 t.ids.get('mSell').value='10'; t.ids.get('saveMenu').onclick();
 assert.deepEqual(plain(t.messages),[]);
 saveFirstEdits(t);
 const key='lumen-v3-'+t.engine.getActive();
 const saved=JSON.parse(t.storage.get(key));
 assert.equal(saved.inventory.find(i=>i.id==='demo-turkey').price,55);
 assert.equal(Number(saved.menu.find(m=>m.id==='demo-sandwich').sell),10);
 assert.equal(t.storage.has('lumen-v3-default'),false);
});

const legacyKitchen=()=>({
 inventory:[
  {id:'turkey',name:'Turkey',price:48,qty:10,unit:'lb',yield:80},
  {id:'cheese',name:'Cheese',price:42,qty:10,unit:'lb',yield:100,barcode:'00999'},
  {id:'ham',name:'Ham',price:30,qty:10,unit:'lb',yield:100,barcode:'00999'}
 ],
 menu:[{id:'old-sandwich',name:'Sandwich',servings:1,extra:0,target:30,sell:6,lines:[{ingredient:'turkey',quantity:4,unit:'oz'}]}]
});
const legacyCases=[
 ['pre-workspace data under lumen-v3',()=>new Map([['lumen-v3',JSON.stringify(legacyKitchen())]]),'default'],
 ['default workspace without an active-workspace key',()=>new Map([
  ['lumen-v3-workspaces',JSON.stringify([{id:'default',name:'My Kitchen'}])],
  ['lumen-v3-default',JSON.stringify(legacyKitchen())]
 ]),'default'],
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
  const storage=initial(), t=setup({initialStorage:storage}), key='lumen-v3-'+id;
  assert.equal(t.engine.getActive(),id);
  assert.equal(t.engine.getInventory().length,3);
  const others=JSON.stringify([...storage].filter(([k])=>k!==key));
  const before=JSON.stringify([...storage]), memory=JSON.stringify(t.engine.getDB());
  findAction(t.ids.get('invList'),'Edit','Turkey')();
  t.ids.get('iPrice').value='52';
  const realSet=t.localStorage.setItem;
  t.localStorage.setItem=(k,v)=>{if(k===key)throw Error('simulated quota exceeded');return realSet(k,v);};
  t.ids.get('saveInv').onclick();
  assert.match(t.messages.at(-1),/Could not save changes.*No changes were applied/);
  assert.equal(JSON.stringify([...storage]),before);
  assert.equal(JSON.stringify(t.engine.getDB()),memory);
  assert.equal(t.ids.get('iPrice').value,'52');
  assert.equal(t.ids.get('invForm').classList.contains('hidden'),false);
  t.localStorage.setItem=realSet; t.messages.length=0; t.ids.get('saveInv').onclick();
  assert.deepEqual(plain(t.messages),[]);
  let saved=JSON.parse(storage.get(key));
  assert.deepEqual(saved.inventory[0].priceHistory.map(h=>[h.source,h.price]),[['baseline',48],['manual',52]]);
  assert.deepEqual(saved.inventory.slice(1),legacyKitchen().inventory.slice(1));
  assert.deepEqual(saved.menu,legacyKitchen().menu);

  findAction(t.ids.get('invList'),'Edit','Cheese')();
  t.ids.get('iName').value='Cheddar'; t.ids.get('saveInv').onclick();
  findAction(t.ids.get('menuList'),'Edit recipe','Sandwich')();
  t.ids.get('mSell').value='7'; t.ids.get('saveMenu').onclick();
  assert.deepEqual(plain(t.messages),[]);
  saved=JSON.parse(storage.get(key));
  assert.equal(saved.inventory[1].name,'Cheddar');
  assert.equal(saved.inventory[1].barcode,'00999');
  assert.equal(Number(saved.menu[0].sell),7);
  assert.equal(JSON.stringify([...storage].filter(([k])=>k!==key)),others);
  saveFirstEdits(t);
 });
}

test('preview-only mode refuses barcode, threshold, deletion and duplication without claiming success',()=>{
 const t=setup({storageAvailable:false});
 t.engine.openDemo();
 const before=JSON.stringify(t.engine.getDB());
 const stored=JSON.stringify([...t.storage]);
 t.engine.setField('barcodeInput','00123'); t.engine.setField('barcodeIngredient','demo-roll');
 t.messages.length=0; t.ids.get('linkBarcode').onclick();
 assert.match(t.messages.at(-1),/Could not save changes.*No changes were applied/);
 assert.match(t.ids.get('scanMessage').textContent,/Could not save changes/);
 assert.doesNotMatch(t.ids.get('scanMessage').textContent,/linked and saved/);
 assert.equal(t.ids.get('barcodeInput').value,'00123');
 assert.equal(JSON.stringify(t.engine.getDB()),before);

 t.engine.setField('watchThreshold','25');
 t.messages.length=0; t.ids.get('saveThreshold').onclick();
 assert.match(t.messages.at(-1),/Could not save changes/);
 assert.match(t.ids.get('thresholdStatus').textContent,/Could not save/);
 assert.doesNotMatch(t.ids.get('thresholdStatus').textContent,/Saved for this workspace/);
 assert.equal(t.ids.get('watchThreshold').value,'25');
 assert.equal(t.engine.getThreshold(),undefined);
 assert.equal(JSON.stringify(t.engine.getDB()),before);

 findAction(t.ids.get('invList'),'Delete','Cheddar cheese')();
 assert.equal(JSON.stringify(t.engine.getDB()),before);
 findAction(t.ids.get('menuList'),'Duplicate','Turkey cheddar sandwich')();
 assert.equal(t.engine.getMenu().length,1);
 assert.equal(JSON.stringify([...t.storage]),stored);
});

test('invoice file validation accepts multiple iPhone photos and bounded image batches before OCR',()=>{
 const context=vm.createContext({window:{},document:{},URL});
 vm.runInContext(readFileSync(join(__dirname,'..','invoice-extract.js'),'utf8'),context);
 const check=context.window.InvoiceExtract.validateSelection,MB=1024*1024;
 const first={name:'IMG_1001.HEIC',type:'image/heic',size:8*MB},second={name:'IMG_1002.HEIF',type:'',size:18*MB};
 assert.equal(check([first,second]).length,2);
 assert.equal(check({name:'page.jpg',type:'image/jpeg',size:24*MB}).length,1);
 assert.throws(()=>check({name:'invoice.pdf',type:'application/pdf',size:MB}),/Choose JPEG/);
 assert.throws(()=>check([first,{name:'invoice.pdf',type:'application/pdf',size:MB}]),/Choose JPEG/);
 assert.throws(()=>check(Array(6).fill(first)),/up to 5 photos/);
 assert.throws(()=>check([{...first,size:24*MB+1}]),/under 24 MB/);
 assert.throws(()=>check([{...second,size:21*MB},{...second,size:21*MB},{...second,size:21*MB}]),/60 MB/);
 assert.throws(()=>check({name:'wrong.txt',type:'text/plain',size:25}),/Choose JPEG/);
 assert.throws(()=>check({...first,size:0}),/empty file/);
});

test('multi-photo extractor opens each file in order, reuses one worker, and does not return a partial result if a later photo fails',async()=>{
 const calls=[],canvas=()=>({width:0,height:0,getContext:()=>({fillRect(){},drawImage(bitmap){calls.push('draw '+bitmap.name)}})});
 const context=vm.createContext({URL,DOMException,window:{Tesseract:{createWorker:async()=>{calls.push('worker');return {
  recognize:async()=>({data:{text:'page '+calls.filter(c=>c.startsWith('draw')).length}}),
  terminate:async()=>{calls.push('terminate')}
 }}}},document:{baseURI:'https://example.test/',createElement:()=>canvas()},createImageBitmap:async f=>{
  if(f.bad)throw Error('decode failed');return {name:f.name,width:400,height:300,close:()=>calls.push('close '+f.name)}
 },Image:class{set src(v){this.onerror()}},});
 vm.runInContext(readFileSync(join(__dirname,'..','invoice-extract.js'),'utf8'),context);
 const extract=context.window.InvoiceExtract.extract;
 const first=new Blob(['x'],{type:'image/jpeg'}),second=new Blob(['y'],{type:'image/heic'});
 Object.assign(first,{name:'01.jpg'});Object.assign(second,{name:'02.heic'});
 const progress=[],result=await extract([first,second],{onProgress:m=>progress.push(m)});
 assert.equal(result.text,'page 1\n\npage 2');assert.equal(result.pages,2);
 assert.deepEqual(calls,['draw 01.jpg','close 01.jpg','worker','draw 02.heic','close 02.heic','terminate']);
 assert.ok(progress.includes('Opening photo 2 of 2…'));
 calls.length=0;second.bad=true;
 await assert.rejects(extract([first,second]),/Photo 2 of 2: This browser cannot open this HEIC\/HEIF photo/);
 assert.equal(calls.at(-1),'terminate');
});

test('successive photos wait for Submit and discard stale or cancelled results',async()=>{
 const {context,ids,engine}=setup();
 const scans=[];
 Object.assign(context,{AbortController,URL:{createObjectURL:()=> 'blob:test',revokeObjectURL(){}},
  InvoiceExtract:{validateSelection(){},verifySelection:async f=>f,extract(files,{signal}){
   return new Promise(resolve=>scans.push({files,signal,resolve}));
  }}});
 const camera=ids.get('invoicePhoto');
 camera.files=[];await camera.onchange();assert.equal(scans.length,0);
 camera.files=[{name:'photo.jpg',type:'image/jpeg'}];
 await camera.onchange();await Promise.resolve();assert.equal(scans.length,0);
 const first=ids.get('extractInvoice').onclick();
 assert.equal(scans[0].files[0].name,'photo.jpg');
 camera.files=[{name:'second.jpg',type:'image/jpeg'}];
 await camera.onchange();await Promise.resolve();const second=ids.get('extractInvoice').onclick();
 assert.equal(scans[0].signal.aborted,true);
 assert.equal(scans[1].files.length,2);
 assert.equal(scans[1].files[1].name,'second.jpg');
 const result={method:'test',pages:1,text:'Cheese 10 lb 42.00'};
 scans[1].resolve(result);await second;
 scans[0].resolve({...result,text:'Turkey 10 lb 48.00'});await first;
 assert.equal(ids.get('extractedText').value,result.text);
 assert.equal(ids.get('invoiceDrafts').children.length,1);
 assert.equal(ids.get('stageInvoice').disabled,true);
 await camera.onchange();await Promise.resolve();const third=ids.get('extractInvoice').onclick();ids.get('clearInvoice').onclick();
 assert.equal(scans[2].signal.aborted,true);
 scans[2].resolve(result);await third;
 assert.equal(ids.get('extractedText').value,'');
 assert.equal(engine.getInventory().length,0);
});

test('distributor table uses verified rightmost prices and keeps retail, fees and totals out',()=>{
 const report=InvoiceCore.suggestions([
  'UPC Item No. Qty Unit Pack Size Description Unit Retail GP% Unit Price Extended Price',
  '000000000101 555001 3 EA 1 17.97 SAMPLE APPLES 5.99 40.0 3.50 10.50',
  '000000000102 555002 2 CS 15 20.00 SAMPLE ROOTS 15 LB 2.33 15.1 10.75 $ 21.50',
  '000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50',
  '000000000104 555004 3 EA 1 17.97 SAMPLE BANANAS 5.99 40.0 3.50 10.58',
  '000000000105 555005 1 CS 1 .00 FUEL CHARGE 12.50 12.50',
  '4.5 LB SAMPLE CHEESE 3.00 13.50',
  'TOTALS FOR: 13 DAIRY 180.50','Total Non-Taxable 200.99 250.99',
  'Final Totals 200.99 250.99 50.00 19.92'
 ].join('\n'));
 assert.deepEqual(report.rows.map(r=>[r.name,r.qty,r.unit,r.price,r.approved]),[
  ['SAMPLE APPLES',3,'each',10.5,false],['SAMPLE ROOTS 15 LB',30,'lb',21.5,false],
  ['SAMPLE PEARS','','',21.5,false],['SAMPLE CHEESE',4.5,'lb',13.5,false]
 ]);
 assert.equal(InvoiceCore.valid(report.rows[2]),false);
 assert.equal(report.rows[2].printedRate,10.75);
});


test('positioned PDF text runs are assembled into visual rows', () => {
 assert.equal(typeof InvoiceCore.pdfLines,'function');
 assert.equal(InvoiceCore.pdfLines([
  {str:'48.00',transform:[1,0,0,1,300,700],width:30},
  {str:'Turkey breast',transform:[1,0,0,1,40,700.5],width:90},
  {str:'10 lb',transform:[1,0,0,1,200,700],width:28},
  {str:'SUBTOTAL 48.00',transform:[1,0,0,1,40,660],width:80},
  {str:'  ',transform:[1,0,0,1,10,600],width:5}
 ]),'Turkey breast 10 lb 48.00\nSUBTOTAL 48.00');
});

test('desktop document import validates PDF and CSV files with honest errors',()=>{
 const context=vm.createContext({window:{},document:{},URL});
 vm.runInContext(readFileSync(join(__dirname,'..','invoice-extract.js'),'utf8'),context);
 const check=context.window.InvoiceExtract.validateDocument,MB=1024*1024;
 assert.equal(typeof check,'function');
 assert.equal(check({name:'invoice.pdf',type:'application/pdf',size:MB}),'pdf');
 assert.equal(check({name:'supplier.CSV',type:'',size:200}),'csv');
 assert.equal(check({name:'supplier.csv',type:'application/vnd.ms-excel',size:200}),'csv');
 assert.throws(()=>check({name:'empty.pdf',type:'application/pdf',size:0}),/empty/);
 assert.throws(()=>check({name:'empty.csv',type:'text/csv',size:0}),/empty/);
 assert.throws(()=>check({name:'invoice.pdf',type:'application/pdf',size:12*MB+1}),/under 12 MB/);
 assert.throws(()=>check({name:'big.csv',type:'text/csv',size:500001}),/under 500 KB/);
 assert.throws(()=>check({name:'photo.png',type:'image/png',size:100}),/not a PDF or CSV/);
 assert.throws(()=>check(null),/Choose/);
 // Photo selection still rejects PDFs.
 assert.throws(()=>context.window.InvoiceExtract.validateSelection({name:'invoice.pdf',type:'application/pdf',size:MB}),/Choose JPEG/);
});

test('fuel, energy and delivery surcharges are not read as ingredients on any text parser path',()=>{
 const charges=[
  'Fuel surcharge 1 each 3.50','FUEL SURCHG 1 each 3.50','Fuel Chg 1 each 3.50','Fuel Chg 3.50',
  'Delivery/fuel fee 1 each 5.00','Energy surcharge 1 each 2.00','Surcharge - fuel 1 each 3.50',
  'Fuel Surcharge 2 cases 1 each 3.00 6.00','Fuel surcharge 1 ea 3.50 3.50','SKU FUEL-1 | Fuel surcharge 1 each 3.50',
  'FUEL SURCHARGE: 3.50','Delivery fee 1 each 4.00','Energy charge 1 each 2.25'
 ];
 for(const line of charges){
  const r=InvoiceCore.suggestions('Turkey breast 10 lb 48.00\n'+line+'\nSUBTOTAL 48.00');
  assert.deepEqual(r.rows.map(x=>x.name),['Turkey breast'],line);
 }
 // Distributor table path already excluded fuel charges; keep it that way.
 const table=InvoiceCore.suggestions('000000000101 555001 3 EA 1 17.97 SAMPLE APPLES 5.99 40.0 3.50 10.50\n000000000105 555005 1 EA 1 .00 FUEL SURCHARGE 12.50 12.50');
 assert.deepEqual(table.rows.map(x=>x.name),['SAMPLE APPLES']);
});

test('real ingredients whose names loosely contain fuel, energy, delivery or charge words are kept',()=>{
 const keep=['Fuel 1 gal 3.50','Sterno fuel 24 each 36.00','Energy drink 12 each 18.00','Energy bars 6 each 9.00',
  'Delivery bags 100 each 12.00','Fuel pellets 1 lb 5.00','Coffee 2 lb 20.00','Charge card sleeves 1 each 2.00'];
 for(const line of keep){
  const r=InvoiceCore.suggestions(line);
  assert.equal(r.rows.length,1,line);
 }
});

test('supplier CSV rows that are fuel or delivery surcharges are left out, other rows kept',()=>{
 const {engine}=setup();
 const rows=engine.parsedCSV('name,price,quantity,unit\nTurkey breast,48,10,lb\nFuel surcharge,3.50,1,each\nFUEL SURCHG,3.50,1,each\nDelivery/fuel fee,5,1,each\nSterno fuel,36,24,each\nEnergy drink,18,12,each\n');
 assert.equal(rows.map(r=>r.name).join('|'),'Turkey breast|Sterno fuel|Energy drink');
});

test('P0 adversarial processing boundary: direct calls with null, [], fake File, zero-byte, oversized, renamed .jpg and truncated JPEG reject cleanly',async()=>{
 const context=vm.createContext({
  URL,DOMException,
  window:{},
  document:{baseURI:'https://example.test/',createElement:()=>({width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}})})},
  createImageBitmap:async f=>{
   const bytes=new Uint8Array(await f.arrayBuffer());
   if(bytes.length>=2&&bytes[0]===0xff&&bytes[1]===0xd8)return {width:100,height:100,close(){}};
   throw Error('not an image');
  },
  Image:class{set src(v){this.onerror();}}
 });
 vm.runInContext(readFileSync(join(__dirname,'..','invoice-extract.js'),'utf8'),context);
 const {validateSelection,verifySelection,extract,verifyPdfHeader,extractPdf}=context.window.InvoiceExtract;
 assert.throws(()=>validateSelection(null),/Choose invoice photos first/);
 assert.throws(()=>validateSelection([null]),/invalid file/i);
 assert.throws(()=>validateSelection([{name:'a.jpg',type:'image/jpeg',size:NaN}]),/empty file/i);
 const fakeFile={name:'fake.jpg',type:'image/jpeg',size:256};
 const zeroJpg=new Blob([],{type:'image/jpeg'});Object.assign(zeroJpg,{name:'empty.jpg'});
 const renamedTxt=new Blob(['<html>not an image</html>'],{type:'image/jpeg'});Object.assign(renamedTxt,{name:'invoice.jpg'});
 const truncatedJpeg=new Blob([new Uint8Array([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00])],{type:'image/jpeg'});Object.assign(truncatedJpeg,{name:'truncated.jpg'});
 const completeJpeg=new Blob([new Uint8Array([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0xff,0xd9])],{type:'image/jpeg'});Object.assign(completeJpeg,{name:'complete.jpg'});
 const oversizedPhoto={name:'huge.jpg',type:'image/jpeg',size:25*1024*1024,slice(){return this;},arrayBuffer:async()=>new ArrayBuffer(0)};
 assert.equal((await verifySelection([completeJpeg])).length,1);
 for(const fn of [verifySelection,extract]){
  await assert.rejects(fn(null),/Choose invoice photos first/);
  await assert.rejects(fn([]),/Choose invoice photos first/);
  await assert.rejects(fn([fakeFile]),/invalid or unreadable file/i);
  await assert.rejects(fn([zeroJpg]),/empty file/i);
  await assert.rejects(fn([renamedTxt]),/Unsupported or unreadable image/i);
  await assert.rejects(fn([truncatedJpeg]),/Truncated or incomplete JPEG/i);
  await assert.rejects(fn([oversizedPhoto]),/under 24 MB/i);
 }
 // Item 4: header-only PDF check explicitly distinguishes "looks like a PDF" from confirmed readability.
 const headerOnlyPdf=new Blob(['%PDF-1.4\ngarbage'],{type:'application/pdf'});Object.assign(headerOnlyPdf,{name:'header-only.pdf'});
 const headerCheck=await verifyPdfHeader(headerOnlyPdf);
 assert.equal(headerCheck.headerValid,true);
 assert.equal(headerCheck.confirmedReadable,false);
 assert.match(headerCheck.status,/Looks like a PDF/i);
 const notPdf=new Blob(['not a pdf'],{type:'application/pdf'});Object.assign(notPdf,{name:'fake.pdf'});
 await assert.rejects(verifyPdfHeader(notPdf),/not a readable PDF/i);
 await assert.rejects(extractPdf(null),/Choose a PDF or CSV file first/i);
 await assert.rejects(extractPdf({name:'fake.pdf',type:'application/pdf',size:100}),/invalid or unreadable file/i);
});

test('Item 7 multi-line invoice extraction verifies name, qty, unit, unit price, extended total and flags uncertain values instead of guessing',()=>{
 const invoiceText=[
  'SYNTHETIC DISTRIBUTOR INVOICE',
  'Turkey breast 10 lb 4.80 48.00',
  'SKU CHED-10 | Cheddar cheese 2 cases 2 x 5 lb 21.00 42.00',
  '000000000101 555001 4 LB 1 6.00 SAMPLE BEEF 4.00 20.0 3.50 14.00',
  '000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50',
  '000000000104 555004 3 BA 1 4.00 SAMPLE HERBS 2.00 10.0 2.50 7.50',
  'Bad math bacon 10 lb 5.00 99.00',
  'Fuel surcharge 1 each 4.50',
  'SUBTOTAL 133.00'
 ].join('\n');
 const res=InvoiceCore.suggestions(invoiceText);
 // 5 parsed lines (bad-math skipped, fuel surcharge excluded)
 assert.equal(res.rows.length,5);
 assert.equal(res.skippedCount,1);
 assert.match(res.skipped[0],/Bad math bacon/);
 // Line 1: standard unit price * qty = extended total
 assert.equal(res.rows[0].name,'Turkey breast');
 assert.equal(res.rows[0].qty,10);
 assert.equal(res.rows[0].unit,'lb');
 assert.equal(res.rows[0].price,48);
 assert.equal(res.rows[0].approved,false);
 // Line 2: explicit pack conversion with SKU & warning
 assert.equal(res.rows[1].name,'Cheddar cheese');
 assert.equal(res.rows[1].sku,'CHED-10');
 assert.equal(res.rows[1].qty,20);
 assert.equal(res.rows[1].unit,'lb');
 assert.equal(res.rows[1].price,42);
 assert.match(res.rows[1].warning,/Explicit pack conversion/);
 // Line 3: distributor table with unit price (printedRate) and extended total
 assert.equal(res.rows[2].name,'SAMPLE BEEF');
 assert.equal(res.rows[2].qty,4);
 assert.equal(res.rows[2].unit,'lb');
 assert.equal(res.rows[2].printedRate,3.5);
 assert.equal(res.rows[2].price,14);
 // Line 4: case without clear size -> qty & unit left blank and flagged, never guessed
 assert.equal(res.rows[3].name,'SAMPLE PEARS');
 assert.equal(res.rows[3].qty,'');
 assert.equal(res.rows[3].unit,'');
 assert.equal(res.rows[3].printedRate,10.75);
 assert.equal(res.rows[3].price,21.5);
 assert.match(res.rows[3].warning,/case\(s\).*enter total weight or count and unit/i);
 // Line 5: uncertain unit BA -> unit left blank and flagged, never guessed
 assert.equal(res.rows[4].name,'SAMPLE HERBS');
 assert.equal(res.rows[4].qty,3);
 assert.equal(res.rows[4].unit,'');
 assert.equal(res.rows[4].printedRate,2.5);
 assert.equal(res.rows[4].price,7.5);
 assert.match(res.rows[4].warning,/Unit unclear/i);
});


test('distributor table rows handle trailing border artifacts, noisy OCR, misread units, and dual qty columns without inventing values',()=>{
 const noisy=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50 I',
  '000000001002 401002 2 CS 15 35.00 VALLEY RUSSET POTATO 15 LB 2.33 38.6 10.75 21.50 B',
  '000000001003 401003 2 CS 12 27.96 MEADOW BARTLETT PEARS 2.33 23.1 10.75 21.50 Bh',
  '000000001004 401004 4 E4 1 23.96 HARBOR SWEET ONIONS 5.99 37.4 3.75 15.00 Bb',
  '000000001005 401005 5 LB 1 34.95 CRESTVIEW CHEDDAR BLOCK 6.99 39.9 4.20 21.00 x',
  '401006 2 2 CS 24 CT OAKRIDGE BRIOCHE ROLLS 24 CT 1.99 24.6 18.00 36.00 T',
  '000000009001 900001 1 EA 1 .00 FUEL SURCHARGE .00 .0 8.50 8.50 Bh',
  '000000009002 900002 1 EA 1 .00 DELIVERY FEE .00 .0 6.00 6.00 J',
  'PROMO ALLOWANCE -5.00',
  'SUBTOTAL 125.00',
  'TOTALS FOR: 11 PRODUCE & DAIRY 125.00',
  'Final Totals 134.50 134.50 25.00 18.59'
 ].join('\n');
 const x=InvoiceCore.suggestions(noisy);
 assert.equal(x.rows.length,6);
 assert.deepEqual(x.rows.map(r=>[r.name,r.qty,r.unit,r.price,r.printedRate]),[
  ['NORTHVALE ROMAINE HEARTS',3,'each',10.5,3.5],
  ['VALLEY RUSSET POTATO 15 LB',30,'lb',21.5,10.75],
  ['MEADOW BARTLETT PEARS','','',21.5,10.75],
  ['HARBOR SWEET ONIONS',4,'',15,3.75],
  ['CRESTVIEW CHEDDAR BLOCK',5,'lb',21,4.2],
  ['OAKRIDGE BRIOCHE ROLLS 24 CT',48,'each',36,18],
 ]);
 assert.equal(x.unresolved.length,0);
 assert.ok(x.rows.every(r=>r.approved===false));
});

test('unresolved product lines surface for review with source text and blank uncertain fields while excluding fees and summary rows',()=>{
 const text=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 3 EA 1 17.97 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20',
  '000000001003 401003 ? ?? 1 12.00 RIVERBEND OLIVE OIL 5.49 27.1 24.00',
  '000000009001 900001 1 EA 1 .00 FUEL SURCHARGE .00 .0 8.50 8.50',
  'ALLOWANCE -5.00',
  'SUBTOTAL 53.70',
  'Total Non-Taxable 53.70 53.70'
 ].join('\n');
 const x=InvoiceCore.suggestions(text);
 assert.equal(x.rows.length,1);
 assert.equal(x.rows[0].name,'NORTHVALE ROMAINE HEARTS');
 assert.equal(x.unresolved.length,2);
 for(const u of x.unresolved){
  assert.equal(u.approved,false);
  assert.equal(u.needsReview,true);
  assert.equal(u.qty,'');
  assert.equal(u.unit,'');
  assert.equal(u.price,'');
  assert.ok(u.source.length>0);
  assert.ok(u.warning.length>0);
 }
 assert.match(x.unresolved[0].source,/SUNRIDGE ROMA TOMATOES/);
 assert.match(x.unresolved[1].source,/RIVERBEND OLIVE OIL/);
});

test('duplicate product rows across overlapping pages or passes are deduplicated once, preferring validated rows',()=>{
 const text=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50 I',
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 3 EA 1 17.97 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20',
  '000000001002 401002 6 EA 1 29.94 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20'
 ].join('\n');
 const x=InvoiceCore.suggestions(text);
 assert.equal(x.rows.length,2);
 assert.equal(x.unresolved.length,0);
 assert.deepEqual(x.rows.map(r=>[r.name,r.qty,r.price]),[
  ['NORTHVALE ROMAINE HEARTS',3,10.5],
  ['SUNRIDGE ROMA TOMATOES',6,19.2]
 ]);
});


test('distinct purchases sharing a name or total are never silently dropped, including distinct UPC codes',()=>{
 const sameNameDiffTerms=InvoiceCore.suggestions('1 EA Green Tea 2.00 2.00\n2 EA Green Tea 1.00 2.00');
 assert.equal(sameNameDiffTerms.rows.length,2);
 assert.deepEqual(sameNameDiffTerms.rows.map(r=>[r.name,r.qty,r.printedRate,r.price]),[
  ['Green Tea',1,2,2],
  ['Green Tea',2,1,2]
 ]);
 assert.equal(sameNameDiffTerms.rows.reduce((s,r)=>s+r.price,0),4);

 const distinctCodes=InvoiceCore.suggestions([
  '000000001001 401001 1 EA 1 5.99 GREEN TEA 5.99 40.0 2.00 2.00',
  '000000001002 401002 1 EA 1 5.99 GREEN TEA 5.99 40.0 2.00 2.00'
 ].join('\n'));
 assert.equal(distinctCodes.rows.length,2);
 assert.equal(distinctCodes.rows.reduce((s,r)=>s+r.price,0),4);
});

test('exact-cent verification applies consistently to name-first and pack branches; mismatches route to review with blank fields',()=>{
 const nameFirst=InvoiceCore.suggestions('Mint 2 each 1.00 2.02');
 assert.equal(nameFirst.rows.length,0);
 assert.equal(nameFirst.unresolved.length,1);
 assert.equal(nameFirst.unresolved[0].qty,'');
 assert.equal(nameFirst.unresolved[0].unit,'');
 assert.equal(nameFirst.unresolved[0].price,'');
 assert.equal(nameFirst.unresolved[0].approved,false);
 assert.equal(nameFirst.unresolved[0].needsReview,true);
 assert.match(nameFirst.unresolved[0].warning,/does not match|verified|total/i);

 const packMismatch=InvoiceCore.suggestions('Turkey breast 2 cases 2 x 5 lb 10.00 20.02');
 assert.equal(packMismatch.rows.length,0);
 assert.equal(packMismatch.unresolved.length,1);
 assert.equal(packMismatch.unresolved[0].qty,'');
 assert.equal(packMismatch.unresolved[0].price,'');
});

test('garbled symbol-heavy non-product OCR lines are excluded from Needs review',()=>{
 const garbled=[
  'Ce re EO cee eee CE Ec CN 10.50',
  '||| === ### --- 12.00',
  'a b c d e 4.99',
  '000000001008 401008 3 EA 1 29.94 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20'
 ].join('\n');
 const x=InvoiceCore.suggestions(garbled);
 assert.equal(x.rows.length,0);
 assert.equal(x.unresolved.length,1);
 assert.match(x.unresolved[0].name,/SUNRIDGE ROMA TOMATOES/);
});

test('OCR pass reconciliation prefers verified readings over unresolved ones, preserves separate purchases sharing a name, and flags conflicts',()=>{
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const {reconcilePasses}=extBox.window.InvoiceExtract;
 assert.equal(typeof reconcilePasses,'function');

 // 1. Damaged primary reading + valid secondary reading -> verified reading wins
 const pass1=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 3 EA 1 29.94 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20'
 ].join('\n');
 const pass2=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 6 EA 1 29.94 SUNRIDGE ROMA TOMATOES 4.99 35.9 3.20 19.20'
 ].join('\n');
 const merged1=InvoiceCore.suggestions(reconcilePasses(pass1,pass2,InvoiceCore));
 assert.equal(merged1.rows.length,2);
 assert.equal(merged1.unresolved.length,0);
 assert.deepEqual(merged1.rows.map(r=>[r.name,r.qty,r.price]),[
  ['NORTHVALE ROMAINE HEARTS',3,10.5],
  ['SUNRIDGE ROMA TOMATOES',6,19.2]
 ]);

 // 2. Separate purchases sharing a name survive reconciliation intact
 const sep='1 EA Green Tea 2.00 2.00\n2 EA Green Tea 1.00 2.00';
 const merged2=InvoiceCore.suggestions(reconcilePasses(sep,sep,InvoiceCore));
 assert.equal(merged2.rows.length,2);
 assert.equal(merged2.rows.reduce((s,r)=>s+r.price,0),4);

 // 3. Conflicting verified readings for the same product code are flagged, never silently dropped
 const conf1='000000001005 401005 5 LB 1 34.95 CRESTVIEW CHEDDAR BLOCK 6.99 39.9 4.20 21.00';
 const conf2='000000001005 401005 4 LB 1 34.95 CRESTVIEW CHEDDAR BLOCK 6.99 39.9 4.20 16.80';
 const merged3=InvoiceCore.suggestions(reconcilePasses(conf1,conf2,InvoiceCore));
 assert.ok(merged3.rows.length===0&&merged3.unresolved.length>=1||merged3.rows.some(r=>/conflict|verify/i.test(r.warning)));
});


test('reconcilePasses never collapses distinct non-empty product codes across passes in either order',()=>{
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const {reconcilePasses}=extBox.window.InvoiceExtract;

 const a='111111111111 123456 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00';
 const b='222222222222 234567 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00';
 for(const [r1,r2] of [[a,b],[b,a]]){
  const parsed=InvoiceCore.suggestions(reconcilePasses(r1,r2,InvoiceCore));
  assert.equal(parsed.rows.length,2,'expected 2 distinct rows, got '+parsed.rows.length);
  assert.equal(parsed.rows.reduce((s,x)=>s+x.price,0),4);
 }

 // Identical IDs agree -> deduplicated to 1
 const sameId=InvoiceCore.suggestions(reconcilePasses(a,a,InvoiceCore));
 assert.equal(sameId.rows.length,1);

 // One side has an ID and the other has a missing/damaged ID -> keep both and flag uncertain identity
 const noId='1 EA Green Tea 2.00 2.00';
 for(const [r1,r2] of [[a,noId],[noId,a]]){
  const parsed=InvoiceCore.suggestions(reconcilePasses(r1,r2,InvoiceCore));
  assert.equal(parsed.rows.length,2);
  assert.ok(parsed.rows.every(r=>/uncertain identity|possible duplicate/i.test(r.warning)));
 }
});

test('plausible damaged product lines survive reconcilePasses into corrections with blank fields while headers and fees stay excluded',()=>{
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const {reconcilePasses}=extBox.window.InvoiceExtract;

 const pass1=[
  'UPC Item No. Qty Unit Description Unit Price Extended Price',
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '0000000010?? 401002 2 C$ 15 35.00 VALLEY RUSSET POTATO 15 LB 2.33 38.6 10.75 21.5',
  '000000001004 401004 4 ?? 1 23.96 HARBOR SWEET ONIONS 5.99 37.4 3.75 15 00',
  '000000009001 900001 1 EA 1 .00 FUEL SURCHARGE .00 .0 8.50 8.50',
  'Ce re EO cee eee CE Ec 10.5',
  'SUBTOTAL 47.00'
 ].join('\n');
 const pass2=[
  '000000001001 401001 3 EA 1 17.97 NORTHVALE ROMAINE HEARTS 5.99 40.0 3.50 10.50',
  '000000001002 401002 2 CS 15 35.00 VALLEY RUSSET POTATO 15 LB 2.33 38.6 10.75 21.50',
  '000000001004 401004 4 ?? 1 23.96 HARBOR SWEET ONIONS 5.99 37.4 3.75 15.0',
  'DELIVERY FEE 6.00',
  'SUBTOTAL 47.00'
 ].join('\n');

 const merged=InvoiceCore.suggestions(reconcilePasses(pass1,pass2,InvoiceCore));
 // Romaine + Potato verified (Potato fixed in pass2 so it must NOT duplicate in corrections)
 assert.equal(merged.rows.length,2);
 assert.deepEqual(merged.rows.map(r=>r.name),['NORTHVALE ROMAINE HEARTS','VALLEY RUSSET POTATO 15 LB']);
 // Harbor Sweet Onions stays in corrections once (with blank uncertain fields & original source text)
 assert.equal(merged.corrections.length,1);
 assert.match(merged.corrections[0].source,/HARBOR SWEET ONIONS/);
 assert.equal(merged.corrections[0].qty,'');
 assert.equal(merged.corrections[0].unit,'');
 assert.equal(merged.corrections[0].price,'');
 assert.equal(merged.corrections[0].approved,false);
 assert.equal(merged.corrections[0].needsCorrection,true);
 // Zero headers, fees, or gibberish in rows, unresolved, or corrections
 const allText=[...merged.rows,...merged.unresolved,...merged.corrections].map(x=>x.name+' '+x.source).join(' | ');
 assert.ok(!/FUEL SURCHARGE|DELIVERY FEE|UPC Item No|Ce re EO/i.test(allText),allText);
});

test('one selection checks complete rows only and saving leaves incomplete items intact',()=>{
 const {ids,engine}=setup();
 ids.get('extractedText').value='Mint 2 each 1.00 2.02\nCoffee 3 lb 3.00 9.00\nRice 2 lb 3.00 6.00';
 ids.get('suggestInvoice').onclick();
 assert.equal(ids.get('stageInvoice').disabled,true);
 ids.get('selectComplete').onclick();
 assert.equal(ids.get('quickSave').disabled,false);
 assert.equal(engine.getInventory().length,0);
 ids.get('stageInvoice').onclick();
 assert.deepEqual(Array.from(engine.getInventory(),r=>r.name),['Coffee','Rice']);
 assert.equal(ids.get('needsReviewList').children.length,1);
 assert.equal(ids.get('quickSave').disabled,true);
});

test('department totals stay out, damaged pricing stays blank and case count is only an option',()=>{
 const r=InvoiceCore.suggestions([
  'Final Totale 20.00 30.00 50.00',
  '42 PRODUCE 20.00 25.00 5.00 20.0 4',
  '111111111111 123456 1 CS 12 48.00 GREEN TEA 12CT 4.00 35.3 30.00 . ‘e',
  '222222222222 123457 2 CS 12 48.00 WATER BOTTLES 4.00 35.3 15.00 30.00'
 ].join('\n'));
 assert.equal(r.unresolved.length,1);assert.equal(r.unresolved[0].price,'');
 assert.equal(r.corrections.length,0);assert.equal(r.rows.length,1);
 assert.equal(r.rows[0].caseCountOption,24);
 assert.equal(r.rows[0].qty,'');assert.equal(r.rows[0].unit,'');
});

test('product names that merely contain summary words stay, while real summary and deposit lines do not',()=>{
 const kept=[
  'Total Greek Yogurt 2 each 3.50 7.00',
  'Balance Bar 6 each 2.00 12.00',
  'Credit River Cheese 1 lb 8.00 8.00',
  '000000000201 555201 2 EA 1 8.00 TOTAL GREEK YOGURT 4.00 20.0 3.50 7.00',
  '000000000401 555401 1 EA 1 3.50 STERNO FUEL 3.50 0.0 3.50 3.50'
 ];
 for(const line of kept){
  const r=InvoiceCore.suggestions(line+'\nTotal Non-Taxable 99.00 99.00\nSUBTOTAL 99.00');
  assert.equal(r.rows.length,1,line);
  assert.match(r.rows[0].name,/yogurt|balance bar|credit river|sterno fuel/i);
 }
 const dropped=InvoiceCore.suggestions('Bottle deposit 1 each 1.20\nFuel surcharge 1 each 3.50\nTOTAL 4.70\nBalance due 4.70');
 assert.equal(dropped.rows.length,0);
 assert.equal(dropped.unresolved.length,0);
 assert.equal(dropped.corrections.length,0);
});

test('similar names are not the same product: whole milk does not absorb whole milk 2%',()=>{
 const text=[
  'Whole milk 1 gal 4.00 4.00',
  'WHOLE MILK 2% 1 gal 4.50 4.5'
 ].join('\n');
 const parsed=InvoiceCore.suggestions(text);
 assert.equal(parsed.rows.length,1);
 assert.equal(InvoiceCore.identityKey(parsed.rows[0].name),'whole milk');
 const kept=[...parsed.unresolved,...parsed.corrections];
 assert.equal(kept.length,1);
 assert.match(kept[0].name,/2%/);
 assert.equal(InvoiceCore.sameProductName(parsed.rows[0].name,kept[0].name),false);

 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const pass1='Whole milk 1 gal 4.00 4.00\nWHOLE MILK 2% 1 gal 4.50 4.5';
 const pass2='Whole milk 2% 1 gal 4.50 4.50';
 const merged=InvoiceCore.suggestions(extBox.window.InvoiceExtract.reconcilePasses(pass1,pass2,InvoiceCore));
 const names=merged.rows.map(r=>InvoiceCore.identityKey(r.name));
 assert.ok(names.includes('whole milk'),names.join('|'));
 assert.ok(names.some(name=>name.includes('2%')),names.join('|'));
 assert.equal(InvoiceCore.sameProductName('whole milk','whole milk 2%'),false);
 assert.equal(InvoiceCore.sameProductName('valley russet potato','valley russet potato 15 lb'),true);
});

test('verification flags record cents checks instead of relying on warning text',()=>{
 const cents=InvoiceCore.suggestions('Coffee 3 lb 3.00 9.00');
 assert.deepEqual(cents.rows[0].verification,{code:'cents',centsMatched:true,batchReady:true});
 assert.equal(cents.rows[0].warning,'');
 assert.equal(InvoiceCore.batchReady(cents.rows[0]),true);
 assert.equal(InvoiceCore.batchReady({...cents.rows[0],edited:true}),false);
 assert.equal(InvoiceCore.batchReady({...cents.rows[0],saved:true}),false);

 const single=InvoiceCore.suggestions('Coffee 3 lb 9.00');
 assert.equal(single.rows[0].verification.code,'single');
 assert.equal(single.rows[0].verification.centsMatched,false);
 assert.equal(single.rows[0].verification.batchReady,false);
 assert.equal(single.rows[0].warning,'');
 assert.equal(InvoiceCore.batchReady(single.rows[0]),false);

 const table=InvoiceCore.suggestions('000000000101 555001 3 EA 1 17.97 SAMPLE APPLES 5.99 40.0 3.50 10.50');
 assert.equal(table.rows[0].verification.code,'cents');
 assert.equal(table.rows[0].verification.batchReady,true);
 assert.equal(table.rows[0].warning,'Check the item and the two prices against the photo.');

 const openCase=InvoiceCore.suggestions('000000000103 555003 2 CS 12 19.00 SAMPLE PEARS 2.33 15.1 10.75 21.50');
 assert.equal(openCase.rows[0].verification.code,'case-open');
 assert.equal(openCase.rows[0].verification.centsMatched,true);
 assert.equal(InvoiceCore.batchReady(openCase.rows[0]),false);

 const mismatch=InvoiceCore.suggestions('Mint 2 each 1.00 2.02');
 assert.equal(mismatch.rows.length,0);
 assert.equal(mismatch.unresolved[0].verification.code,'review');
 assert.equal(InvoiceCore.batchReady(mismatch.unresolved[0]),false);

 const ocr=InvoiceCore.suggestions('Turkey breast 10 1b 48.00');
 assert.equal(ocr.rows[0].verification.code,'ocr-unit');
 assert.equal(InvoiceCore.batchReady(ocr.rows[0]),false);

 const pack=InvoiceCore.suggestions('SKU TRK-10 | Turkey breast 2 cases 6 x 5 lb 60.00 120.00');
 assert.equal(pack.rows[0].verification.code,'pack');
 assert.equal(pack.rows[0].verification.centsMatched,true);
 assert.equal(InvoiceCore.batchReady(pack.rows[0]),false);
});


test('department-total filter keeps product lines that start with a quantity and have a missing or misread unit',()=>{
 for(const line of ['3 PINECREST TURKEY 1B 2.00 6.00 6.00','2 HARBOR SWEET ONIONS 3.75 15.00 15.00','4 SUNRIDGE ROMA TOMATOES E4 3.20 19.20 19.20','1 TOTAL YOGURT 3.00 3.00 3.00']){
  const r=InvoiceCore.suggestions(line);
  const kept=[...r.rows,...r.unresolved,...r.corrections];
  assert.equal(kept.length,1,line+' -> '+JSON.stringify({rows:r.rows.length,unresolved:r.unresolved.length,corrections:r.corrections.length,skipped:r.skippedCount}));
 }
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const merged=InvoiceCore.suggestions(extBox.window.InvoiceExtract.reconcilePasses('3 PINECREST TURKEY 1B 2.00 6.00 6.00','SUBTOTAL 6.00',InvoiceCore));
 assert.equal(merged.rows.length+merged.unresolved.length+merged.corrections.length,1);
 // Recognized department/section totals still stay out.
 for(const line of ['42 PRODUCE 20.00 25.00 5.00 20.0 4','12 DAIRY TOTAL 20.00 25.00 5.00','3 MEAT 10.00 12.00 2.00','Final Totale 20.00 30.00 50.00','11 Tots for 11 PRODUCE 248.25']){
  const r=InvoiceCore.suggestions(line);
  assert.equal(r.rows.length+r.unresolved.length+r.corrections.length,0,line);
 }
});

test('distinct product codes keep a review item even when a shared price token matches another purchase, in both orders and through reconciliation',()=>{
 const a='111111111111 123456 1 EA 1 4.00 Green Tea 4.00 50 2.00 2.00';
 const b='222222222222 234567 2 EA 1 4.00 Green Tea 4.00 50 2.00 4.09';
 for(const text of [a+'\n'+b,b+'\n'+a]){
  const r=InvoiceCore.suggestions(text);
  assert.equal(r.rows.length,1);
  assert.equal(r.unresolved.length,1,text);
  assert.equal(r.unresolved[0].productId,'222222222222:234567');
  assert.equal(r.unresolved[0].qty,'');assert.equal(r.unresolved[0].price,'');
  assert.equal(r.unresolved[0].approved,false);
 }
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 for(const [p1,p2] of [[a,b],[b,a],[a+'\n'+b,b+'\n'+a]]){
  const m=InvoiceCore.suggestions(extBox.window.InvoiceExtract.reconcilePasses(p1,p2,InvoiceCore));
  assert.equal(m.rows.length,1);
  assert.equal(m.unresolved.length,1,p1+' || '+p2);
  assert.equal(m.unresolved[0].productId,'222222222222:234567');
 }
 // Same code read twice still collapses the review duplicate.
 const same='111111111111 123456 2 EA 1 4.00 Green Tea 4.00 50 2.00 4.09';
 const dup=InvoiceCore.suggestions(a+'\n'+same);
 assert.equal(dup.unresolved.length,0);
});

test('sales tax and bottle deposit charges never become ingredient suggestions or bulk-ready rows',()=>{
 for(const line of ['1 EA Sales Tax NY 2.00 2.00','1 EA State Bottle Deposit 2.00 2.00','000000009003 900003 1 EA 1 .00 SALES TAX NY .00 .0 2.00 2.00','Sales Tax 2.00','Bottle Deposit 2 EA 0.05 0.10']){
  const r=InvoiceCore.suggestions(line);
  const all=[...r.rows,...r.unresolved,...r.corrections];
  assert.equal(all.length,0,line+' -> '+JSON.stringify(all.map(x=>x.name)));
 }
 for(const line of ['Total Yogurt 2 EA 3.00 6.00','Balance Bar 2 EA 3.00 6.00','Deposit Slip Paper 2 EA 3.00 6.00','Tax Forms 1 EA 3.00 3.00']){
  const r=InvoiceCore.suggestions(line);
  assert.equal(r.rows.length,1,line);
 }
});


test('tableTextFromWords locates the item table by row/column boxes, drops retail/margin and footer/contact noise, and parses the $41.50 invoice',()=>{
 const extSrc=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8');
 const extBox={window:{InvoiceCore},console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array};
 require('node:vm').runInNewContext(extSrc,extBox);
 const {tableTextFromWords,reconcilePasses}=extBox.window.InvoiceExtract;
 assert.equal(typeof tableTextFromWords,'function');

 const row=(y,cells)=>cells.map(([x,text])=>({text,bbox:{x0:x,y0:y,x1:x+text.length*10,y1:y+18}}));
 const words=[
  ...row(20,[[40,'SYNTHETIC'],[160,'FOODS'],[300,'TEL'],[350,'(555)'],[420,'010-2020']]),
  ...row(45,[[40,'REMIT'],[110,'TO'],[150,'P.O.'],[200,'BOX'],[250,'441'],[320,'NET'],[365,'30']]),
  ...row(90,[[40,'Item'],[140,'Qty'],[210,'Unit'],[280,'Pack'],[380,'Description'],[680,'Retail'],[770,'GP%'],[850,'Unit'],[905,'Price'],[990,'Extended']]),
  ...row(130,[[40,'401001'],[140,'3'],[210,'EA'],[280,'1'],[380,'ROMAINE'],[470,'HEARTS'],[680,'4.99'],[770,'51.9'],[850,'2.40'],[990,'7.20']]),
  ...row(170,[[40,'401002'],[140,'1'],[210,'CS'],[280,'8x1LB'],[380,'CHICKEN'],[470,'BREAST'],[550,'8X1LB'],[680,'6.99'],[770,'42.8'],[850,'32.00'],[990,'32.00']]),
  ...row(210,[[40,'401003'],[140,'2'],[210,'EA'],[280,'1'],[380,'GREEN'],[450,'ONIONS'],[680,'2.49'],[770,'53.8'],[850,'1.15'],[990,'2.30']]),
  ...row(260,[[40,'42'],[90,'PRODUCE'],[680,'41.50'],[770,'55.00'],[850,'13.50']]),
  ...row(295,[[40,'SUBTOTAL'],[990,'41.50']]),
  ...row(330,[[40,'PAYMENT'],[130,'TERMS:'],[210,'NET'],[255,'30'],[310,'billing@example.com']])
 ];
 const extracted=tableTextFromWords(words);
 const merged=reconcilePasses(extracted,extracted,InvoiceCore);
 const r=InvoiceCore.suggestions(merged);
 assert.equal(r.rows.length,3);
 assert.equal(r.unresolved.length,0);
 assert.equal(r.corrections.length,0);
 assert.equal(Number(r.rows.reduce((s,x)=>s+x.price,0).toFixed(2)),41.5);
 const chicken=r.rows.find(x=>/CHICKEN/i.test(x.name));
 assert.equal(chicken.qty,8);
 assert.equal(chicken.unit,'lb');
 assert.equal(chicken.billedQty,1);
 assert.equal(chicken.billedUnit,'case');
 assert.equal(chicken.price,32);
 assert.equal(chicken.price/chicken.qty,4);
});

test('contact information, payment terms and allowances stay out of all ingredient lists while real products survive',()=>{
 const noise=[
  'TEL (555) 010-2020 12.00',
  'REMIT TO P.O. BOX 441 NEW YORK, NY 10001 41.50',
  'PAYMENT TERMS: NET 30 41.50',
  'billing@example.com 41.50',
  'CASE ALLOWANCE -5.00',
  '1 EA Sales Tax NY 2.00 2.00',
  '1 EA State Bottle Deposit 2.00 2.00',
  '42 PRODUCE 41.50 55.00 13.50'
 ].join('\n');
 const r=InvoiceCore.suggestions(noise);
 assert.equal(r.rows.length,0);
 assert.equal(r.unresolved.length,0);
 assert.equal(r.corrections.length,0);

 for(const real of ['Total Yogurt 2 EA 3.00 6.00','Balance Bar 2 EA 3.00 6.00','Tax Forms 1 EA 3.00 3.00','Deposit Slip Paper 2 EA 3.00 6.00','Sterno Fuel 1 EA 3.50 3.50']){
  assert.equal(InvoiceCore.suggestions(real).rows.length,1,real);
 }
});

test('damaged final price with reliable qty and unit pre-fills qty and unit while leaving price blank and asking only for the missing total',()=>{
 const r=InvoiceCore.suggestions('000000001003 401003 2 EA 1 4.98 GREEN ONIONS 2.49 53.8 1.15 2.3?');
 const items=[...r.unresolved,...r.corrections];
 assert.equal(items.length,1);
 assert.equal(items[0].name,'GREEN ONIONS');
 assert.equal(items[0].qty,2);
 assert.equal(items[0].unit,'each');
 assert.equal(items[0].price,'');
 assert.equal(items[0].approved,false);
 assert.match(items[0].warning,/total|price/i);
});


function syntheticOcrBox(lines){
 const words=[];
 lines.forEach((line,r)=>line.split(/\s+/).forEach((text,c)=>words.push({text,bbox:{x0:20+c*70,y0:20+r*30,x1:20+c*70+55,y1:20+r*30+14}})));
 return {text:lines.join('\n'),words};
}
function syntheticExtractBox(lines){
 const data=syntheticOcrBox(lines);
 const canvas=()=>({width:1,height:1,getContext:()=>({fillStyle:'',fillRect(){},drawImage(){},getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4)})})});
 const box={console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array,DOMException,createImageBitmap:async()=>({width:800,height:600,close(){}}),
  document:{baseURI:'http://localhost/index.html',createElement:()=>canvas(),head:{append(){}}},
  window:{InvoiceCore,Tesseract:{createWorker:async()=>({recognize:async()=>({data}),terminate:async()=>{}})}}};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8'),box);
 return box.window.InvoiceExtract;
}
const syntheticPhoto=()=>({name:'synthetic-invoice.png',type:'image/png',size:1200,arrayBuffer:async()=>new ArrayBuffer(8),slice:()=>({arrayBuffer:async()=>new ArrayBuffer(4)})});

test('department subtotals do not end the item table: readable and damaged lines after the boundary survive extraction once',async()=>{
 for(const [after,expectPriced] of [['2 EA Coffee 6.00 12.00',true],['2 EA Coffee 6.00 12.xx',false]]){
  const lines=['Qty Unit Description Price Extended','1 EA Apples 2.00 2.00','TOTALS FOR 04 FRUIT',after];
  const X=syntheticExtractBox(lines);
  const out=await X.extract([syntheticPhoto()]);
  const r=InvoiceCore.suggestions(out.text);
  const coffee=[...r.rows,...r.unresolved,...r.corrections].filter(x=>/coffee/i.test(x.name+' '+x.source));
  assert.equal(r.rows.filter(x=>/apples/i.test(x.name)).length,1,after);
  assert.equal(coffee.length,1,after+' -> '+JSON.stringify(out.text));
  if(expectPriced){assert.equal(r.rows.filter(x=>/coffee/i.test(x.name)).length,1);assert.equal(coffee[0].price,12);}
  else{assert.equal(r.rows.filter(x=>/coffee/i.test(x.name)).length,0);assert.equal(coffee[0].price,'');}
 }
 // A true invoice footer after the last product still ends the table.
 const X=syntheticExtractBox(['Qty Unit Description Price Extended','1 EA Apples 2.00 2.00','SUBTOTAL 2.00','PAYMENT TERMS: NET 30 2.00']);
 const r=InvoiceCore.suggestions((await X.extract([syntheticPhoto()])).text);
 assert.equal(r.rows.length,1);
 assert.equal(r.unresolved.length+r.corrections.length,0);
});

test('conflicting pack sizes keep the billed price, blank normalized quantity and unit, and are never batch ready',()=>{
 for(const line of ['1 CS Tea 4 x 2 lb 3 x 1 lb 24.00 24.00','1 CS Tea 3 x 1 lb 4 x 2 lb 24.00 24.00','1 CS Tea 4/2 LB 3/1 LB 24.00 24.00']){
  const r=InvoiceCore.suggestions(line);
  // Lumen: disputed items go to Needs review once, unchecked, with both sources.
  assert.equal(r.rows.length,0,line);
  assert.equal(r.unresolved.length,1,line);
  const row=r.unresolved[0];
  assert.equal(row.price,24,line);
  assert.equal(row.qty,'',line);
  assert.equal(row.unit,'',line);
  assert.match(row.warning,/Pack sizes conflict — confirm quantity/,line);
  assert.equal(InvoiceCore.batchReady(row),false,line);
  assert.equal(row.approved,false);
 }
 // Identical repeated packs are not a conflict.
 const same=InvoiceCore.suggestions('1 CS Tea 4 x 2 lb 4 x 2 lb 24.00 24.00');
 assert.equal(same.rows[0].qty,8);assert.equal(same.rows[0].unit,'lb');
 // Single explicit pack happy path stays.
 const single=InvoiceCore.suggestions('401002 1 CS 8x1LB CHICKEN BREAST 8X1LB 6.99 42.8 32.00 32.00');
 assert.equal(single.rows[0].qty,8);assert.equal(single.rows[0].unit,'lb');
 assert.equal(single.rows[0].price,32);assert.equal(InvoiceCore.batchReady(single.rows[0]),true);
});

function syntheticSplitBox(textLines, boxLines, retry){
 const mkWords=lines=>{const words=[];lines.forEach((line,r)=>line.split(/\s+/).forEach((text,c)=>words.push({text,bbox:{x0:20+c*70,y0:20+r*30,x1:20+c*70+55,y1:20+r*30+14}})));return words;};
 const data={text:textLines.join('\n'),words:mkWords(boxLines)};
 if(retry)retry={text:retry.textLines.join('\n'),words:mkWords(retry.boxLines)};
 const canvas=()=>({width:800,height:600,getContext:()=>({fillStyle:'',fillRect(){},drawImage(){},putImageData(){},getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4)})})});
 const box={console,URL,Blob,File,Uint8Array,Int32Array,Uint32Array,DOMException,createImageBitmap:async()=>({width:800,height:600,close(){}}),
  document:{baseURI:'http://localhost/index.html',createElement:()=>canvas(),head:{append(){}}},
  window:{InvoiceCore,Tesseract:{createWorker:async()=>{let calls=0;return {recognize:async()=>{calls++;const d=retry&&calls>1?retry:data;return {data:d};},terminate:async()=>{}};}}}};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','invoice-extract.js'),'utf8'),box);
 return box.window.InvoiceExtract;
}

test('contradictory complete OCR readings of one product stay one review item with both sources and are never batch ready',async()=>{
 for(const [text,boxed] of [['123456 1 CS 8x1LB Tea 24.00 24.00','123456 1 CS 4x1LB Tea 24.00 24.00'],['123456 1 CS 4x1LB Tea 24.00 24.00','123456 1 CS 8x1LB Tea 24.00 24.00']]){
  const X=syntheticSplitBox([text],[boxed]);
  const out=await X.extract([syntheticPhoto()]);
  const r=InvoiceCore.suggestions(out.text);
  const all=[...r.rows,...r.unresolved,...r.corrections].filter(x=>/tea/i.test(x.name+' '+x.source));
  assert.equal(all.length,1,text+' / '+boxed+' -> '+JSON.stringify(out.text));
  assert.equal(r.rows.filter(x=>InvoiceCore.batchReady(x)).length,0,JSON.stringify(out.text));
  assert.match(all[0].source,/8x1LB/i,all[0].source);
  assert.match(all[0].source,/4x1LB/i,all[0].source);
 }
 // Agreeing readings still merge into one batch-ready row.
 const same=await syntheticSplitBox(['123456 1 CS 8x1LB Tea 24.00 24.00'],['123456 1 CS 8x1LB Tea 24.00 24.00']).extract([syntheticPhoto()]);
 const rs=InvoiceCore.suggestions(same.text);
 assert.equal(rs.rows.length,1,same.text);
 assert.equal(rs.rows[0].qty,8);
 assert.equal(InvoiceCore.batchReady(rs.rows[0]),true);
});

test('pack comparison uses one base per dimension and treats equivalent packs as agreeing',()=>{
 for(const line of ['1 CS Tea 2 x 1 oz 2 x 1 g 24.00 24.00','1 CS Tea 2 x 1 g 2 x 1 oz 24.00 24.00','1 CS Tea 2 x 1 L 2 x 1 ml 24.00 24.00','1 CS Tea 2 x 1 ml 2 x 1 L 24.00 24.00','1 CS Tea 2 x 1 lb 2 x 1 kg 24.00 24.00']){
  const r=InvoiceCore.suggestions(line);
  assert.equal(r.rows.length,0,line);
  assert.equal(r.unresolved.length,1,line);
  assert.equal(r.unresolved[0].qty,'',line);
  assert.equal(r.unresolved[0].unit,'',line);
  assert.match(r.unresolved[0].warning,/Pack sizes conflict — confirm quantity/,line);
  assert.equal(InvoiceCore.batchReady(r.unresolved[0]),false,line);
 }
 for(const line of ['1 CS Tea 2 x 1 L 2 x 1000 ml 24.00 24.00','1 CS Tea 2 x 1000 ml 2 x 1 L 24.00 24.00','1 CS Tea 2 x 16 oz 2 x 1 lb 24.00 24.00']){
  const r=InvoiceCore.suggestions(line);
  assert.equal(r.rows.length,1,line);
  assert.notEqual(r.rows[0].qty,'',line);
  assert.doesNotMatch(r.rows[0].warning||'',/Pack sizes conflict/,line);
  assert.equal(InvoiceCore.batchReady(r.rows[0]),true,line);
 }
});

test('an explicit pack conflict in one OCR reading survives reconciliation with a clean reading, in both orders',async()=>{
 const A='123456 1 CS 8x1LB Tea 24.00 24.00', B='123456 1 CS 4x1LB 8x1LB Tea 24.00 24.00';
 for(const [text,boxed] of [[A,B],[B,A]]){
  const out=await syntheticSplitBox([text,'2 EA Coffee 3.00 6.00'],[boxed,'2 EA Coffee 3.00 6.00']).extract([syntheticPhoto()]);
  const r=InvoiceCore.suggestions(out.text);
  const tea=[...r.rows,...r.unresolved,...r.corrections].filter(x=>/tea/i.test(x.name+' '+x.source));
  assert.equal(tea.length,1,text+' / '+boxed+' -> '+JSON.stringify(out.text));
  assert.equal(r.rows.filter(x=>/tea/i.test(x.name)&&InvoiceCore.batchReady(x)).length,0,JSON.stringify(out.text));
  assert.ok(tea.every(x=>!InvoiceCore.batchReady(x)));
  assert.equal(tea[0].qty,'',JSON.stringify(tea[0]));
  assert.equal(tea[0].unit,'');
  assert.match(tea[0].source,/4x1LB/i,tea[0].source);
  assert.match(tea[0].source,/8x1LB/i,tea[0].source);
  const coffee=r.rows.filter(x=>/coffee/i.test(x.name));
  assert.equal(coffee.length,1,JSON.stringify(out.text));
  assert.equal(InvoiceCore.batchReady(coffee[0]),true);
 }
});
test('an explicit pack conflict seen only in the retry pass survives reconciliation with a clean first pass',async()=>{
 const H='Qty Unit Description Price Extended';
 const A='123456 1 CS 8x1LB Tea 24.00 24.00', B='123456 1 CS 4x1LB 8x1LB Tea 24.00 24.00', K='2 EA Coffee 3.00 6.00';
 const clean={textLines:[H,A,K],boxLines:[H,A,K]}, conflict={textLines:[H,B,K],boxLines:[H,B,K]};
 const mixed={textLines:[H,A,K],boxLines:[H,B,K]};
 for(const [first,retry] of [[clean,conflict],[conflict,clean],[clean,mixed],[mixed,clean]]){
  const out=await syntheticSplitBox(first.textLines,first.boxLines,{textLines:retry.textLines,boxLines:retry.boxLines}).extract([syntheticPhoto()]);
  const r=InvoiceCore.suggestions(out.text);
  const tea=[...r.rows,...r.unresolved,...r.corrections].filter(x=>/tea/i.test(x.name+' '+x.source));
  assert.equal(tea.length,1,JSON.stringify(out.text));
  assert.ok(tea.every(x=>!InvoiceCore.batchReady(x)),JSON.stringify(out.text));
  assert.equal(tea[0].qty,'',JSON.stringify(out.text));
  assert.match(tea[0].source,/4x1LB/i,tea[0].source);
  const coffee=r.rows.filter(x=>/coffee/i.test(x.name));
  assert.equal(coffee.length,1,JSON.stringify(out.text));
  assert.equal(InvoiceCore.batchReady(coffee[0]),true);
 }
});

// Run the offline invoice-assist experiment tests as part of the core suite.
require("../experiments/invoice-assist/assist.test.cjs");
require("../experiments/invoice-assist/connect.test.cjs");
require("../experiments/invoice-assist/session.test.cjs");
require("../experiments/invoice-assist/review2.test.cjs");

test('a leading Lot column is not product identity, so physical rows survive reconciliation in both orders',async()=>{
 const H='Lot Qty Unit Description Rate Extended';
 const P='481516 3 EA Pears 2.40 7.xx', A='481516 3 EA Apples 2.40 7.20';
 for(const lines of [[P,A],[A,P]]){
  const out=await syntheticSplitBox([H,...lines],[H,...lines]).extract([syntheticPhoto()]);
  const s=InvoiceCore.suggestions(out.text);
  const label=lines.join(' | ')+' -> '+JSON.stringify(out.text);
  const apples=s.rows.filter(x=>/apples/i.test(x.name));
  assert.equal(apples.length,1,label);
  assert.equal(InvoiceCore.batchReady(apples[0]),true,label);
  const pears=[...s.rows,...(s.unresolved||[]),...(s.corrections||[])].filter(x=>/pears/i.test(x.name+' '+x.source));
  assert.equal(pears.length,1,label);
  assert.equal(s.rows.filter(x=>/pears/i.test(x.name)&&InvoiceCore.batchReady(x)).length,0,label);
  assert.notEqual(apples[0].productId,'481516',label);
 }
});

test('Lot handling is scoped to its own table and keeps real item codes',()=>{
 const lot='Lot Qty Unit Description Rate Extended\n481516 3 EA Apples 2.40 7.20';
 const item='Item Qty Unit Description Rate Extended\n111111 1 EA Pears 4.00 4.00\n222222 1 EA Pears 4.00 4.00';
 for(const t of [lot+'\n\n'+item, item+'\n\n'+lot]){
  const s=InvoiceCore.suggestions(t);
  const ids=n=>s.rows.filter(r=>r.name===n).map(r=>r.productId).sort();
  assert.deepEqual(ids('Pears'),['111111','222222'],JSON.stringify(t)+' '+JSON.stringify(s.rows.map(r=>[r.name,r.productId])));
  assert.deepEqual(ids('Apples'),[''],JSON.stringify(s.rows.map(r=>[r.name,r.productId])));
 }
 const li=InvoiceCore.suggestions('Lot Item Qty Unit Description Rate Extended\n481516 111111 3 EA Apples 2.40 7.20');
 assert.deepEqual(li.rows.map(r=>r.productId),['111111'],JSON.stringify(li.rows.map(r=>[r.name,r.productId])));
});

test('OCR reconciliation keeps each page header so item codes on an Item page survive next to a Lot page',async()=>{
 const lot=['Lot Qty Unit Description Rate Extended','481516 3 EA Apples 2.40 7.20'];
 const item=['Item Qty Unit Description Rate Extended','111111 1 EA Pears 4.00 4.00','222222 1 EA Pears 4.00 4.00'];
 for(const pages of [[lot,item],[item,lot]]){
  const lines=pages.map(p=>p.join('\n')).join('\n\n').split('\n');
  const out=await syntheticSplitBox(lines,lines).extract([syntheticPhoto()]);
  const s=InvoiceCore.suggestions(out.text);
  assert.deepEqual(s.rows.filter(r=>r.name==='Pears').map(r=>r.productId).sort(),['111111','222222'],JSON.stringify(out.text)+' '+JSON.stringify(s.rows.map(r=>[r.name,r.productId])));
 }
});
