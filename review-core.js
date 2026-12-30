'use strict';
(function(root,factory){
 const node=typeof module==='object'&&module.exports;
 const api=factory(node?require('./invoice-core.js'):root.InvoiceCore,node?require('./history-core.js'):root.PriceHistory,node?require('./report-core.js'):root.ReportCore);
 if(node)module.exports=api;else root.InvoiceReview=api;
})(typeof globalThis==='object'?globalThis:this,function(Invoice,History,Reports){
 const normName=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
 function selectedYield(row,old){return (row.invoice||row.csv)&&old&&!row.yieldEdited?old.yield:row.yield;}
 // Never resolve name/barcode ambiguity by inventory order. An incoming new
 // barcode may be linked to a verified match, but replacement of a saved code
 // requires an explicit choice in the review.
 function matchCSV(row,inventory){
  const names=inventory.filter(i=>normName(i.name)===normName(row.name)&&normName(row.name));
  const codes=inventory.filter(i=>row.barcode&&i.barcode===row.barcode);
  const unresolved=reason=>({id:'',unresolved:true,reason});
  if(names.length>1||codes.length>1||(names.length&&codes.length&&names[0].id!==codes[0].id))
   return unresolved('Conflicting or duplicate name/barcode match. Verify and choose manually.');
  const old=codes[0]||names[0];
  if(!old)return {id:'',unresolved:false,reason:'No saved match; create new or choose manually.'};
  if(!Invoice.compatible(old.unit,row.unit))return unresolved('Match has incompatible units. Verify and choose manually.');
  if(row.barcode&&old.barcode&&row.barcode!==old.barcode)
   return unresolved('Incoming barcode differs from the saved barcode. Verify and choose manually.');
  return {id:old.id,unresolved:false,reason:codes.length?'Exact saved barcode match':'Exact ingredient name match'};
 }
 // Deliberately recognize only explicit merchandise subtotal labels, not total
 // due, taxes, fees, discounts or invoice numbers. Multiple matches are ambiguous.
 function subtotal(text){
  const found=String(text||'').slice(0,200000).split(/\r?\n/).flatMap(line=>{
   const m=/^\s*(?:merchandise\s+)?sub\s*total\s*:?\s*\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\s*$/i.exec(line);
   if(!m)return [];
   const n=Number(m[1].replace(/,/g,''));
   return Number.isFinite(n)?[n]:[];
  });
  return {value:found.length===1?found[0]:null,ambiguous:found.length>1};
 }
 function totals(rows,text){
  const price=row=>row?.price!=null&&String(row.price).trim()!==''&&Number.isFinite(Number(row.price))&&Number(row.price)>=0?Number(row.price):null;
  const values=rows.map(price),checked=rows.filter(r=>r.approved),checkedValues=checked.map(price);
  const sum=values=>values.reduce((a,b)=>a+(b??0),0);
  const total=sum(values),selected=sum(checkedValues),declared=subtotal(text);
  const invalid=values.some(v=>v===null),selectedInvalid=checkedValues.some(v=>v===null);
  const diff=declared.value!==null&&!invalid&&Number.isFinite(total)?Math.round((total-declared.value)*100)/100:null;
  return {total:Number.isFinite(total)?total:null,selected:Number.isFinite(selected)?selected:null,invalid,selectedInvalid,declared,diff,
   count:rows.length,selectedCount:checked.length};
 }
 // Validate once for both preliminary projections and final inventory approval.
 // Nothing here mutates the saved inventory, supplier refs, or price history.
 function prepare(rows,inventory,menu){
  const accepted=rows.filter(x=>x.approved),usedIds=new Set(),usedCodes=new Set(),newNames=new Set(),usedBarcodes=Object.assign(new Set(),{assigned:new Set()});
  const changes=[];
  const fail=message=>({ok:false,error:message,changes:[],impacts:[]});
  if(!accepted.length)return fail('Select at least one line to review.');
  let selectedTotal=0;
  for(const x of accepted){
   if(x.unresolved)return fail('Choose an inventory match or explicitly create a new ingredient for every selected line.');
   if(x.csv&&!x.manualMatch){
    const match=matchCSV(x,inventory);
    if(match.unresolved||match.id!==x.existingId)return fail('CSV inventory match changed. Review the import again or choose a match explicitly.');
   }
   const matches=x.existingId?inventory.filter(i=>i.id===x.existingId):[];
   const old=matches.length===1?matches[0]:null;
   if(x.existingId){
    if(usedIds.has(x.existingId))return fail('Each saved ingredient can only be matched once per import.');
    if(!old)return fail('An inventory match is missing or ambiguous. Review the import again.');
    if(!Invoice.compatible(old.unit,x.unit))return fail('Incompatible purchase units for '+old.name+'. Choose a compatible ingredient.');
    usedIds.add(x.existingId);
   }else{
    const key=normName(x.name);
    if(!key||newNames.has(key)||inventory.some(i=>normName(i.name)===key))return fail('Duplicate new ingredient name. Match the existing ingredient, select one line, or use distinct names.');
    newNames.add(key);
   }
   const next={...old,id:old?.id||'',name:old?old.name:x.name,price:x.price,qty:x.qty,unit:x.unit,yield:selectedYield(x,old),barcode:x.barcode||old?.barcode||''};
   if(!History.snapshot(next)||(x.invoice&&!Invoice.valid(next)))return fail('Invalid invoice or CSV quantity, price, unit or yield.');
   if(next.barcode){
    // Only a barcode this approval newly assigns can create a duplicate. Legacy
    // inventory may already share a barcode; keeping it unchanged must not block
    // price updates. Two selected lines still cannot end with the same barcode
    // unless both simply keep their own saved barcode.
    const assigns=!old||(old.barcode||'')!==next.barcode;
    const repeated=assigns?usedBarcodes.has(next.barcode):usedBarcodes.assigned.has(next.barcode);
    if(repeated||(assigns&&inventory.some(i=>i.id!==x.existingId&&i.barcode===next.barcode)))
     return fail('Barcode already belongs to another ingredient or appears twice in selected lines. Verify the CSV or select only one line.');
    usedBarcodes.add(next.barcode);
    if(assigns)usedBarcodes.assigned.add(next.barcode);
   }
   if(x.remember){
    const key=JSON.stringify([Invoice.supplierKey(x.supplier),Invoice.skuKey(x.sku)]);
    if(!x.supplier||!Invoice.validSku(x.sku)||usedCodes.has(key)||inventory.some(i=>i.id!==x.existingId&&Invoice.hasRef(i,x.supplier,x.sku)))return fail('Supplier SKU already exists on a different ingredient or appears twice. Review or forget the old code first.');
    usedCodes.add(key);
    if(!Invoice.hasRef(next,x.supplier,x.sku))next.supplierRefs=[...Invoice.refs(next),{supplier:x.supplier,sku:x.sku}];
   }
   selectedTotal+=Number(next.price);
   if(!Number.isFinite(selectedTotal))return fail('Selected purchase total is too large.');
   changes.push({old,next,row:x});
  }
  const replacements=new Map(changes.filter(c=>c.old).map(c=>[c.old.id,c.next]));
  const projected=inventory.map(i=>replacements.get(i.id)||i);
  const impacts=menu.filter(m=>m.lines?.some(l=>replacements.has(l.ingredient))).map(recipe=>{
   const before=Reports.evaluateRecipe(recipe,inventory),after=Reports.evaluateRecipe(recipe,projected);
   return {name:recipe.name,sell:Number(recipe.sell),target:Number(recipe.target),before,after,valid:before.valid&&after.valid};
  });
  return {ok:true,changes,impacts,selectedTotal,updated:changes.filter(c=>c.old).length,added:changes.filter(c=>!c.old).length};
 }
 return {subtotal,totals,selectedYield,matchCSV,prepare};
});
