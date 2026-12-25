'use strict';
(function(root,factory){
  const api=factory(typeof module==='object'&&module.exports?require('./history-core.js'):root.PriceHistory);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.ReportCore=api;
})(typeof globalThis==='object'?globalThis:this,function(History){
  const units=History.units;
  const number=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))?Number(value):null;
  const invalid=()=>({valid:false,batch:NaN,each:NaN,price:NaN,contribution:NaN,foodPct:null,marginPct:null});
  // One calculation shared by the recipe editor, watch dashboard and reports.
  function evaluateRecipe(recipe,inventory){
    if(!Array.isArray(recipe?.lines)||!recipe.lines.length)return invalid();
    const servings=number(recipe.servings),extra=number(recipe.extra),target=number(recipe.target),sell=number(recipe.sell);
    if(servings===null||servings<=0||extra===null||extra<0||target===null||target<=0||target>100||sell===null||sell<0)return invalid();
    let ingredientCost=0;
    for(const line of recipe.lines){
      const matches=inventory.filter(i=>i?.id===line?.ingredient);
      const i=matches.length===1?matches[0]:null,q=number(line?.quantity),u=line?.unit;
      const norm=History.normalized(i);
      if(!norm||q===null||q<0||!Object.hasOwn(units,u)||norm.family!==units[u][0])return invalid();
      ingredientCost+=q*units[u][1]*norm.cost;
    }
    const batch=ingredientCost+extra,each=batch/servings,price=each/(target/100),contribution=sell-each;
    const foodPct=sell>0?each/sell*100:null,marginPct=sell>0?contribution/sell*100:null;
    if(![batch,each,price,contribution].every(Number.isFinite)||(sell>0&&(!Number.isFinite(foodPct)||!Number.isFinite(marginPct))))return invalid();
    return {valid:true,batch,each,price,contribution,foodPct,marginPct};
  }
  const defs={
    ingredients:{
      title:'Ingredient cost report',
      filename:'ingredient-costs',
      columns:[['ingredient','Ingredient'],['purchase_price_usd','Bulk price','money'],['purchase_quantity','Purchase quantity','number'],['purchase_unit','Purchase unit'],['usable_yield_pct','Usable yield','percent'],['usable_cost_usd','Usable unit cost','unitMoney'],['usable_unit','Usable unit'],['latest_change_pct','Latest change','percent'],['change_status','Price change'],['status','Status']]
    },
    menu:{
      title:'Menu food profitability report',
      filename:'menu-food-profitability',
      columns:[['menu_item','Menu item'],['servings_per_batch','Servings / batch','number'],['batch_cost_usd','Batch cost','money'],['food_cost_per_serving_usd','Food cost / serving','money'],['selling_price_usd','Selling price / serving','money'],['target_food_cost_pct','Food-cost target','percent'],['actual_food_cost_pct','Actual food cost','percent'],['target_price_usd','Calculated target price','money'],['food_contribution_usd','Food contribution / serving','money'],['food_contribution_margin_pct','Food contribution margin','percent'],['status','Status']]
    },
    history:{
      title:'Ingredient price history report',
      filename:'ingredient-price-history',
      columns:[['ingredient','Ingredient'],['recorded_at_utc','Recorded (UTC)'],['source','Source'],['supplier','Supplier (if entered)'],['purchase_price_usd','Bulk price','money'],['purchase_quantity','Quantity','number'],['purchase_unit','Unit'],['usable_yield_pct','Usable yield','percent'],['usable_cost_usd','Usable unit cost','unitMoney'],['usable_unit','Usable unit']]
    }
  };
  const sources={manual:'Manual entry',csv:'Approved CSV',invoice:'Approved invoice',baseline:'Prior saved terms (baseline)',demo:'Synthetic demo data'};
  function ingredientRow(i){
    const snap=History.snapshot(i),norm=History.normalized(i),change=History.latestChange(i);
    return [String(i?.name??''),snap?.price??null,snap?.qty??null,snap?.unit??'',snap?.yield??null,norm?.cost??null,norm?.unit??'',
      change?.comparable?change.pct:null,!change?'No comparable history':!change.comparable?'Different measurement family':change.pct===null?'From zero cost':'Comparable',snap?'OK':'Invalid purchase terms'];
  }
  function menuRow(m,inventory){
    const result=evaluateRecipe(m,inventory),sell=number(m?.sell),hasPrice=sell!==null&&sell>0;
    const status=!result.valid?'Invalid recipe':!hasPrice?'Selling price not set':result.foodPct-Number(m.target)>1e-8?'Above target':'At or below target';
    return [String(m?.name??''),result.valid?Number(m.servings):null,result.valid?result.batch:null,result.valid?result.each:null,
      result.valid&&hasPrice?sell:null,result.valid?Number(m.target):null,result.valid&&hasPrice?result.foodPct:null,
      result.valid?result.price:null,result.valid&&hasPrice?result.contribution:null,result.valid&&hasPrice?result.marginPct:null,status];
  }
  function build(type,db,workspace,query='',generatedAt=new Date().toISOString()){
    if(!Object.hasOwn(defs,type))throw Error('Unknown report');
    const inventory=Array.isArray(db?.inventory)?db.inventory:[],menu=Array.isArray(db?.menu)?db.menu:[];
    const find=String(query||'').trim().toLowerCase(),matches=name=>String(name??'').toLowerCase().includes(find);
    let rows;
    if(type==='ingredients')rows=inventory.filter(i=>matches(i?.name)).map(ingredientRow);
    else if(type==='menu')rows=menu.filter(m=>matches(m?.name)).map(m=>menuRow(m,inventory));
    else rows=inventory.filter(i=>matches(i?.name)).flatMap(i=>History.sanitize(i?.priceHistory).slice().reverse().map(h=>{
      const norm=History.normalized(h);
      return [String(i?.name??''),h.recordedAt,sources[h.source],h.supplier||'',h.price,h.qty,h.unit,h.yield,norm.cost,norm.unit];
    })).sort((a,b)=>b[1].localeCompare(a[1]));
    if(type!=='history')rows.sort((a,b)=>a[0].localeCompare(b[0]));
    const date=new Date(generatedAt).toISOString();
    return {type,...defs[type],workspace:String(workspace||'Workspace'),generatedAt:date,query:String(query||'').trim(),rows};
  }
  // RFC-style quoted CSV. Treat untrusted labels as text to prevent common
  // spreadsheet formula injection; numeric fields remain real numbers.
  function cell(value){
    if(value==null)return '';
    if(typeof value==='number')return Number.isFinite(value)?String(Number(value.toPrecision(12))):'';
    let str=String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
    if(/^[\s\u200b-\u200f\u202a-\u202e\ufeff]*[=+\-@]/u.test(str)||/^[\t\r\n]/.test(str))str="'"+str;
    return '"'+str.replace(/"/g,'""')+'"';
  }
  function csv(report){
    const header=['workspace','generated_at_utc',...report.columns.map(c=>c[0])];
    return '\ufeff'+[header,...report.rows.map(row=>[report.workspace,report.generatedAt,...row])].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
  }
  return {evaluateRecipe,build,csv};
});
