const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const InvoiceCore = require('../invoice-core.js');
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function setup() {
  class Element {
    constructor(text = '', value = '') {
      this.textContent = text;
      this.value = value;
      this.children = [];
      this.style = {};
      this.classList = { add() {}, remove() {}, toggle() {} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    get options() { return this.children; }
    setAttribute() {}
  }
  const ids = new Map();
  const storage = new Map();
  const messages = [];
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key)
  };
  const document = {
    getElementById(id) { if (!ids.has(id)) ids.set(id, new Element()); return ids.get(id); },
    createElement() { return new Element(); },
    addEventListener() {}
  };
  const context = vm.createContext({
    document, window: {localStorage}, Option: Element, InvoiceCore,
    alert: message => messages.push(message), confirm: () => true
  });
  // Exercise the actual functions inside the prototype, without copying their logic.
  const marker = 'renderI();renderM()})();';
  assert.ok(script.includes(marker));
  vm.runInContext(script.replace(marker, `renderI();renderM();
    globalThis.engine = {cost, compute, parsedCSV, csvRows, renderM,
      openDemo, setInventory(value){db.inventory=value}, setMenu(value){db.menu=value},
      getInventory(){return db.inventory}, setPending(value){pending=value},
      getPending(){return pending}, resetImport};
    })();`), context);
  return { engine: context.engine, ids, messages };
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
