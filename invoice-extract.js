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
  // Reconcile two OCR passes of the same page.
  // Never collapses differing non-empty product IDs; flags uncertain identity when one side lacks an ID;
  // prefers verified readings over unresolved/correction readings; retains plausible damaged product lines.
  function reconcilePasses(raw,alternate,parser){
    if(!parser)return alternate||raw||'';
    const p1=parser.suggestions(raw||''),p2=parser.suggestions(alternate||'');
    const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const words=s=>new Set(norm(s).split(' ').filter(w=>w.length>=2));
    const prices=s=>(String(s||'').match(/\d+[.,]\d{2}/g)||[]).map(t=>Number(t.replace(',','.')).toFixed(2));
    const normLine=s=>String(s||'').replace(/[|‘’“”"'!°§\[\]{}—–]/g,' ').replace(/\s+/g,' ').trim().replace(/(\d+[.,]\d{2})\s*(?:[;:.,\]\}\)\*#|\-_~=]+|\b[A-Za-z]{1,2}\b)+\s*$/,'$1').toLowerCase();
    const rank={row:3,unresolved:2,correction:1};
    const toEntries=p=>[
      ...p.rows.map(item=>({kind:'row',item,pid:item.productId||'',nameK:norm(item.name),w:words(item.name),fullK:normLine(item.source),prices:prices(item.source)})),
      ...(p.unresolved||[]).map(item=>({kind:'unresolved',item,pid:item.productId||'',nameK:norm(item.name),w:words(item.name),fullK:normLine(item.source),prices:prices(item.source)})),
      ...(p.corrections||[]).map(item=>({kind:'correction',item,pid:item.productId||'',nameK:norm(item.name),w:words(item.name),fullK:normLine(item.source),prices:prices(item.source)}))
    ];
    const e1=toEntries(p1),e2=toEntries(p2),used2=new Set(),outLines=[];
    function jaccard(a,b){
      if(!a.size||!b.size)return 0;
      let hit=0;for(const x of a)if(b.has(x))hit++;
      return hit/(a.size+b.size-hit);
    }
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
      // 4. Higher-confidence reading vs unresolved/correction of the same row (never across differing non-empty IDs)
      idx=e2.findIndex((b,i)=>{
        if(used2.has(i)||idConflict(a,b))return false;
        if(a.kind==='row'&&b.kind==='row')return false;
        const sameName=a.nameK&&b.nameK&&(a.nameK===b.nameK||jaccard(a.w,b.w)>=0.6);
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
      if(rank[a.kind]>rank[b.kind]){outLines.push(a.item.source);}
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
      const result=await worker.recognize(canvas);check(signal);
      const raw=result.data.text||'',parser=window.InvoiceCore;
      if(!parser||canvas.width<320||canvas.height<100)return raw;
      const initial=parser.suggestions(raw);
      const hasTableSignals=/unit\s*price|extended|ext\.?\s*price|retail|gp%|pack|item\s*(?:no\.?|#|code)|\d{4,14}/i.test(raw);
      const initialUnresolved=initial.unresolved?initial.unresolved.length:0;
      if(initial.rows.length&&!initial.skippedCount&&!initialUnresolved&&!hasTableSignals)return raw;
      onProgress('Reading item and price columns…');
      let zoom;
      try{zoom=prepareTable(canvas);}catch{check(signal);return raw;}
      try{
        const retry=await worker.recognize(zoom,{tessedit_pageseg_mode:'6'});check(signal);
        const alternate=retry.data.text||'';
        return reconcilePasses(raw,alternate,parser);
      }finally{zoom.width=zoom.height=1;}
    }
    try{
      check(signal);
        const pages=[];
        for(let i=0;i<files.length;i++){
          check(signal);
          photoLabel='Reading photo '+(i+1)+' of '+files.length;
          onProgress('Opening photo '+(i+1)+' of '+files.length+'…');
          let canvas;
          try{assertReadableFile(files[i]);await verifyJpegComplete(files[i],signal);canvas=await imageCanvas(files[i],signal);pages.push(await recognize(canvas));}
          catch(e){if(e.name==='AbortError')throw e;throw new Error('Photo '+(i+1)+' of '+files.length+': '+e.message);}
          finally{if(canvas)canvas.width=canvas.height=1;}
        }
        return {text:pages.join('\n\n'),pages:pages.length,method:'English image OCR'};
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
  window.InvoiceExtract=Object.freeze({extract,validateSelection,verifySelection,validateDocument,verifyPdfHeader,reconcilePasses,extractPdf});
})();
