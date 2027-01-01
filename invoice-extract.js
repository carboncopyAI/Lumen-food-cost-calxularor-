'use strict';
(function () {
  const MiB=1024*1024, maxPdfBytes=12*MiB, maxCsvBytes=500000, maxPhotoBytes=24*MiB, maxBatchBytes=60*MiB, maxPages=5, maxSide=2200;
  const isPdf=file=>file.type==='application/pdf'||/\.pdf$/i.test(file.name);
  const isPhoto=file=>/\.(?:png|jpe?g|webp|heic|heif)$/i.test(file.name)||/^image\/(?:png|jpeg|webp|heic|heif)(?:-sequence)?$/i.test(file.type);
  const isHeif=file=>/\.hei[cf]$/i.test(file.name)||/^image\/hei[cf](?:-sequence)?$/i.test(file.type);
  function assertReadableFile(file) {
    if(!file||typeof file.arrayBuffer!=='function'||typeof file.slice!=='function')throw new Error('An invalid or unreadable file was provided. Choose a real invoice photo or PDF.');
  }
  function validateSelection(input) {
    const files=Array.isArray(input)?input:input?[input]:[];
    if(!files.length)throw new Error('Choose invoice photos first.');
    if(files.length>maxPages)throw new Error('Choose up to 5 photos at a time.');
    for(const file of files){
      if(!file||typeof file!=='object'||typeof file.name!=='string')throw new Error('An invalid file was selected. Choose it again.');
      if(typeof file.size!=='number'||!Number.isFinite(file.size)||file.size<=0)throw new Error('An empty file was selected. Choose it again.');
      if(isPdf(file)||!isPhoto(file))throw new Error('Choose JPEG, PNG, WebP or HEIC/HEIF photos.');
      if(file.size>maxPhotoBytes)throw new Error('Choose each photo under 24 MB. Try a cropped screenshot or smaller image.');
    }
    if(files.reduce((total,file)=>total+file.size,0)>maxBatchBytes)throw new Error('Choose photos totaling 60 MB or less.');
    return files;
  }
  // Desktop document import: one PDF or one supplier CSV. Photo selection is unchanged.
  const isCsv=file=>/\.csv$/i.test(file.name)||/^(?:text|application)\/(?:csv|x-csv)$/i.test(file.type)||(file.type==='application/vnd.ms-excel'&&/\.csv$/i.test(file.name));
  function validateDocument(file) {
    if(!file||typeof file!=='object'||typeof file.name!=='string')throw new Error('Choose a PDF or CSV file first.');
    const pdf=isPdf(file),csv=!pdf&&isCsv(file);
    if(!pdf&&!csv)throw new Error('This file is not a PDF or CSV. Choose a supplier invoice PDF or a supplier CSV.');
    if(typeof file.size!=='number'||!Number.isFinite(file.size)||file.size<=0)throw new Error('The selected '+(pdf?'PDF':'CSV')+' file is empty.');
    if(pdf&&file.size>maxPdfBytes)throw new Error('Choose a PDF under 12 MB.');
    if(csv&&file.size>maxCsvBytes)throw new Error('CSV must be under 500 KB.');
    return pdf?'pdf':'csv';
  }
  async function verifyJpegComplete(file,signal) {
    check(signal);assertReadableFile(file);
    const head=new Uint8Array(await file.slice(0,4).arrayBuffer());
    check(signal);
    if(head.length>=2&&head[0]===0xff&&head[1]===0xd8){
      const bytes=new Uint8Array(await file.arrayBuffer());
      check(signal);
      let hasEoi=false;
      for(let i=bytes.length-2;i>=2;i--){if(bytes[i]===0xff&&bytes[i+1]===0xd9){hasEoi=true;break;}}
      if(!hasEoi)throw new Error('Truncated or incomplete JPEG image. Retake or re-export the photo.');
    }
  }
  async function verifySelection(input,{signal}={}) {
    const files=validateSelection(input);
    for(let i=0;i<files.length;i++){
      check(signal);
      const file=files[i];assertReadableFile(file);
      let canvas;
      try{await verifyJpegComplete(file,signal);canvas=await imageCanvas(file,signal);}
      catch(e){if(e.name==='AbortError')throw e;throw new Error((files.length>1?'Photo '+(i+1)+' of '+files.length+': ':'')+e.message);}
      finally{if(canvas)canvas.width=canvas.height=1;}
    }
    return files;
  }
  // Header-only check: confirms the file starts with %PDF- ("looks like a PDF"),
  // NOT that pdf.js can parse it. Full readability is confirmed only inside extractPdf().
  async function verifyPdfHeader(file,{signal}={}) {
    check(signal);
    if(validateDocument(file)!=='pdf')throw new Error('Choose a PDF file.');
    assertReadableFile(file);
    const bytes=new Uint8Array(await file.slice(0,1024).arrayBuffer());
    check(signal);
    let found=false;
    for(let i=0;i<=bytes.length-5;i++){
      if(bytes[i]===0x25&&bytes[i+1]===0x50&&bytes[i+2]===0x44&&bytes[i+3]===0x46&&bytes[i+4]===0x2d){found=true;break;}
    }
    if(!found)throw new Error('This file is not a readable PDF.');
    return {headerValid:true,confirmedReadable:false,status:'Looks like a PDF (header only; opening to confirm readability).'};
  }
  const asset = name => new URL('vendor/'+name, document.baseURI).href;
  let tesseractReady;
  function check(signal){if(signal?.aborted)throw new DOMException('Extraction cancelled','AbortError');}
  function loadTesseract() {
    if(window.Tesseract)return Promise.resolve(window.Tesseract);
    if(!tesseractReady)tesseractReady=new Promise((resolve,reject)=>{
      const s=document.createElement('script');s.src=asset('tesseract/tesseract.min.js');
      s.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(new Error('OCR engine did not initialize'));
      s.onerror=()=>reject(new Error('OCR assets are unavailable. Open the built version of the app.'));
      document.head.append(s);
    }).catch(e=>{tesseractReady=null;throw e;});
    return tesseractReady;
  }
  function scaledCanvas(width,height) {
    if(!width||!height)throw new Error('The image has invalid dimensions.');
    const scale=Math.min(1,maxSide/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('This browser cannot render the invoice.');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    return {canvas,ctx};
  }
  async function imageCanvas(file,signal) {
    check(signal);
    let bitmap;
    if(typeof createImageBitmap==='function'){
      try{bitmap=await createImageBitmap(file);}catch{}
    }
    if(bitmap){try{check(signal);const {canvas,ctx}=scaledCanvas(bitmap.width,bitmap.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);return canvas;}finally{bitmap.close();}}
    const objectURL=URL.createObjectURL(file);
    try{
      const image=new Image();
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error(isHeif(file)?'This browser cannot open this HEIC/HEIF photo. Take a screenshot of the photo in Photos, crop to the invoice, and choose the screenshot (PNG), or export a JPEG.':'Unsupported or unreadable image. Try a screenshot, PNG or JPEG.'));image.src=objectURL;});
      check(signal);const {canvas,ctx}=scaledCanvas(image.naturalWidth,image.naturalHeight);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);return canvas;
    }finally{URL.revokeObjectURL(objectURL);}
  }
  // Normalize faint print, align text baselines first, then suppress long grid rules.
  function tablePixels(gray,w,h){
    const contrast=new Uint8Array(w*h).fill(255);const ink=new Uint8Array(w*h),sum=new Uint32Array(w*h);
    for(let y=0;y<h;y++){
      let row=0;
      for(let x=0;x<w;x++){
        const i=y*w+x;row+=gray[i];sum[i]=row+(y?sum[i-w]:0);
      }
    }
    const r=Math.max(7,Math.round(w/100));
    for(let y=1;y<h-1;y++){
      const y0=Math.max(0,y-r),y1=Math.min(h-1,y+r);
      for(let x=1;x<w-1;x++){
        const x0=Math.max(0,x-r),x1=Math.min(w-1,x+r);
        const area=(x1-x0+1)*(y1-y0+1);
        const s=sum[y1*w+x1]-(x0?sum[y1*w+x0-1]:0)-(y0?sum[(y0-1)*w+x1]:0)+(x0&&y0?sum[(y0-1)*w+x0-1]:0);
        const avg=s/area,i=y*w+x;
        ink[i]=avg>80&&avg-gray[i]>26?1:0;
        if(avg>75)contrast[i]=Math.max(0,Math.min(255,255-(avg-gray[i]-9)*2.6));
      }
    }
    // Estimate skew before rule removal so rotated table borders become straight vertical/horizontal lines.
    const points=[];
    for(let i=0;i<ink.length&&points.length<160000;i++)if(ink[i])points.push(i);
    let slope=0,best=0;
    const bins=new Int32Array(h+w);
    for(let k=-72;k<=72;k++){
      bins.fill(0);let score=0;
      for(let j=0;j<points.length;j+=2){
        const i=points[j],y=Math.floor(i/w),x=i-y*w;
        score+=bins[Math.round(y+w/2-k*x/800)]++;
      }
      if(score>best){best=score;slope=k/800;}
    }
    const out=new Uint8Array(w*h).fill(255),dInk=new Uint8Array(w*h);
    for(let x=0;x<w;x++){
      const dy=(x-w/2)*slope,shift=Math.floor(dy),f=dy-shift;
      for(let y=0;y<h;y++){
        const ty=y-shift;
        if(ty<0||ty>=h)continue;
        const i=y*w+x,ti=ty*w+x;
        const val=Math.round((1-f)*contrast[i]+f*(y+1<h?contrast[i+w]:255));
        out[ti]=val;
        dInk[ti]=val<200?1:0;
      }
    }
    function rule(i,step,cross,len){
      let count=0;
      for(let j=-len;j<=len;j++){
        const p=i+j*step;
        if(p<0||p>=dInk.length)continue;
        if(dInk[p]||dInk[p-cross]||dInk[p+cross])count++;
      }
      return count>len*1.75;
    }
    const len=Math.max(12,Math.round(w/70));
    const clear=[];
    for(let i=0;i<dInk.length;i++)if(dInk[i]){
      if(rule(i,w,1,len))clear.push([i,1]);
      else if(rule(i,1,w,len))clear.push([i,w]);
    }
    for(const [i,cross] of clear){
      out[i]=255;
      if(i-cross>=0)out[i-cross]=255;
      if(i+cross<out.length)out[i+cross]=255;
    }
    return out;
  }
  function prepareTable(canvas){
    const w=canvas.width,h=canvas.height,ctx=canvas.getContext('2d');
    const pixels=ctx.getImageData(0,0,w,h),gray=new Uint8Array(w*h);
    for(let i=0;i<gray.length;i++){
      const j=i*4;
      gray[i]=(pixels.data[j]*54+pixels.data[j+1]*183+pixels.data[j+2]*19)>>8;
    }
    const cleaned=tablePixels(gray,w,h);
    for(let i=0,j=0;i<gray.length;i++,j+=4)pixels.data[j]=pixels.data[j+1]=pixels.data[j+2]=cleaned[i];
    ctx.putImageData(pixels,0,0);
    const scale=Math.min(2,3100/Math.max(w,h));
    const zoom=document.createElement('canvas');
    zoom.width=Math.round(w*scale);zoom.height=Math.round(h*scale);
    const target=zoom.getContext('2d');target.imageSmoothingQuality='high';
    target.drawImage(canvas,0,0,zoom.width,zoom.height);
    return zoom;
  }
  // Flatten Tesseract.js word bounding boxes from data.words or data.blocks.
  function extractOcrWords(data){
    if(!data)return [];
    if(Array.isArray(data.words)&&data.words.length)return data.words;
    const out=[];
    for(const block of (data.blocks||[])){
      for(const para of (block.paragraphs||[])){
        for(const line of (para.lines||[])){
          for(const w of (line.words||[]))out.push(w);
        }
      }
    }
    return out;
  }
  // Group OCR word boxes into visual rows by y-overlap, locate the item table header,
  // exclude retail/margin columns and footer/contact/terms rows, and emit clean table lines.
  function tableTextFromWords(words){
    const tokens=(words||[]).map(w=>{
      const b=w&&w.bbox?w.bbox:w;
      const text=String(w&&w.text||'').trim();
      if(!text||!b||!Number.isFinite(b.x0)||!Number.isFinite(b.y0)||!Number.isFinite(b.x1)||!Number.isFinite(b.y1))return null;
      return {text,x0:b.x0,y0:b.y0,x1:b.x1,y1:b.y1,yc:(b.y0+b.y1)/2,h:Math.max(1,b.y1-b.y0)};
    }).filter(Boolean);
    if(!tokens.length)return '';
    const heights=tokens.map(t=>t.h).sort((a,b)=>a-b);
    const medH=heights[Math.floor(heights.length/2)]||16;
    const tol=Math.max(6,medH*0.55);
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

    const headerKw=/^(?:upc|item|code|sku|qty|quantity|ord|shp|shipped|unit|uom|pack|size|desc|description|brand|retail|extret|gp%?|margin|rate|price|ext|extended|amount|total)$/i;
    let headerIdx=-1;
    for(let i=0;i<rows.length;i++){
      const hits=rows[i].words.filter(w=>headerKw.test(w.text.replace(/[^a-zA-Z%]/g,''))).length;
      if(hits>=3){headerIdx=i;break;}
    }

    // Identify x-bands of retail/margin columns to drop when unit price & extended columns exist to the right.
    const dropBands=[];
    if(headerIdx>=0){
      const hw=rows[headerIdx].words;
      const rightPriceX=hw.filter(w=>/^(?:price|rate|extended|ext|amount)$/i.test(w.text.replace(/[^a-zA-Z]/g,''))).map(w=>w.x0);
      const minPurchaseX=rightPriceX.length?Math.min(...rightPriceX):Infinity;
      for(let i=0;i<hw.length;i++){
        const clean=hw[i].text.replace(/[^a-zA-Z%]/g,'').toLowerCase();
        if(/^(?:retail|extret|gp%?|margin)$/.test(clean)&&hw[i].x0<minPurchaseX){
          const left=i>0?(hw[i-1].x1+hw[i].x0)/2:hw[i].x0-20;
          const right=i+1<hw.length?(hw[i].x1+hw[i+1].x0)/2:hw[i].x1+20;
          dropBands.push([left,right]);
        }
      }
    }

    // Intermediate department/section totals are skipped as single lines and never end the table.
    const intermediateRe=/^(?:totals\s+for\b|(?:dept|department|section)\s+(?:sub\s*)?totals?\b|(?:sub\s*)?totals?\s+(?:for\s+)?(?:dept|department|section)\b)/i;
    // A true invoice footer (invoice total, amount due, payment terms, remit-to, contact block) may end the table,
    // but only after the last product-like row: if a product-like row comes later, the footer line is skipped alone.
    const footerStartRe=/^(?:subtotal|sub\s*total|merchandise\s+sub\s*total|final\s+totale?s?|total\s+non[\s-]*taxable|total\s+taxable|invoice\s+total|amount\s+due|balance\s+due|payment\s+terms?|terms\s*:|remit\s+to|thank\s+you|tel\b|phone\b|fax\b)/i;
    const deptRe=/^\d{1,3}\s+(?:produce|dairy|meat|meats|grocery|frozen|bakery|deli|seafood|beverage|beverages|dry|supplies|paper|poultry|pork|beef)\b/i;
    const start=(headerIdx>=0?headerIdx+1:0);
    const fulls=rows.map(r=>r.words.map(w=>w.text).join(' ').trim());
    const productLike=full=>{
      if(!full||intermediateRe.test(full)||footerStartRe.test(full)||deptRe.test(full))return false;
      if(!/[A-Za-z]{3}/.test(full))return false;
      return /^\d+(?:\.\d+)?\s+/.test(full)||/\d+[.,]\d{2}\b/.test(full);
    };
    let lastProduct=-1;
    for(let i=start;i<rows.length;i++)if(productLike(fulls[i]))lastProduct=i;
    const out=[],meta=[];
    let inFooter=false;
    for(let i=start;i<rows.length;i++){
      const full=fulls[i];
      if(!full)continue;
      if(intermediateRe.test(full)){meta.push(full);continue;}
      if(/^(?:subtotal|sub\s*total|merchandise\s+sub\s*total|final\s+totale?s?|total\s+non[\s-]*taxable|total\s+taxable)\b/i.test(full))meta.push(full);
      if(footerStartRe.test(full)){
        if(headerIdx>=0&&i>lastProduct)inFooter=true;
        continue;
      }
      if(inFooter||deptRe.test(full))continue;
      const kept=dropBands.length
        ?rows[i].words.filter(w=>{const xc=(w.x0+w.x1)/2;return !dropBands.some(([l,r])=>xc>=l&&xc<=r);})
        :rows[i].words;
      const line=kept.map(w=>w.text).join(' ').trim();
      if(line)out.push(line);
    }
    // Keep an explicit Lot header so later parsing knows the leading column is not an identifier.
    const lotHeader=headerIdx>=0&&rows[headerIdx].words.some(w=>/^lot$/i.test(w.text.trim()))?fulls[headerIdx]:'';
    return [...(lotHeader?[lotHeader]:[]),...out,...meta].join('\n');
  }
  function pickPassText(data,parser){
    const raw=data&&data.text||'';
    if(!parser)return raw;
    const boxed=tableTextFromWords(extractOcrWords(data));
    if(!boxed)return raw;
    // Merge credible product evidence from both representations instead of choosing one,
    // so a review or correction item present in only one of them is never dropped.
    const pr=parser.suggestions(raw),pb=parser.suggestions(boxed);
    const count=p=>p.rows.length+(p.unresolved||[]).length+(p.corrections||[]).length;
    if(!count(pb))return raw;
    if(!count(pr))return boxed;
    // Boxed rows often drop the UPC column but keep the item number, so "UPC:item" and "item"
    // are the same product here. Drop the UPC token from the side that has it when the other side
    // only has the item number, then reconcile with the existing semantics.
    const ids=p=>[...p.rows,...(p.unresolved||[]),...(p.corrections||[])].map(x=>x.productId||'').filter(Boolean);
    const rawIds=ids(pr),boxedIds=ids(pb);
    const tail=id=>id.slice(id.lastIndexOf(':')+1);
    const stripUpc=(text,from,other)=>{
      let out=text;
      for(const id of from){
        if(!id.includes(':'))continue;
        const upc=id.slice(0,id.lastIndexOf(':')),item=tail(id);
        if(other.includes(item)&&!other.includes(id)){
          out=out.split(new RegExp('\\b'+upc+'\\s+'+item+'\\b','g')).join(item);
        }
      }
      return out;
    };
    const merged=reconcilePasses(stripUpc(raw,rawIds,boxedIds),stripUpc(boxed,boxedIds,rawIds),parser);
    // Two readings of one product can differ only because one representation lost the pack size
    // ("15 LB", "24 CT"). Enrich from the more complete reading only when the rest agrees.
    // When both readings are complete and disagree (pack, quantity or unit), keep the CONFLICT
    // so one review item carries both sources and cannot be bulk-approved.
    const pricesOf=s=>(String(s).match(/\d+[.,]\d{2}/g)||[]).map(t=>Number(t.replace(',','.')).toFixed(2)).join('|');
    const reading=s=>{const p=parser.suggestions(s);const row=p.rows[0];const complete=!!(row&&String(row.qty)!==''&&row.unit);return {row,complete,score:(complete?2:0)+(row?1:0)};};
    const sameAmount=(a,b)=>String(a)===''||String(b)===''||Math.abs(Number(a)-Number(b))<1e-6;
    return merged.split('\n').map(line=>{
      const m=/^CONFLICT \| (.+) \|\| (.+)$/.exec(line);
      if(!m)return line;
      const [a,b]=[m[1],m[2]];
      const billed=s=>pricesOf(s).split('|').filter(Boolean).slice(-2).join('|');
      if(!billed(a)||billed(a)!==billed(b))return line;
      const ra=reading(a),rb=reading(b);
      // A reading whose own pack expressions conflict has intentionally blank quantity and unit.
      // That is disputed evidence, not missing evidence, so never enrich it away.
      const conflicted=x=>!!(x.row&&x.row.verification&&x.row.verification.code==='pack-conflict');
      if(conflicted(ra)||conflicted(rb))return line;
      if(ra.complete&&rb.complete){
        const agrees=sameAmount(ra.row.qty,rb.row.qty)&&ra.row.unit===rb.row.unit&&Number(ra.row.price)===Number(rb.row.price);
        if(!agrees)return line;
        return rb.score>ra.score?b:a;
      }
      if(!ra.complete&&!rb.complete)return line;
      // One side is missing normalized quantity or unit: enrich only if shared fields agree.
      const full=ra.complete?ra:rb, partial=ra.complete?rb:ra;
      if(partial.row&&(!sameAmount(partial.row.qty,full.row.qty)||(partial.row.unit&&partial.row.unit!==full.row.unit)||Number(partial.row.price)!==Number(full.row.price)))return line;
      return ra.complete?a:b;
    }).join('\n');


  }
  // Reconcile two OCR passes of the same page.
  // Never collapses differing non-empty product IDs; flags uncertain identity when one side lacks an ID;
  // prefers verified readings over unresolved/correction readings; retains plausible damaged product lines.
  const lotHeaderOf=t=>String(t||'').split(/\r?\n/).map(l=>l.trim()).find(l=>/^lot\b/i.test(l)&&/\b(qty|quantity|unit|description|desc)\b/i.test(l))||'';
  function reconcilePasses(raw,alternate,parser){
    const merged=reconcilePassLines(raw,alternate,parser);
    // Keep an explicit Lot header so later parsing does not read the lot number as a product identifier.
    // Keep table headers (Lot, Item, ...) in place so later parsing knows which columns each table has.
    const isHeader=l=>/^(lot|item|upc)\b/i.test(l)&&/\b(qty|quantity|unit|description|desc)\b/i.test(l)&&!/\d+[.,]\d{2}/.test(l);
    const source=[raw,alternate].map(t=>String(t||'')).sort((a,b)=>b.split(/\r?\n/).filter(l=>isHeader(l.trim())).length-a.split(/\r?\n/).filter(l=>isHeader(l.trim())).length)[0];
    const headers=source.split(/\r?\n/).map(l=>l.trim()).filter(isHeader);
    if(!headers.length)return merged;
    const norm=l=>String(l||'').replace(/\s+/g,' ').trim().toLowerCase();
    const out=[],pending=[];let mi=0;const mergedLines=merged.split('\n');
    const used=new Set();
    for(const rawLine of source.split(/\r?\n/).map(l=>l.trim())){
      if(!rawLine)continue;
      if(isHeader(rawLine)){pending.push(rawLine);continue;}
      const idx=mergedLines.findIndex((m,i)=>!used.has(i)&&norm(m).includes(norm(rawLine)));
      if(idx<0)continue;
      used.add(idx);
      out.push(...pending);pending.length=0;
      out.push(mergedLines[idx]);
    }
    mergedLines.forEach((m,i)=>{if(!used.has(i))out.push(m);});
    out.push(...pending);
    return out.join('\n');
  }
  function reconcilePassLines(raw,alternate,parser){
    if(!parser)return alternate||raw||'';
    const p1=parser.suggestions(raw||''),p2=parser.suggestions(alternate||'');
    const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const nameKey=s=>typeof parser.identityKey==='function'?parser.identityKey(s):norm(s);
    const prices=s=>(String(s||'').match(/\d+[.,]\d{2}/g)||[]).map(t=>Number(t.replace(',','.')).toFixed(2));
    const normLine=s=>String(s||'').replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim().replace(/(\d+[.,]\d{2})\s*(?:[;:.,\]\}\)\*#|\-_~=]+|\b[A-Za-z]{1,2}\b)+\s*$/,'$1').toLowerCase();
    const rank={row:3,unresolved:2,correction:1};
    const toEntries=p=>[
      ...p.rows.map(item=>({kind:'row',item,pid:item.productId||'',nameK:nameKey(item.name),fullK:normLine(item.source),prices:prices(item.source)})),
      ...(p.unresolved||[]).map(item=>({kind:'unresolved',item,pid:item.productId||'',nameK:nameKey(item.name),fullK:normLine(item.source),prices:prices(item.source)})),
      ...(p.corrections||[]).map(item=>({kind:'correction',item,pid:item.productId||'',nameK:nameKey(item.name),fullK:normLine(item.source),prices:prices(item.source)}))
    ];
    const e1=toEntries(p1),e2=toEntries(p2),used2=new Set(),outLines=[];
    const idConflict=(a,b)=>!!(a.pid&&b.pid&&a.pid!==b.pid);
    function findMatch(a){
      // 1. Exact matching non-empty product identifier (UPC+item or item code)
      if(a.pid){
        const idx=e2.findIndex((b,i)=>!used2.has(i)&&b.pid===a.pid);
        if(idx>=0)return idx;
      }
      // 2. Exact normalized full line (never across differing non-empty IDs)
      let idx=e2.findIndex((b,i)=>!used2.has(i)&&!idConflict(a,b)&&b.fullK===a.fullK);
      if(idx>=0)return idx;
      // 3. Same verified purchase terms (never across differing non-empty IDs)
      if(a.kind==='row'){
        idx=e2.findIndex((b,i)=>!used2.has(i)&&!idConflict(a,b)&&b.kind==='row'&&b.nameK===a.nameK&&
          String(b.item.qty)===String(a.item.qty)&&b.item.unit===a.item.unit&&
          Number(b.item.price)===Number(a.item.price)&&Number(b.item.printedRate||0)===Number(a.item.printedRate||0));
        if(idx>=0)return idx;
      }
      // 4. Same exact identity only. Fuzzy overlap is not identity: "whole milk" must not absorb "whole milk 2%".
      idx=e2.findIndex((b,i)=>{
        if(used2.has(i)||idConflict(a,b))return false;
        if(a.kind==='row'&&b.kind==='row')return false;
        const sameName=a.nameK&&b.nameK&&(a.nameK===b.nameK||(typeof parser.sameProductName==='function'&&parser.sameProductName(a.nameK,b.nameK)));
        if(!sameName)return false;
        if(a.kind==='correction'||b.kind==='correction')return true;
        return a.prices.some(p=>b.prices.includes(p));
      });
      return idx;
    }
    for(const a of e1){
      const j=findMatch(a);
      if(j<0){outLines.push(a.item.source);continue;}
      used2.add(j);
      const b=e2[j];
      const disputed=x=>!!(x.item&&x.item.verification&&x.item.verification.code==='pack-conflict')||(String(x.item&&x.item.source||'').includes(' / ')&&/\d\s*[x×\/]\s*\d/i.test(String(x.item.source)));
      if(disputed(a)||disputed(b)){
        // A disputed pack reading stays disputed across passes; keep both sources on one item.
        const sa=String(a.item.source),sb=String(b.item.source);
        outLines.push(sa===sb?sa:(disputed(a)&&sa.includes(sb)?sa:(disputed(b)&&sb.includes(sa)?sb:sa+' / '+sb)));
      }
      else if(rank[a.kind]>rank[b.kind]){outLines.push(a.item.source);}
      else if(rank[b.kind]>rank[a.kind]){outLines.push(b.item.source);}
      else if(a.kind==='row'&&b.kind==='row'){
        const oneMissingId=Boolean(a.pid)!==Boolean(b.pid);
        const sameTerms=String(a.item.qty)===String(b.item.qty)&&a.item.unit===b.item.unit&&Number(a.item.price)===Number(b.item.price);
        if(oneMissingId){
          // One side lacks a product ID: keep both and flag uncertain identity instead of silently collapsing.
          outLines.push('UNCERTAIN_DUP | '+a.item.source,'UNCERTAIN_DUP | '+b.item.source);
        }else if(sameTerms){
          outLines.push(parser.valid(b.item)&&!parser.valid(a.item)?b.item.source:a.item.source);
        }else if(a.pid&&b.pid&&a.pid===b.pid){
          outLines.push('CONFLICT | '+a.item.source+' || '+b.item.source);
        }else{
          outLines.push(a.item.source,b.item.source);
        }
      }else{
        outLines.push(b.item.source.length>=a.item.source.length?b.item.source:a.item.source);
      }
    }
    e2.forEach((b,i)=>{if(!used2.has(i))outLines.push(b.item.source);});
    const metaSource=(p2.rows.length>=p1.rows.length?(alternate||raw):(raw||alternate))||'';
    const metaLines=metaSource.split(/\r?\n/).map(l=>l.trim()).filter(l=>/^(?:subtotal|sub\s*total|merchandise\s+sub\s*total|final\s+totals?|total\s+non[\s-]*taxable|total\s+taxable|totals\s+for)\b/i.test(l));
    return [...outLines,...metaLines].join('\n');
  }
  async function extract(input,{signal,onProgress=()=>{}}={}) {
    const files=validateSelection(input);
    let photoLabel='';
    let worker=null;
    const abort=()=>{if(worker)worker.terminate().catch(()=>{});};
    signal?.addEventListener('abort',abort,{once:true});
    async function recognize(canvas) {
      check(signal);
      if(!worker){
        onProgress('Loading local English OCR engine…');
        const tesseract=await loadTesseract();
        check(signal);
        worker=await tesseract.createWorker('eng',1,{
          workerPath:asset('tesseract/core/worker.min.js'),
          corePath:asset('tesseract/core'),
          langPath:asset('tesseract/lang'),
          workerBlobURL:false,
          cacheMethod:'write',
          logger:m=>{if(!signal?.aborted&&m.status==='recognizing text')onProgress((photoLabel||'Reading image')+'… '+Math.round((m.progress||0)*100)+'%');}
        });
        check(signal);
      }
      const result=await worker.recognize(canvas,{},{text:true,blocks:true});check(signal);
      const readings=[{words:extractOcrWords(result.data),text:result.data&&result.data.text||''}];
      const parser=window.InvoiceCore,raw=pickPassText(result.data,parser);
      if(!parser||canvas.width<320||canvas.height<100)return {text:raw,readings};
      const initial=parser.suggestions(raw);
      const hasTableSignals=/unit\s*price|extended|ext\.?\s*price|retail|gp%|pack|item\s*(?:no\.?|#|code)|\d{4,14}/i.test(raw);
      const initialUnresolved=initial.unresolved?initial.unresolved.length:0;
      if(initial.rows.length&&!initial.skippedCount&&!initialUnresolved&&!hasTableSignals)return {text:raw,readings};
      onProgress('Reading item and price columns…');
      let zoom;
      try{zoom=prepareTable(canvas);}catch{check(signal);return {text:raw,readings};}
      try{
        const retry=await worker.recognize(zoom,{tessedit_pageseg_mode:'6'},{text:true,blocks:true});check(signal);
        readings.push({words:extractOcrWords(retry.data),text:retry.data&&retry.data.text||''});
        const alternate=pickPassText(retry.data,parser);
        return {text:reconcilePasses(raw,alternate,parser),readings};
      }finally{zoom.width=zoom.height=1;}
    }
    try{
      check(signal);
        const pages=[],pageReadings=[];
        for(let i=0;i<files.length;i++){
          check(signal);
          photoLabel='Reading photo '+(i+1)+' of '+files.length;
          onProgress('Opening photo '+(i+1)+' of '+files.length+'…');
          let canvas;
          try{assertReadableFile(files[i]);await verifyJpegComplete(files[i],signal);canvas=await imageCanvas(files[i],signal);{const page=await recognize(canvas);pages.push(typeof page==='string'?page:page.text);pageReadings.push(typeof page==='string'?[]:page.readings);}}
          catch(e){if(e.name==='AbortError')throw e;throw new Error('Photo '+(i+1)+' of '+files.length+': '+e.message);}
          finally{if(canvas)canvas.width=canvas.height=1;}
        }
        return {text:pages.join('\n\n'),pages:pages.length,method:'English image OCR',readings:pageReadings};
    }finally{
      signal?.removeEventListener('abort',abort);
      if(worker)try{await worker.terminate();}catch{}
    }
  }
  // Desktop PDF import: selectable text first; pages with little or no text are rendered and read by local OCR.
  async function extractPdf(file,{signal,onProgress=()=>{}}={}) {
    if(validateDocument(file)!=='pdf')throw new Error('Choose a PDF file.');
    let worker=null,loadingTask=null,renderTask=null;
    const abort=()=>{try{renderTask?.cancel();}catch{};if(worker)worker.terminate().catch(()=>{});if(loadingTask)loadingTask.destroy().catch(()=>{});};
    signal?.addEventListener('abort',abort,{once:true});
    async function recognize(canvas) {
      check(signal);
      if(!worker){
        onProgress('Loading local English OCR engine…');
        const tesseract=await loadTesseract();
        check(signal);
        worker=await tesseract.createWorker('eng',1,{workerPath:asset('tesseract/core/worker.min.js'),corePath:asset('tesseract/core'),langPath:asset('tesseract/lang'),workerBlobURL:false,cacheMethod:'write',
          logger:m=>{if(!signal?.aborted&&m.status==='recognizing text')onProgress('Reading scanned PDF page… '+Math.round((m.progress||0)*100)+'%');}});
        check(signal);
      }
      const result=await worker.recognize(canvas);check(signal);
      return result.data.text||'';
    }
    try{
      await verifyPdfHeader(file,{signal});
      onProgress('Looks like a PDF — opening on this device to confirm readability…');
      const bytes=new Uint8Array(await file.arrayBuffer());check(signal);
      let pdfjs;
      try{pdfjs=await import(asset('pdf/pdf.min.mjs'));}catch{throw new Error('The PDF reader is unavailable. Open the built version of the app.');}
      check(signal);
      pdfjs.GlobalWorkerOptions.workerSrc=asset('pdf/pdf.worker.min.mjs');
      loadingTask=pdfjs.getDocument({data:bytes,isEvalSupported:false,enableXfa:false,
        cMapUrl:asset('pdf/cmaps/'),cMapPacked:true,standardFontDataUrl:asset('pdf/standard_fonts/'),wasmUrl:asset('pdf/wasm/')});
      let pdfDocument;
      try{pdfDocument=await loadingTask.promise;}
      catch(e){
        check(signal);
        if(e?.name==='PasswordException')throw new Error('This PDF is password-protected. Remove the password and try again.');
        throw new Error('This file has a PDF header, but could not be opened as a readable PDF.');
      }
      check(signal);
      if(pdfDocument.numPages>maxPages)throw new Error('This import supports up to 5 pages per PDF. Split longer invoices into smaller files.');
      let usedOCR=false,usedText=false;const pages=[];
      for(let i=1;i<=pdfDocument.numPages;i++){
        check(signal);onProgress('Reading PDF page '+i+' of '+pdfDocument.numPages+'…');
        const page=await pdfDocument.getPage(i);
        try{
          const content=await page.getTextContent();
          let text=window.InvoiceCore.pdfLines(content.items);
          if(text.replace(/\s/g,'').length<35){
            usedOCR=true;
            const base=page.getViewport({scale:1}),scale=Math.min(2.5,maxSide/Math.max(base.width,base.height));
            const viewport=page.getViewport({scale}),{canvas,ctx}=scaledCanvas(viewport.width,viewport.height);
            try{renderTask=page.render({canvas,canvasContext:ctx,viewport});await renderTask.promise;renderTask=null;check(signal);text=await recognize(canvas);}
            finally{canvas.width=canvas.height=1;}
          }else usedText=true;
          pages.push(text);
        }finally{page.cleanup();}
      }
      return {text:pages.join('\n\n'),pages:pages.length,scanned:usedOCR,confirmedReadable:true,method:usedOCR?(usedText?'PDF text + English OCR':'English scanned-PDF OCR'):'Selectable PDF text'};
    }finally{
      signal?.removeEventListener('abort',abort);
      if(worker)try{await worker.terminate();}catch{}
      if(loadingTask)try{await loadingTask.destroy();}catch{}
    }
  }
  window.InvoiceExtract=Object.freeze({extractOcrWords,extract,validateSelection,verifySelection,validateDocument,verifyPdfHeader,reconcilePasses,tableTextFromWords,extractPdf});
})();
