'use strict';
(function () {
  const maxBytes=12*1024*1024, maxPages=5, maxSide=2200;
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
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Unsupported or unreadable image. Try PNG, JPEG or WebP.'));image.src=objectURL;});
      check(signal);const {canvas,ctx}=scaledCanvas(image.naturalWidth,image.naturalHeight);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);return canvas;
    }finally{URL.revokeObjectURL(objectURL);}
  }
  async function extract(file,{signal,onProgress=()=>{}}={}) {
    if(!file||!file.size)throw new Error('Choose an invoice file first.');
    if(file.size>maxBytes)throw new Error('Choose an invoice under 12 MB.');
    const pdf=file.type==='application/pdf'||/\.pdf$/i.test(file.name);
    if(!pdf&&!/\.(?:png|jpe?g|webp)$/i.test(file.name)&&!/^image\/(?:png|jpeg|webp)$/i.test(file.type))throw new Error('Only PDF, PNG, JPEG and WebP invoices are supported.');
    let worker=null,pdfDocument=null,loadingTask=null,renderTask=null;
    const abort=()=>{try{renderTask?.cancel();}catch{};if(worker)worker.terminate().catch(()=>{});if(loadingTask)loadingTask.destroy().catch(()=>{});};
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
          logger:m=>{if(!signal?.aborted&&m.status==='recognizing text')onProgress('Reading image… '+Math.round((m.progress||0)*100)+'%');}
        });
        check(signal);
      }
      const result=await worker.recognize(canvas);check(signal);
      return result.data.text||'';
    }
    try{
      check(signal);
      if(!pdf){
        const canvas=await imageCanvas(file,signal);
        try{return {text:await recognize(canvas),pages:1,method:'English image OCR'};}
        finally{canvas.width=canvas.height=1;}
      }
      onProgress('Opening PDF on this device…');
      const pdfjs=await import(asset('pdf/pdf.min.mjs'));
      check(signal);
      pdfjs.GlobalWorkerOptions.workerSrc=asset('pdf/pdf.worker.min.mjs');
      const bytes=new Uint8Array(await file.arrayBuffer());check(signal);
      loadingTask=pdfjs.getDocument({data:bytes,isEvalSupported:false,enableXfa:false,
        cMapUrl:asset('pdf/cmaps/'),cMapPacked:true,standardFontDataUrl:asset('pdf/standard_fonts/'),wasmUrl:asset('pdf/wasm/')});
      pdfDocument=await loadingTask.promise;check(signal);
      if(pdfDocument.numPages>maxPages)throw new Error('This preview supports up to 5 pages per PDF. Split longer invoices into smaller files.');
      let usedOCR=false,usedText=false;const pages=[];
      for(let i=1;i<=pdfDocument.numPages;i++){
        check(signal);onProgress('Reading PDF page '+i+' of '+pdfDocument.numPages+'…');
        const page=await pdfDocument.getPage(i);
        try{
          let content=await page.getTextContent();
          let text=window.InvoiceCore.pdfLines(content.items);
          // OCR scanned pages with little or no selectable text. For mixed pages,
          // selectable text is preserved and the user may separately upload a page image.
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
      return {text:pages.join('\n\n'),pages:pages.length,method:usedOCR?(usedText?'PDF text + English OCR':'English scanned-PDF OCR'):'Selectable PDF text'};
    }finally{
      signal?.removeEventListener('abort',abort);
      if(worker)try{await worker.terminate();}catch{}
      if(loadingTask)try{await loadingTask.destroy();}catch{}
    }
  }
  window.InvoiceExtract={extract};
})();
