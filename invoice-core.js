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
  const pack = new RegExp('^(.+?)\\s+'+qty+'\\s+(cases?|cs|packs?|pk|boxes?)\\s+(?:(\\d+)\\s*[x×]\\s*)?'+qty+'\\s+('+unitPatterns+')\\.?\\s+'+money+'(?:\\s+'+money+')?\\s*$','i');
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
  // A supplier SKU is meaningful only within its explicitly named supplier.
  function supplierKey(value) { return String(value||'').trim().toLowerCase().replace(/\s+/g,' '); }
  function skuKey(value) { return String(value||'').trim(); }
  function nameKey(value) { return String(value||'').trim().toLowerCase().replace(/\s+/g,' '); }
  function validSku(sku) { return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(skuKey(sku)); }
  function refs(item) {
    return Array.isArray(item?.supplierRefs)?item.supplierRefs.filter(r=>r&&typeof r.supplier==='string'&&r.supplier.length<=80&&supplierKey(r.supplier)&&validSku(r.sku)):[];
  }
  function hasRef(item,supplier,sku) {
    return !!supplierKey(supplier)&&validSku(sku)&&refs(item).some(r=>supplierKey(r.supplier)===supplierKey(supplier)&&skuKey(r.sku)===skuKey(sku));
  }
  function dimension(unit) {
    const u=canonicalUnit(unit);
    if(['oz','lb','g','kg'].includes(u))return 'weight';
    if(['each','dozen'].includes(u))return 'count';
    return u?'volume':'';
  }
  function compatible(a,b) { return !!dimension(a)&&dimension(a)===dimension(b); }
  function matchIngredient(row,inventory,supplier='') {
    const names=inventory.filter(i=>nameKey(i.name)===nameKey(row.name)&&nameKey(row.name));
    const codes=inventory.filter(i=>hasRef(i,supplier,row.sku));
    if(codes.length>1||names.length>1||codes.length===1&&names.length===1&&codes[0].id!==names[0].id)
      return {id:'',reason:'Conflicting or duplicate match. Choose manually.'};
    const found=codes[0]||names[0];
    if(!found)return {id:'',reason:'No saved match; create new or choose manually.'};
    if(!compatible(found.unit,row.unit))return {id:'',reason:'Match has incompatible units. Verify the invoice.'};
    return {id:found.id,reason:codes.length?'Saved supplier SKU match':'Exact ingredient name match'};
  }
  const headerPrefixRe=/^(?:invoice|bill to|ship to|subtotal|sub total|merchandise subtotal|merchandise sub total|total|totals\s+for|final\s+total[s]?|tax|sales tax|shipping|freight|discount|allowance|promo\s+allowance|balance|amount due|payment|credit|date|page|qty|quantity|description|item\s+(?:quantity|qty|description|no\.?|code|#)|upc\b|unit price|extended\s+price|thank you)(?:\s|:|$)/i;
  const summaryLex=new Set(['total','totals','totale','subtotal','sub','tax','taxable','nontaxable','non','charge','charges','surcharge','surcharges','fee','fees','discount','discounts','allowance','allowances','freight','credit','credits','shipping','deposit','deposits','balance','invoice','amount','due','payment','summary','page','bill','ship','merchandise','final','sales','promo']);
  function matchesCents(qty,rate,total){
    return qty>0&&rate>0&&total>0&&Math.round(qty*rate*100+1e-7)===Math.round(total*100);
  }
  // Identity keeps size and variant tokens (2, 2%, 1%) that a fuzzy word overlap would erase.
  function identityKey(name){
    return String(name||'').toLowerCase().replace(/[^a-z0-9%]+/g,' ').replace(/\s+/g,' ').trim();
  }
  const packNoise=new Set(['lb','lbs','oz','kg','g','ct','ea','each','cs','case','cases','pk','pack','packs','gal','gallon','ml','lt','l','qt','pt','dozen','box','boxes']);
  // Same product only when the extra words are pack-size noise. A variant token such as 2% stays distinct.
  function sameProductName(a,b){
    const ak=identityKey(a),bk=identityKey(b);
    if(!ak||!bk)return false;
    if(ak===bk)return true;
    const at=ak.split(' '),bt=bk.split(' ');
    const short=at.length<=bt.length?at:bt,long=at.length<=bt.length?bt:at;
    const rest=long.slice();
    for(const token of short){
      const i=rest.indexOf(token);
      if(i<0)return false;
      rest.splice(i,1);
    }
    return rest.every(token=>packNoise.has(token)||/^\d+$/.test(token));
  }
  function summaryWords(text){
    return identityKey(text).split(' ').filter(w=>w&&!/^\d+$/.test(w));
  }
  function isSummaryLabel(text){
    const words=summaryWords(text);
    return words.length>0&&words.every(w=>summaryLex.has(w));
  }
  function isDepositLabel(name){
    return /^(?:bottle |keg |container |case )?deposits?$/.test(identityKey(name));
  }
  function looksLikePurchase(line){
    return /\b(?:ea|each|lb|lbs|kg|cs|case|cases|oz|gal|gallon|ml|qt|pt|dozen|floz|fl oz)\b/i.test(line)&&/\d+[.,]\d{2}/.test(line);
  }
  function isHeaderLine(line){
    return !looksLikePurchase(line)&&headerPrefixRe.test(String(line||'').trim());
  }
  // Sales-tax and container-deposit charges, including prefixed forms such as
  // "Sales Tax NY" or "State Bottle Deposit". Product names that merely contain
  // "tax" or "deposit" (Tax Forms, Deposit Slip Paper) do not match.
  function isTaxOrDepositCharge(name){
    let s=identityKey(name).replace(/^(?:\d+\s+)?(?:ea|each|cs|case|lb|lbs)\s+/,'');
    s=s.replace(/^(?:state|county|city|local)\s+/,'');
    return /^sales tax(?:\s+[a-z]{2})?$/.test(s)||/^(?:bottle|keg|container|can|case)?\s*deposits?(?:\s+(?:charge|fee))?$/.test(s.trim());
  }
  const departmentWords=new Set(['produce','dairy','meat','meats','grocery','groceries','frozen','bakery','deli','seafood','beverage','beverages','dry','perishable','perishables','supplies','paper','chemical','chemicals','poultry','pork','beef','disposables','foodservice','refrigerated','snacks','candy','bread']);
  // A department/section rollup names a department (optionally with total words)
  // and carries financial columns, with no product description.
  function isDepartmentTotal(line){
    const clean=String(line||'').replace(/[|]/g,' ').replace(/\s+/g,' ').trim();
    if(/\b(?:ea|each|lb|lbs|kg|cs|case|oz|ct|pk)\b/i.test(clean))return false;
    if((clean.match(/\d+[.,]\d{2}\b/g)||[]).length<2)return false;
    const words=clean.toLowerCase().replace(/[^a-z]+/g,' ').trim().split(' ').filter(Boolean);
    if(!words.some(w=>departmentWords.has(w)))return false;
    return words.every(w=>departmentWords.has(w)||['total','totals','totale','subtotal','section','dept','department'].includes(w));
  }
  function isContactOrTermsLine(line){
    const s=String(line||'').trim();
    if(!s)return false;
    if(/\S+@\S+\.\S+|\b(?:www\.|https?:\/\/)/i.test(s))return true;
    if(/\b(?:tel|telephone|phone|ph|fax)\s*[:.#]?\s*\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/i.test(s)||/\(\d{3}\)\s*\d{3}[-.]\d{4}/.test(s))return true;
    if(/\b(?:case\s+allowance|promo\s+allowance|billback|rebate)\b/i.test(s)||/^allowances?\b/i.test(s))return true;
    if(looksLikePurchase(s))return false;
    if(/\b(?:payment\s+terms?|terms\s*:|net\s+\d{1,3}\b|due\s+on\s+receipt|remit\s+to|make\s+checks?\s+payable|routing\s*#|account\s*#|past\s+due|late\s+fee|finance\s+charge)\b/i.test(s))return true;
    if(/\b(?:p\.?\s*o\.?\s*box\s+\d+|suite\s+\d+)\b/i.test(s)||/,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/.test(s))return true;
    return false;
  }
  function isNonProductName(name){
    const s=String(name||'').trim();
    if(!/[A-Za-z]{2}/.test(s))return true;
    if(isInvoiceCharge(s)||isDepositLabel(s)||isTaxOrDepositCharge(s))return true;
    return isSummaryLabel(s);
  }
  function stampVerification(row,code,centsMatched){
    const matched=!!centsMatched;
    row.verification={code,centsMatched:matched,batchReady:code==='cents'&&matched};
    return row;
  }
  function batchReady(row){
    const v=row&&row.verification;
    return !!(v&&v.batchReady===true&&v.centsMatched===true&&v.code==='cents'&&!row.needsReview&&!row.needsCorrection&&!row.edited&&!row.saved&&valid(row)&&Number(row.price)>0);
  }
  function stripTrailingArtifacts(text){
    let s=String(text||'').trim();
    s=s.replace(/(\d+[.,]\d{2})\s*(?:[;:.,\]\}\)\*#|\-_~=]+|\b[A-Za-z]{1,2}\b(?:\s+[A-Za-z|]{1,2})?)+\s*$/,'$1');
    return s.trim();
  }
  function normKey(name){
    return String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  }
  function normSourceLine(line){
    return stripTrailingArtifacts(String(line||'').replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim()).toLowerCase();
  }
  function extractPriceTokens(line){
    return (String(line||'').match(/\d+[.,]\d{2}/g)||[]).map(t=>Number(t.replace(',','.')).toFixed(2));
  }
  function cleanProductName(raw){
    return String(raw||'')
      .replace(/^[^A-Za-z0-9]+/,'')
      .replace(/[^A-Za-z0-9)%\/]+$/,'')
      .replace(/\s+/g,' ')
      .trim();
  }
  function isPlausibleText(name,line,allowBrokenPrice){
    const cleaned=cleanProductName(name);
    if(isNonProductName(cleaned))return false;
    const raw=String(line||'').trim();
    const priceRe=allowBrokenPrice?/(?:^|\s)\$?\d{1,5}(?:[.,]\d{1,2}|\s\d{2})(?:\s|$|[^\d])/:(/(?:^|\s)\$?\d{1,5}[.,]\d{2}(?:\s|$|[^\d])/);
    if(!priceRe.test(raw))return false;
    const rawNonSpace=raw.replace(/\s+/g,'');
    const rawAlnum=(rawNonSpace.match(/[A-Za-z0-9]/g)||[]).length;
    if(!rawNonSpace.length||rawAlnum/rawNonSpace.length<0.55)return false;
    const nameNonSpace=cleaned.replace(/\s+/g,'');
    const letters=(nameNonSpace.match(/[A-Za-z]/g)||[]).length;
    if(letters<3||letters/nameNonSpace.length<0.45)return false;
    const alphaWords=cleaned.match(/[A-Za-z]+/g)||[];
    const realWords=alphaWords.filter(w=>w.length>=3&&/[AEIOUYaeiouy]/.test(w));
    if(!realWords.length)return false;
    const tinyWords=alphaWords.filter(w=>w.length<=2).length;
    if(alphaWords.length>=3&&tinyWords/alphaWords.length>0.5)return false;
    return true;
  }
  function makeUnresolved(line,name,warning,productId=''){
    if(!isPlausibleText(name,line,false))return null;
    return {name:cleanProductName(name),qty:'',unit:'',price:'',yield:100,sku:'',productId,source:line,
      warning:warning||'Could not verify quantity, unit or price. Check the source text against the photo and enter exact amounts.',
      approved:false,needsReview:true,verification:{code:'review',centsMatched:false,batchReady:false}};
  }
  function makeCorrection(line,name,warning,productId=''){
    if(!isPlausibleText(name,line,true))return null;
    return {name:cleanProductName(name),qty:'',unit:'',price:'',yield:100,sku:'',productId,source:line,
      warning:warning||'Needs correction: damaged OCR line (identifier, unit, or price). Check original text against the photo and enter exact amounts.',
      approved:false,needsReview:true,needsCorrection:true,verification:{code:'correction',centsMatched:false,batchReady:false}};
  }
  function extractDamagedName(line){
    const clean=stripTrailingArtifacts(line.replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim());
    // Strip damaged leading codes/qty/unit/pack/extRet and trailing retail/GP%/broken prices.
    let guess=clean
      .replace(/^[^A-Za-z]*(?:[\d?]{4,14}\s+)+/,'')
      .replace(/^(?:\d{1,5}(?:\.\d{1,4})?\s+)?(?:[A-Za-z?$]{1,4}\s+)?(?:\d{1,4}\s+)?(?:\$?\d*[.,]\d{1,2}\s+)?/,'')
      .replace(/\s+\$?\d+[.,]\d{1,4}(?:\s+\$?\d+(?:[.,]\d{1,2}|\s+\d{2})?)*$/,'')
      .replace(/\s+\d{1,4}\s+\d{2}$/,'')
      .replace(/\s+\d+(?:\.\d+)?\s*(?:lb|lbs|oz|kg|g|each|ea|cs|case|cases|pack|packs|pk|box|boxes|x\s*\d+.*)?$/i,'');
    return cleanProductName(guess);
  }
  function correctionCandidate(line,reason){
    const clean=stripTrailingArtifacts(line.replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim());
    if(isHeaderLine(clean)||isInvoiceCharge(clean)||isContactOrTermsLine(clean))return null;
    const upc=/^[^0-9]{0,5}(\d{10,14})\s+[=, ]*(\d{4,8})\b/.exec(clean);
    const productId=upc?(upc[1]+':'+upc[2]):'';
    return makeCorrection(line,extractDamagedName(line),reason,productId);
  }
  function purchaseColumns(line){
    const clean=stripTrailingArtifacts(line.replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim());
    const upcCodes=/^[^0-9]{0,5}(\d{10,14})\s+[=, ]*(\d{4,8})\s+(.+)$/i.exec(clean);
    const itemCodes=!upcCodes?/^[^0-9]{0,5}(\d{4,8})\s+(?:(\d{1,5}(?:\.\d{1,4})?)\s+)?(\d{1,5}(?:\.\d{1,4})?\s+(?:EA|EACH|BA|FA|E4|C5|GS|LB|LBS|KG|CS|CASE)\b.+)$/i.exec(clean):null;
    const hasCodes=!!(upcCodes||itemCodes);
    const productId=upcCodes?(upcCodes[1]+':'+upcCodes[2]):itemCodes?itemCodes[1]:'';
    const body=upcCodes?upcCodes[3]:itemCodes?itemCodes[3]:clean;
    const front=/^(\d{1,5}(?:\.\d{1,4})?)\s+(EA|EACH|BA|FA|E4|C5|GS|LB|LBS|KG|CS|CASE)\s+(.+)$/i.exec(body);
    if(!front){
      if(upcCodes){
        const rest=upcCodes[3];
        if(isInvoiceCharge(rest)||isSummaryLabel(rest)||isHeaderLine(rest))return null;
        if(/\d+[.,]\d{1,2}|\d+\s+\d{2}/.test(rest)&&/[A-Za-z]{3}/.test(rest)){
          const guessName=extractDamagedName(line);
          const hasBrokenFinal=!/\d+[.,]\d{2}\s*$/.test(rest);
          if(hasBrokenFinal){
            const c=makeCorrection(line,guessName,'Needs correction: damaged quantity, unit, or final price. Check original text against the photo.',productId);
            if(c)return {correction:c};
          }
          const u=makeUnresolved(line,guessName,'Quantity or unit could not be read cleanly. Enter exact values from the photo.',productId);
          if(u)return {unresolved:u};
          const c=makeCorrection(line,guessName,'Needs correction: damaged quantity, unit, or final price. Check original text against the photo.',productId);
          if(c)return {correction:c};
        }
        return null;
      }
      return undefined;
    }
    const qty=Number(front[1]),kind=front[2].toUpperCase();
    const pair=/^(.+?)\s+\$?\s*(\d+[.,]\d{2,4})\.?\s+\$?\s*(\d+[.,]\d{2})[;:., ]*$/i.exec(front[3]);
    let name=pair?pair[1]:front[3],packCount;
    if(upcCodes){
      const middle=/^(\S{1,6})\s+\$?\d*[.,]\d{2}\s+(.+?)\s+\$?\d*[.,]\d{2}\s+\S{1,7}$/.exec(name);
      if(middle){
        packCount=Number(middle[1]);name=middle[2];
      }else{
        const lead=/^(\d{1,4})\s+(?:\$?\d*[.,]\d{2}\s+)?(.+)$/.exec(name);
        if(lead){packCount=Number(lead[1]);name=lead[2];}
        name=name.replace(/\s+\$?\d*[.,]\d{2}(?:\s+\d*[.,]?\d+%?)?$/,'').trim();
      }
    }
    let explicitPack=null;
    const packExpr=/(?:^|\s)(\d{1,4})\s*[x×]\s*(\d+(?:\.\d+)?)\s*(lb|lbs|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l)\b/i;
    if(upcCodes){
      const leadPack=/^(\d{1,4}\s*[x×]\s*\d+(?:\.\d+)?\s*(?:lb|lbs|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l))\s+(?:\$?\d*[.,]\d{2}\s+)?(.+)$/i.exec(name);
      if(leadPack){
        const pm=packExpr.exec(leadPack[1]);
        if(pm)explicitPack={perCase:Number(pm[1]),size:Number(pm[2]),unit:pm[3].toUpperCase()==='CT'?'each':canonicalUnit(pm[3])};
        name=leadPack[2].replace(/\s+\$?\d*[.,]\d{2}(?:\s+\d*[.,]?\d+%?)?$/,'').trim();
      }
    }else if(itemCodes){
      const leadPack=/^(\d{1,4}\s*[x×]\s*\d+(?:\.\d+)?\s*(?:lb|lbs|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l))\s+(.+)$/i.exec(name);
      if(leadPack&&/[A-Za-z]{2}/.test(leadPack[2])){
        const pm=packExpr.exec(leadPack[1]);
        if(pm)explicitPack={perCase:Number(pm[1]),size:Number(pm[2]),unit:pm[3].toUpperCase()==='CT'?'each':canonicalUnit(pm[3])};
        name=leadPack[2].replace(/\s+\$?\d*[.,]\d{2}(?:\s+\d*[.,]?\d+%?)?$/,'').trim();
      }else{
        const lead=/^(\d{1,4})\s+(?:(?:CT|LB|LBS|KG|OZ|EA|PK|CS)\s+)?(.+)$/i.exec(name);
        if(lead&&/[A-Za-z]{2}/.test(lead[2])){packCount=Number(lead[1]);name=lead[2];}
        name=name.replace(/\s+\$?\d*[.,]\d{2}(?:\s+\d*[.,]?\d+%?)?$/,'').trim();
      }
    }
    if(!explicitPack&&(kind==='CS'||kind==='CASE')){
      const pm=packExpr.exec(name);
      if(pm)explicitPack={perCase:Number(pm[1]),size:Number(pm[2]),unit:pm[3].toUpperCase()==='CT'?'each':canonicalUnit(pm[3])};
    }
    // Collect every pack expression on the line (N x M unit, N/M unit, structured pack columns).
    // If they disagree on the total normalized quantity, the billed cents cannot say which pack is right.
    let packConflict=false;
    {
      const packAll=/(\d{1,4})\s*[x×\/]\s*(\d+(?:\.\d+)?)\s*(lbs?|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l)\b/gi;
      const toBase=(n,u)=>{
        const cu=u.toUpperCase()==='CT'?'each':canonicalUnit(u);
        // One base per dimension: grams for weight, millilitres for volume, each for count.
        const f={lb:453.59237,oz:28.349523125,kg:1000,g:1,each:1,gal:3785.411784,qt:946.352946,pt:473.176473,l:1000,ml:1}[String(cu).toLowerCase()];
        return {dim:dimension(cu),base:f?n*f:n,known:!!f};
      };
      const seen=[];let unknownPack=false;
      for(const m of String(line).matchAll(packAll)){
        const per=Number(m[1]),size=Number(m[2]);
        if(!(per>0)||!(size>0))continue;
        const conv=toBase(per*size,m[3]);
        if(!conv.known)unknownPack=true;
        seen.push(conv);
      }
      if(unknownPack&&seen.length)packConflict=true;
      else if(seen.length>1){
        const first=seen[0];
        packConflict=seen.some(s=>s.dim!==first.dim||Math.abs(s.base-first.base)>1e-6*Math.max(1,first.base));
      }
    }
    name=cleanProductName(name);
    if(isNonProductName(name))return null;
    if(!pair||qty<=0){
      // Discard the damaged numeric tail only for naming, never for pricing.
      if(!pair)name=cleanProductName(name.replace(/\s+(?:[+$]?\d+[.,]\d{1,2}|\+\d+)\s+.*$/,'').replace(/\s+\$?\d+[.,]\d{1,2}\s*$/,''));
      const reliableUnit=(kind==='EA'||kind==='EACH'||kind==='LB'||kind==='LBS'||kind==='KG')?canonicalUnit(kind):'';
      const hasReliableQtyUnit=qty>0&&!!reliableUnit;
      const msg=hasReliableQtyUnit?'Price missing or unreadable — enter the line total from the photo.':'Unit price and extended total could not both be verified. Check the photo and enter exact amounts.';
      const item=makeUnresolved(line,name,msg,productId)||makeCorrection(line,name,msg,productId);
      if(item){
        if(hasReliableQtyUnit){item.qty=qty;item.unit=reliableUnit;}
        return item.needsCorrection?{correction:item}:{unresolved:item};
      }
      return null;
    }
    const rate=Number(pair[2].replace(',','.')),price=Number(pair[3].replace(',','.'));
    if(!matchesCents(qty,rate,price)){
      const u=makeUnresolved(line,name,'Billed quantity × unit price does not match the printed total. Check the photo and enter exact amounts.',productId);
      return u?{unresolved:u}:null;
    }
    const isCase=kind==='CS'||kind==='CASE';
    const row={name,qty,billedQty:qty,billedUnit:isCase?'case':canonicalUnit(kind),unit:canonicalUnit(kind),price,yield:100,sku:'',productId,source:line,approved:false,
      warning:'Check the item and the two prices against the photo.',printedRate:rate};
    let code='cents';
    if(kind==='BA'||kind==='FA'||kind==='E4'||kind==='C5'||kind==='GS'){
      if(!hasCodes)return null;
      row.unit='';row.billedUnit='';row.warning='Unit unclear. Tap the item to confirm its unit.';code='unit-unclear';
    }else if(isCase){
      const size=/(?:^|\s)(\d+)\s*(CT|LB|LBS|KG)$/i.exec(name);
      if(packConflict){
        row.qty='';row.unit='';
        row.warning='Pack sizes conflict — confirm quantity';
        code='pack-conflict';
      }else if(explicitPack&&Number.isSafeInteger(qty)&&Number.isSafeInteger(explicitPack.perCase)&&explicitPack.perCase>0&&explicitPack.size>0&&explicitPack.unit&&(dimension(explicitPack.unit)!=='count'||Number.isSafeInteger(explicitPack.size))){
        const totalQty=Number((qty*explicitPack.perCase*explicitPack.size).toPrecision(12));
        row.qty=totalQty;row.unit=explicitPack.unit;
        row.packSize=explicitPack.perCase+' × '+explicitPack.size+' '+explicitPack.unit;
        row.warning='Check the item and the two prices against the photo.';
        code='cents';
      }else if(size&&Number(size[1])===packCount&&packCount>0){
        row.qty=qty*packCount;row.unit=size[2].toUpperCase()==='CT'?'each':canonicalUnit(size[2]);
        row.packSize=packCount+' '+size[2].toUpperCase();
        row.warning='Check the case size before saving.';
        code='case-size';
      }else{
        row.qty='';row.unit='';
        if(upcCodes&&Number.isSafeInteger(packCount)&&packCount>1&&packCount<=1000&&
           Number.isSafeInteger(qty)&&qty>0&&qty*packCount<=100000)row.caseCountOption=qty*packCount;
        row.warning=qty+' case(s). Tap the item to enter total weight or count and unit.';
        code='case-open';
      }
    }
    stampVerification(row,code,true);
    return {row};
  }
  function unresolvedCandidate(line,reason){
    const clean=stripTrailingArtifacts(line.replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim());
    if(isHeaderLine(clean)||isInvoiceCharge(clean)||isContactOrTermsLine(clean))return null;
    let guess=clean
      .replace(/^[^A-Za-z]*(?:\d{4,14}\s+)+/,'')
      .replace(/^(?:\d{1,5}(?:\.\d{1,4})?\s+)?(?:EA|EACH|CS|CASE|LB|LBS|KG|OZ|PK|BX|CT)\s+/i,'')
      .replace(/\s+\$?\d+[.,]\d{2,4}(?:\s+\$?\d+[.,]\d{2})*$/,'')
      .replace(/\s+\d+(?:\.\d+)?\s*(?:lb|lbs|oz|kg|g|each|ea|cs|case|cases|pack|packs|pk|box|boxes|x\s*\d+.*)?$/i,'');
    const upc=/^[^0-9]{0,5}(\d{10,14})\s+[=, ]*(\d{4,8})\b/.exec(clean);
    const productId=upc?(upc[1]+':'+upc[2]):'';
    return makeUnresolved(line,guess,reason||'Line could not be verified automatically. Check the source text against the photo and enter exact amounts.',productId);
  }
  function isInvoiceCharge(line) {
    let text=String(line||'').replace(/^SKU\s+[A-Za-z0-9][A-Za-z0-9._/-]{0,63}\s*\|\s*/i,'');
    text=text.replace(/^(?:[^A-Za-z]{0,6}\d[\d\s.,=-]*?)(?=[A-Za-z])/,'');
    text=stripTrailingArtifacts(text);
    const words=text.toLowerCase().replace(/[^a-z]+/g,' ').trim().split(' ').filter(Boolean);
    if(!words.length)return false;
    const charge=new Set(['surcharge','surcharges','surchg','surch','charge','charges','chg','fee','fees']);
    const context=new Set(['fuel','energy','delivery']);
    const filler=new Set(['and','or','the','of','for','per','a','x',...Object.keys(aliases).flatMap(k=>k.split(' ')),'cs','case','cases','pack','packs','pk','box','boxes','ea']);
    if(!words.some(w=>charge.has(w)))return false;
    if(!words.some(w=>context.has(w))&&!words.every(w=>charge.has(w)||filler.has(w)))return false;
    return words.every(w=>charge.has(w)||context.has(w)||filler.has(w));
  }
  function suggestions(text) {
    let rows=[];const unresolved=[], corrections=[], skipped=[];const input=String(text||''),lines=input.slice(0,200000).split(/\r?\n/);
    let truncated=input.length>200000||lines.length>1500;
    // A column explicitly labeled Lot is not a product identifier.
    // A column explicitly labeled Lot is not a product identifier. Scoped to the table whose header says so.
    let lotLeading=false;
    const lotHeaderRe=/^\s*lot\b/i;
    const headerLike=l=>/\b(qty|quantity|unit|description|desc)\b/i.test(l)&&/[a-z]{3}/i.test(l)&&!/\d+[.,]\d{2}/.test(l);
    const dropLot=line=>lotLeading?String(line).replace(/^(\s*)\d{4,14}\s+(?=\d)/,'$1'):line;
    const seenExactLines=new Set();
    const seenProductIds=new Map();
    const seenRowNamePrices=new Set();
    const seenRowIdentities=[];
    function clearBatch(row){
      if(row?.verification)row.verification={...row.verification,batchReady:false};
    }
    function addRow(row,uncertainDup){
      const lineK=normSourceLine(row.source);
      if(seenExactLines.has(lineK))return;
      seenExactLines.add(lineK);
      if(uncertainDup){
        const note=' Possible duplicate / uncertain identity — verify against the photo.';
        if(!/uncertain identity|Possible duplicate/.test(row.warning))row.warning=(row.warning||'')+note;
        clearBatch(row);
      }
      const pid=row.productId||'';
      if(pid&&seenProductIds.has(pid)){
        const prev=rows[seenProductIds.get(pid)];
        const note=' Possible duplicate or conflicting reading — verify against the photo.';
        if(prev&&!/Possible duplicate/.test(prev.warning))prev.warning=(prev.warning||'')+note;
        if(!/Possible duplicate/.test(row.warning))row.warning=(row.warning||'')+note;
        clearBatch(prev);clearBatch(row);
      }else if(pid){
        seenProductIds.set(pid,rows.length);
      }
      const nameK=identityKey(row.name);
      if(nameK){
        seenRowNamePrices.add(nameK+'|'+Number(row.price).toFixed(2));
        seenRowIdentities.push({pid,nameK});
      }
      rows.push(row);
    }
    for (const raw of lines.slice(0,1500)) {
      let line=raw.replace(/\u00a0/g,' ').trim().replace(/[\t ]+/g,' ');
      if(!line)continue;
      if(rows.length>=100){truncated=true;break;}
      if(line.length>260){skipped.push(line.slice(0,260)+'…');continue;}
      if(/^CONFLICT\s*\|\s*/i.test(line)){
        const parts=line.replace(/^CONFLICT\s*\|\s*/i,'').split(/\s*\|\|\s*/);
        const first=parts[0]||line;
        let u=unresolvedCandidate(first,'Conflicting OCR readings between passes. Check the photo and enter exact amounts.');
        if(!u){
          // A short name beside a pack expression ("8x1LB Tea") can fail the name check; retry without the pack tokens.
          const noPack=first.replace(/\b\d{1,4}\s*[x×\/]\s*\d+(?:\.\d+)?\s*(?:lbs?|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l)\b/gi,' ').replace(/\s+/g,' ').trim();
          u=unresolvedCandidate(noPack,'Conflicting OCR readings between passes. Check the photo and enter exact amounts.');
        }
        if(u)u.source=parts.join(' / ');
        if(u){u.source=parts.join(' / ');unresolved.push(u);}
        skipped.push(line);
        continue;
      }
      let uncertainDup=false;
      if(/^UNCERTAIN_DUP\s*\|\s*/i.test(line)){
        uncertainDup=true;
        line=line.replace(/^UNCERTAIN_DUP\s*\|\s*/i,'').trim();
      }
      // A department rollup has a short department code and a run of
      // financial columns, without a purchase unit or supplier identifier.
      if(/^[^a-z0-9]*final\s+totale?\b/i.test(line)||/^\d{1,3}\s+tots?\s+for\b/i.test(line))continue;
      if(isDepartmentTotal(line))continue;
      if(isContactOrTermsLine(line))continue;
      if(isHeaderLine(line)||(headerLike(line)&&lotHeaderRe.test(line))){if(headerLike(line))lotLeading=lotHeaderRe.test(line);continue;}
      if(isInvoiceCharge(line))continue;
      if(isTaxOrDepositCharge(line.replace(/\s+\$?\d+(?:[.,]\d+)?(?:\s+\$?\d+(?:[.,]\d+)?)*\s*$/,'')))continue;
      const columns=purchaseColumns(dropLot(line));
      if(columns&&lotLeading){for(const k of ['row','unresolved','correction'])if(columns[k])columns[k].source=line;}
      if(columns!==undefined){
        if(columns&&columns.row){addRow(columns.row,uncertainDup);}
        else if(columns&&columns.unresolved){unresolved.push(columns.unresolved);skipped.push(line);}
        else if(columns&&columns.correction){corrections.push(columns.correction);skipped.push(line);}
        else if(columns===null){if(!isNonProductName(line))skipped.push(line);}
        continue;
      }
      const tagged=/^SKU\s+([A-Za-z0-9][A-Za-z0-9._/-]{0,63})\s*\|\s*(.+)$/i.exec(line);
      const body=tagged?tagged[2]:line,sku=tagged?tagged[1]:'';
      const packed=pack.exec(body);
      let row;
      if(packed){
        const cases=Number(packed[2]),perCase=Number(packed[4]||1),size=Number(packed[5]),unit=canonicalUnit(packed[6]);
        const total=number(packed[8]||packed[7]);
        const quantity=cases*perCase*size;
        if(!Number.isSafeInteger(cases)||cases<=0||!Number.isSafeInteger(perCase)||perCase<=0||size<=0||
          !unit||!Number.isFinite(quantity)||quantity>1e9||
          (dimension(unit)==='count'&&!Number.isSafeInteger(size))||
          (packed[8]&&!matchesCents(cases,number(packed[7]),total))){
          skipped.push(line);
          const reason=packed[8]&&!matchesCents(cases,number(packed[7]),total)?'Case quantity × rate does not match the printed total. Check the photo and enter exact amounts.':'';
          const u=unresolvedCandidate(line,reason);if(u)unresolved.push(u);
          else{const c=correctionCandidate(line);if(c)corrections.push(c);}
          continue;
        }
        const packInfo=cases+' '+packed[3]+' × '+perCase+' × '+size+' '+unit+' = '+Number(quantity.toPrecision(12))+' '+unit;
        row={name:packed[1].trim(),qty:Number(quantity.toPrecision(12)),unit,price:total,yield:100,sku,productId:sku?'sku:'+skuKey(sku):'',source:line,
          packInfo,warning:'Explicit pack conversion: '+packInfo+'. Verify the pack size and line total.',approved:false};
        stampVerification(row,'pack',!!packed[8]);
      }else{
        if(/\b\d+\s*[x×]\s*\d+/i.test(body)){skipped.push(line);const u=unresolvedCandidate(line);if(u)unresolved.push(u);else{const c=correctionCandidate(line);if(c)corrections.push(c);}continue;}
        let m=double.exec(body),total,centsMatched=false;
        if(m){
          total=number(m[5]);
          if(!matchesCents(Number(m[2]),number(m[4]),total)){
            skipped.push(line);
            const u=unresolvedCandidate(line,'Billed quantity × unit price does not match the printed total. Check the photo and enter exact amounts.');
            if(u)unresolved.push(u);
            continue;
          }
          centsMatched=true;
        }
        else {m=single.exec(body);if(m)total=number(m[4]);}
        if(!m){
          if(/\d+[.,]\d{2}\s*$/.test(body)){
            skipped.push(line);
            const u=unresolvedCandidate(line);if(u)unresolved.push(u);
          }else{
            const c=correctionCandidate(line);
            if(c){corrections.push(c);skipped.push(line);}
          }
          continue;
        }
        if(/(?:\d\s*[x×]\s*\d|\b(?:cs|case|cases|pack|packs|pk|box|boxes)\b)\s*$/i.test(m[1])){skipped.push(line);const u=unresolvedCandidate(line);if(u)unresolved.push(u);continue;}
        const corrected=/^1bs?$/i.test(m[3]);
        row={name:m[1].trim(),qty:Number(m[2]),unit:corrected?'lb':canonicalUnit(m[3]),price:total,yield:100,sku,productId:sku?'sku:'+skuKey(sku):'',source:line,warning:corrected?'Possible OCR correction: '+m[3]+' → lb. Verify this unit against the original.':'',approved:false};
        stampVerification(row,corrected?'ocr-unit':(centsMatched?'cents':'single'),!corrected&&centsMatched);
      }
      if(isNonProductName(row.name)){skipped.push(line);continue;}
      if(valid(row))addRow(row,uncertainDup);
      else{skipped.push(line);const u=unresolvedCandidate(line);if(u)unresolved.push(u);else{const c=correctionCandidate(line);if(c)corrections.push(c);}}
    }
    const dedupedUnresolved=[];
    const seenUnresolvedKeys=new Set();
    const seenUnresolvedIdentities=[];
    function idsConflict(a,b){return !!(a&&b&&a!==b);}
    function sameExactIdentity(pid,nameK,other){
      if(idsConflict(pid,other.pid))return false;
      if(pid&&other.pid&&pid===other.pid)return true;
      return sameProductName(nameK,other.nameK);
    }
    for(const u of unresolved){
      const lineK=normSourceLine(u.source);
      const pid=u.productId||'';
      const nameK=identityKey(u.name);
      const prices=extractPriceTokens(u.source);
      if(pid&&seenProductIds.has(pid))continue;
      // A distinct non-empty product code is a distinct purchase, even when a
      // shared price token (e.g. a pack column) matches another row's total.
      if(pid&&seenRowIdentities.some(r=>r.pid&&r.pid!==pid)){
        // keep: identifiers differ
      }else if(nameK&&prices.some(p=>seenRowNamePrices.has(nameK+'|'+p)))continue;
      const uKey=pid?('id:'+pid):(nameK?('n:'+nameK+'|'+(prices.at(-1)||'')):('l:'+lineK));
      if(seenUnresolvedKeys.has(uKey)||seenUnresolvedKeys.has('l:'+lineK))continue;
      seenUnresolvedKeys.add(uKey);
      seenUnresolvedKeys.add('l:'+lineK);
      if(nameK)seenUnresolvedIdentities.push({pid,nameK});
      dedupedUnresolved.push(u);
    }
    const dedupedCorrections=[];
    const seenCorrKeys=new Set();
    for(const c of corrections){
      const lineK=normSourceLine(c.source);
      const pid=c.productId||'';
      const nameK=identityKey(c.name);
      if(pid&&seenProductIds.has(pid))continue;
      if(nameK&&seenRowIdentities.some(r=>sameExactIdentity(pid,nameK,r)))continue;
      if(nameK&&seenUnresolvedIdentities.some(u=>sameExactIdentity(pid,nameK,u)))continue;
      const cKey=pid?('id:'+pid):(nameK?('n:'+nameK):('l:'+lineK));
      if(seenCorrKeys.has(cKey)||seenCorrKeys.has('l:'+lineK))continue;
      seenCorrKeys.add(cKey);
      seenCorrKeys.add('l:'+lineK);
      dedupedCorrections.push(c);
    }
    // Disputed pack rows are shown once in Needs review, unchecked, with every source reading.
    const disputed=rows.filter(x=>x.verification&&x.verification.code==='pack-conflict');
    if(disputed.length){
      rows=rows.filter(x=>!(x.verification&&x.verification.code==='pack-conflict'));
      for(const d of disputed){
        const parts=String(d.source||'').split(/\s+\/\s+/);
        const nameGuess=cleanProductName(String(d.name||'').replace(/\b\d{1,4}\s*[x×\/]\s*\d+(?:\.\d+)?\s*(?:lbs?|oz|kg|g|ct|ea|each|gal|qt|pt|ml|l)\b/gi,' ').replace(/\s+\$?\d+[.,]\d{2}.*$/,'').replace(/\s+\/.*$/,''));
        dedupedUnresolved.push({...d,name:nameGuess||d.name,qty:'',unit:'',needsReview:true,approved:false,
          warning:'Pack sizes conflict — confirm quantity. The billed price is kept; enter the total quantity and unit from the photo.',
          price:d.price,
          sources:parts});
      }
    }
    return {rows,unresolved:dedupedUnresolved,corrections:dedupedCorrections,skipped:skipped.slice(0,100),skippedCount:skipped.length,truncated};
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
  return {canonicalUnit,valid,suggestions,pdfLines,isInvoiceCharge,compatible,matchIngredient,validSku,supplierKey,skuKey,refs,hasRef,identityKey,sameProductName,batchReady};
});
