const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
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
    document, window: {localStorage}, Option: Element,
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
