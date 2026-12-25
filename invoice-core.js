'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.InvoiceCore = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  const aliases = Object.freeze({
    oz:'oz', ounce:'oz', ounces:'oz', lb:'lb', lbs:'lb', pound:'lb', pounds:'lb',
    g:'g', gram:'g', grams:'g', kg:'kg', kilogram:'kg', kilograms:'kg',
    ea:'each', each:'each', pc:'each', pcs:'each', piece:'each', pieces:'each',
    doz:'dozen', dozen:'dozen', 'fl oz':'floz', floz:'floz', cup:'cup', cups:'cup',
    pt:'pt', pint:'pt', pints:'pt', qt:'qt', quart:'qt', quarts:'qt',
    gal:'gal', gallon:'gal', gallons:'gal', ml:'ml', l:'L', liter:'L', liters:'L'
  });
  const unitPatterns = Object.keys(aliases).sort((a,b)=>b.length-a.length).map(s=>s.replace(/ /g,'\\s+')).join('|')+'|1bs?';
  const qty = '(\\d+(?:\\.\\d+)?)';
  const money = '(\\$?\\s*(?:\\d{1,3}(?:,\\d{3})+|\\d+)\\.\\d{2})';
  const single = new RegExp('^(.+?)\\s+'+qty+'\\s+('+unitPatterns+')\\.?\\s+'+money+'\\s*$','i');
  const double = new RegExp('^(.+?)\\s+'+qty+'\\s+('+unitPatterns+')\\.?\\s+'+money+'\\s+'+money+'\\s*$','i');
  function canonicalUnit(value) {
    const key=String(value||'').trim().toLowerCase().replace(/\s+/g,' ').replace(/\.$/,'');
    return Object.hasOwn(aliases,key)?aliases[key]:'';
  }
  function number(value) { return Number(String(value).replace(/[$,\s]/g,'')); }
  function valid(row) {
    return !!String(row.name||'').trim() && String(row.name).length<=160 &&
      String(row.qty).trim()!=='' && Number.isFinite(Number(row.qty)) && Number(row.qty)>0 &&
      row.price!=null && String(row.price).trim()!=='' && Number.isFinite(Number(row.price)) && Number(row.price)>=0 &&
      !!canonicalUnit(row.unit) && String(row.yield).trim()!=='' &&
      Number.isFinite(Number(row.yield)) && Number(row.yield)>0 && Number(row.yield)<=100;
  }
  function suggestions(text) {
    const rows=[], skipped=[];
    for (const raw of String(text||'').slice(0,200000).split(/\r?\n/).slice(0,1500)) {
      const line=raw.replace(/\u00a0/g,' ').trim().replace(/[\t ]+/g,' ');
      if(!line)continue;
      if(rows.length>=100)break;
      if(line.length>260||/^(?:invoice|bill to|ship to|subtotal|sub total|total|tax|sales tax|shipping|freight|discount|balance|amount due|payment|credit|date|page|qty|quantity|description|item\s+(?:quantity|qty|description)|unit price|thank you)(?:\s|:|$)/i.test(line))continue;
      if(/\b\d+\s*[x×]\s*\d+/i.test(line)){skipped.push(line);continue;}
      let m=double.exec(line), unitPrice=null, total;
      if(m){unitPrice=number(m[4]);total=number(m[5]);if(Math.abs(unitPrice*Number(m[2])-total)>0.03){skipped.push(line);continue}}
      else {m=single.exec(line);if(m)total=number(m[4]);}
      if(!m){if(/\d+\.\d{2}\s*$/.test(line))skipped.push(line);continue;}
      // Reject apparent pack-size strings and financial summary lines instead of guessing.
      if(/(?:\d\s*[x×]\s*\d|\b(?:cs|case|cases|pack|packs|pk|box|boxes)\b)\s*$/i.test(m[1])){skipped.push(line);continue;}
      const corrected=/^1bs?$/i.test(m[3]);
      const row={name:m[1].trim(),qty:Number(m[2]),unit:corrected?'lb':canonicalUnit(m[3]),price:total,yield:100,source:line,warning:corrected?'Possible OCR correction: '+m[3]+' → lb. Verify this unit against the original.':'',approved:false};
      if(valid(row))rows.push(row);else skipped.push(line);
    }
    return {rows,skipped:skipped.slice(0,100)};
  }
  // Reassemble positioned PDF glyph runs by baseline. This preserves visual columns
  // better than blindly concatenating all PDF text runs in stream order.
  function pdfLines(items) {
    const groups=[];
    for(const item of items||[]) {
      if(typeof item.str!=='string'||!item.str.trim()||!Array.isArray(item.transform))continue;
      const x=item.transform[4],y=item.transform[5],width=item.width||0;
      if(!Number.isFinite(x)||!Number.isFinite(y))continue;
      let group=groups.find(g=>Math.abs(g.y-y)<2);
      if(!group){group={y,parts:[]};groups.push(group);}
      group.parts.push({x,width,str:item.str});
    }
    return groups.sort((a,b)=>b.y-a.y).map(g=>{
      let line='',end=null;
      for(const p of g.parts.sort((a,b)=>a.x-b.x)){
        if(end!==null && p.x-end>1.2 && !/\s$/.test(line)&&!/^\s/.test(p.str))line+=' ';
        line+=p.str;end=p.x+p.width;
      }
      return line.trim();
    }).filter(Boolean).join('\n');
  }
  return {canonicalUnit,valid,suggestions,pdfLines};
});
