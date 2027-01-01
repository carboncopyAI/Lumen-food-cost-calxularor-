'use strict';
(function(){
const core = typeof module==='object'&&module.exports ? require('../../invoice-core.js') : window.InvoiceCore;
// Offline connector: turns local OCR word boxes into adapter rows.
// Stable IDs p{page}r{row}, original cells, purchase-column anchors from printed headings,
// and conflicts gathered from both OCR readings (raw text and boxed table) of both passes.

const headerKw=/^(?:upc|item|code|sku|qty|quantity|ord|shp|shipped|unit|uom|pack|size|desc|description|brand|retail|extret|gp%?|margin|rate|price|ext|extended|amount|total)$/i;
const clean=s=>String(s||'').replace(/[^a-zA-Z%]/g,'').toLowerCase();

function tokensOf(words){
  return (words||[]).map(w=>{
    const b=w&&w.bbox?w.bbox:w;
    const text=String(w&&w.text||'').trim();
    if(!text||!b||!Number.isFinite(b.x0)||!Number.isFinite(b.y0)||!Number.isFinite(b.x1)||!Number.isFinite(b.y1))return null;
    return {text,x0:b.x0,x1:b.x1,yc:(b.y0+b.y1)/2,h:Math.max(1,b.y1-b.y0)};
  }).filter(Boolean);
}

function groupRows(tokens){
  if(!tokens.length)return [];
  const heights=tokens.map(t=>t.h).sort((a,b)=>a-b);
  const tol=Math.max(6,(heights[Math.floor(heights.length/2)]||16)*0.55);
  tokens.sort((a,b)=>a.yc-b.yc||a.x0-b.x0);
  const rows=[];
  for(const t of tokens){
    let row=rows.find(r=>Math.abs(t.yc-r.y)<=tol);
    if(!row){row={y:t.yc,words:[]};rows.push(row);}
    row.words.push(t);
    row.y=row.words.reduce((s,w)=>s+w.yc,0)/row.words.length;
  }
  rows.sort((a,b)=>a.y-b.y);
  for(const r of rows)r.words.sort((a,b)=>a.x0-b.x0);
  return rows;
}

// Column bands from the header row. Multi-word headings ("Unit Price", "Extended Price", "Item No.") stay one column.
function headerColumns(hw){
  const cols=[];
  for(let i=0;i<hw.length;i++){
    const c=clean(hw[i].text), next=hw[i+1]?clean(hw[i+1].text):'';
    let label=c, x0=hw[i].x0, x1=hw[i].x1;
    if((c==='unit'&&next==='price')||(c==='extended'&&next==='price')||(c==='ext'&&next==='price')||(c==='item'&&/^(no|number)$/.test(next))){
      label=c+' '+next; x1=hw[i+1].x1; i++;
    }
    cols.push({label,x0,x1});
  }
  for(let i=0;i<cols.length;i++){
    cols[i].left=i===0?-Infinity:(cols[i-1].x1+cols[i].x0)/2;
    cols[i].right=i===cols.length-1?Infinity:(cols[i].x1+cols[i+1].x0)/2;
  }
  return cols;
}

function anchorsFrom(cols){
  const anchors={};
  cols.forEach((c,i)=>{
    if(anchors.rate===undefined&&/^(?:unit price|price|rate)$/.test(c.label))anchors.rate=i;
    if(anchors.total===undefined&&/^(?:extended price|extended|ext price|ext|amount)$/.test(c.label))anchors.total=i;
  });
  // Anchors are independent of any proposal: only printed purchase headings define them.
  return anchors;
}

const packRe=/\d{1,4}\s*[x×\/]\s*\d+(?:\.\d+)?\s*(?:lbs?|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l)\b/gi;
function packSignature(text){
  return (String(text||'').match(packRe)||[]).map(s=>s.toLowerCase().replace(/\s+/g,'').replace('×','x')).sort().join(',');
}
function pricesOf(text){
  return (String(text||'').match(/\d+[.,]\d{2}\b/g)||[]).map(t=>t.replace(',','.'));
}

// readings: [{words, text}] for each OCR pass of this page (first pass and retry), in order.
function pageRows(page, readings, parser){
  const primary=readings.find(r=>groupRows(tokensOf(r.words)).some(row=>row.words.filter(w=>headerKw.test(clean(w.text))).length>=3))||readings[0]||{words:[]};
  const rows=groupRows(tokensOf(primary.words));
  let headerIdx=-1;
  for(let i=0;i<rows.length;i++){
    if(rows[i].words.filter(w=>headerKw.test(clean(w.text))).length>=3){headerIdx=i;break;}
  }
  const cols=headerIdx>=0?headerColumns(rows[headerIdx].words):[];
  const anchors=anchorsFrom(cols);
  const out=[];
  const start=headerIdx>=0?headerIdx+1:0;
  for(let i=start;i<rows.length;i++){
    const words=rows[i].words;
    const line=words.map(w=>w.text).join(' ');
    if(!/[A-Za-z]{3}/.test(line))continue;
    let cells;
    if(cols.length){
      cells=cols.map(()=>[]);
      for(const w of words){
        const xc=(w.x0+w.x1)/2;
        const ci=cols.findIndex(c=>xc>=c.left&&xc<c.right);
        cells[ci<0?cols.length-1:ci].push(w.text);
      }
      cells=cells.map(c=>c.join(' '));
    }else cells=words.map(w=>w.text);
    out.push({id:'p'+page+'r'+(out.length+1),cells,anchors:{...anchors},columns:cols.map(c=>c.label),line,conflict:false,readings:[line]});
  }
  // Conflicts from both readings of every pass: a line with the same item code or same leading quantity
  // and description whose pack expressions or billed prices differ, or that the parser marks pack-conflict.
  const codeOf=s=>{const m=/^(?:\d{8,14}\s+)?(\d{4,8})\b/.exec(String(s).trim());return m?m[1]:'';};
  const evidence=[];
  for(const r of readings){
    for(const l of String(r.text||'').split(/\r?\n/))if(l.trim())evidence.push(l.trim());
    for(const row of groupRows(tokensOf(r.words)))evidence.push(row.words.map(w=>w.text).join(' '));
  }
  for(const row of out){
    const s=parser.suggestions(row.line);
    if(s.rows.some(x=>x.verification&&x.verification.code==='pack-conflict'))row.conflict=true;
    const code=codeOf(row.line);
    const mine=packSignature(row.line);
    for(const e of evidence){
      const parts=e.split(/\s+\/\s+|\s+\|\|\s+/);
      for(const part of parts){
        if(code&&codeOf(part)!==code)continue;
        if(!code)continue;
        const ps=packSignature(part);
        if(ps&&mine&&ps!==mine)row.conflict=true;
        // Another reading of this item whose own packs disagree is a conflict even if this reading shows no pack.
        const found=ps?ps.split(','):[];
        if(found.length>1&&new Set(found).size>1)row.conflict=true;
        const pr=parser.suggestions(part);
        if(pr.rows.some(x=>x.verification&&x.verification.code==='pack-conflict'))row.conflict=true;
        if(parts.length>1)row.conflict=true;
        if(!row.readings.includes(part))row.readings.push(part);
      }
      if(/^CONFLICT\b/.test(e)&&code&&e.includes(code))row.conflict=true;
    }
  }
  return out.map(({line,readings:rd,...rest})=>({...rest,evidence:rd}));
}

// Only rows the local parser did not verify are sent for help.
function unclearRows(rows, localText, parser){
  const p=parser.suggestions(localText||'');
  const verified=new Set(p.rows.filter(r=>parser.batchReady(r)).map(r=>String(r.productId||'').split(':').pop()).filter(Boolean));
  const verifiedNames=new Set(p.rows.filter(r=>parser.batchReady(r)).map(r=>String(r.name||'').toLowerCase()));
  return rows.filter(r=>{
    const code=(/^(?:\d{8,14}\s+)?(\d{4,8})\b/.exec(r.cells.join(' ').trim())||[])[1];
    if(code&&verified.has(code))return false;
    if(!code&&r.cells.some(c=>verifiedNames.has(c.toLowerCase())))return false;
    return true;
  });
}

// Simulated response: proposes column roles from the printed headings only. Never invents values.
function simulateResponse(rows){
  const find=(r,labels)=>{const i=(r.columns||[]).findIndex(c=>labels.includes(c));return i<0||!String(r.cells[i]||'').trim()?null:i;};
  return JSON.stringify(rows.map(r=>({
    id:r.id,kind:'product',
    quantity:find(r,['qty','quantity','shp','shipped']),
    unit:find(r,['unit','uom']),
    description:find(r,['description','desc']),
    pack:find(r,['pack']),
    rate:r.anchors&&Number.isInteger(r.anchors.rate)?r.anchors.rate:null,
    total:r.anchors&&Number.isInteger(r.anchors.total)?r.anchors.total:null
  })));
}

// Review-only session. Responses apply only to the scan generation and text they were requested for.
function createSession(){
  let current=null, cancelled=false;
  return {
    start(generation,text,rows){current={generation,text,rows};cancelled=false;},
    cancel(){cancelled=true;},
    apply(generation,text,response,adapterReview){
      if(cancelled)return {applied:false,reason:'cancelled'};
      if(!current||generation!==current.generation||text!==current.text)return {applied:false,reason:'stale'};
      const results=adapterReview(current.rows.map(({columns,evidence,...r})=>r),response);
      return {applied:true,results:results.map(x=>({...x,approved:false}))};
    }
  };
}

if(typeof module==='object'&&module.exports)module.exports={pageRows,unclearRows,headerColumns,anchorsFrom,simulateResponse,createSession};else window.InvoiceAssistConnect=Object.freeze({pageRows,unclearRows,simulateResponse,createSession});
})();
