'use strict';
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PriceHistory=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  const LIMIT=100, DEFAULT_THRESHOLD=10;
  const sources=new Set(['manual','csv','invoice','baseline','demo']);
  const factors=Object.freeze({oz:['weight',1],lb:['weight',16],g:['weight',1/28.349523125],kg:['weight',1000/28.349523125],each:['count',1],dozen:['count',12],floz:['volume',1],cup:['volume',8],pt:['volume',16],qt:['volume',32],gal:['volume',128],ml:['volume',1/29.5735295625],L:['volume',1000/29.5735295625]});
  const bases=Object.freeze({weight:'oz',count:'each',volume:'fl oz'});
  function threshold(value){
    const n=Number(value);return value!=null&&String(value).trim()!==''&&Number.isFinite(n)&&n>=1&&n<=100?n:DEFAULT_THRESHOLD;
  }
  function snapshot(value){
    if(!value||!Object.hasOwn(factors,value.unit))return null;
    for(const key of ['price','qty','yield'])if(value[key]==null||String(value[key]).trim()===''||!Number.isFinite(Number(value[key])))return null;
    const price=Number(value.price),qty=Number(value.qty),yieldPct=Number(value.yield);
    if(price<0||qty<=0||yieldPct<=0||yieldPct>100)return null;
    const unit=value.unit,amount=qty*factors[unit][1]*yieldPct/100,unitCost=price/amount;
    if(!Number.isFinite(amount)||amount<=0||!Number.isFinite(unitCost))return null;
    return {price,qty,unit,yield:yieldPct};
  }
  function same(a,b){return !!a&&!!b&&a.price===b.price&&a.qty===b.qty&&a.unit===b.unit&&a.yield===b.yield;}
  function normalized(value){
    const x=snapshot(value);if(!x)return null;
    const [family,factor]=factors[x.unit];return {family,unit:bases[family],cost:x.price/(x.qty*factor*x.yield/100)};
  }
  function sanitize(history){
    if(!Array.isArray(history))return [];
    return history.slice(-LIMIT).flatMap(raw=>{
      const snap=snapshot(raw);
      if(!snap||!sources.has(raw.source)||typeof raw.recordedAt!=='string'||!Number.isFinite(Date.parse(raw.recordedAt)))return [];
      const supplier=typeof raw.supplier==='string'?raw.supplier.trim().slice(0,80):'';
      return [{...snap,recordedAt:new Date(raw.recordedAt).toISOString(),source:raw.source,...(supplier?{supplier}:{})}];
    });
  }
  // Date is the time of the app's observation, not the invoice purchase date.
  // Legacy records have no fictional historical date: capture the prior saved terms
  // only on the first actual change, explicitly marked as a baseline.
  function record(previous,next,source,recordedAt=new Date().toISOString(),supplier=''){
    const from=snapshot(previous),to=snapshot(next);
    let history=sanitize(previous?.priceHistory);
    if(!to||same(from,to))return {...next,priceHistory:history};
    const at=new Date(recordedAt).toISOString();
    if(from&&!same(history.at(-1),from))history.push({...from,recordedAt:at,source:'baseline'});
    const label=source==='invoice'&&typeof supplier==='string'?supplier.trim().slice(0,80):'';
    history.push({...to,recordedAt:at,source:sources.has(source)?source:'manual',...(label?{supplier:label}:{})});
    return {...next,priceHistory:history.slice(-LIMIT)};
  }
  function latestChange(ingredient){
    const h=sanitize(ingredient?.priceHistory);
    if(h.length<2||!same(h.at(-1),snapshot(ingredient)))return null;
    const from=normalized(h.at(-2)),to=normalized(h.at(-1));
    if(!from||!to||from.family!==to.family)return {comparable:false};
    const raw=to.cost-from.cost,delta=Math.abs(raw)<=Math.max(Math.abs(from.cost),Math.abs(to.cost))*1e-10?0:raw;
    const pct=from.cost>0?delta/from.cost*100:delta>0?null:0;
    return {comparable:true,from,to,delta,pct,recordedAt:h.at(-1).recordedAt};
  }
  function isAlert(change,limit){
    return !!change?.comparable&&change.delta>0&&(change.pct===null||change.pct+1e-8>=threshold(limit));
  }
  // Only the named ingredient's last cost change, evaluated against today's
  // recipe quantities, other ingredient costs, and selling price.
  function recipeImpact(recipe,ingredientId,change){
    if(!change?.comparable||!Array.isArray(recipe?.lines)||!Number.isFinite(Number(recipe.servings))||Number(recipe.servings)<=0)return null;
    let amount=0;
    for(const line of recipe.lines){
      if(line.ingredient!==ingredientId)continue;
      if(!Object.hasOwn(factors,line.unit)||factors[line.unit][0]!==change.to.family||line.quantity==null||String(line.quantity).trim()===''||!Number.isFinite(Number(line.quantity))||Number(line.quantity)<0)return null;
      amount+=Number(line.quantity)*factors[line.unit][1];
    }
    if(amount<=0)return null;
    const perServing=amount*change.delta/Number(recipe.servings);
    if(!Number.isFinite(perServing))return null;
    const sell=Number(recipe.sell),points=Number.isFinite(sell)&&sell>0?perServing/sell*100:null;
    return {perServing,marginPointLoss:points};
  }
  return {units:factors,LIMIT,DEFAULT_THRESHOLD,threshold,snapshot,normalized,sanitize,record,latestChange,isAlert,recipeImpact};
});
