'use strict';
(function () {
  const MiB=1024*1024, maxPdfBytes=12*MiB, maxPhotoBytes=24*MiB, maxBatchBytes=60*MiB, maxPages=5, maxSide=2200;
  const isPdf=file=>file.type==='application/pdf'||/\.pdf$/i.test(file.name);
  const isPhoto=file=>/\.(?:png|jpe?g|webp|heic|heif)$/i.test(file.name)||/^image\/(?:png|jpeg|webp|heic|heif)(?:-sequence)?$/i.test(file.type);
  const isHeif=file=>/\.hei[cf]$/i.test(file.name)||/^image\/hei[cf](?:-sequence)?$/i.test(file.type);
  function validateSelection(input) {
    const files=Array.isArray(input)?input:input?[input]:[];
    if(!files.length)throw new Error('Choose invoice photos or a PDF first.');
    if(files.length>maxPages)throw new Error('Choose up to 5 photos at a time.');
    for(const file of files){
      if(!file||typeof file!=='object'||typeof file.name!=='string')throw new Error('An invalid file was selected. Choose it again.');
      if(typeof file.size!=='number'||!Number.isFinite(file.size)||file.size<=0)throw new Error('An empty file was selected. Choose it again.');
    }
    const pdfs=files.filter(isPdf);
    if(pdfs.length&&(files.length!==1))throw new Error('Choose one PDF by itself, or up to 5 photos of the same invoice.');
    for(const file of files){
      if(!isPdf(file)&&!isPhoto(file))throw new Error('Choose JPEG, PNG, WebP or HEIC/HEIF photos, or a PDF.');
      if(file.size>(isPdf(file)?maxPdfBytes:maxPhotoBytes))throw new Error(isPdf(file)?'Choose a PDF under 12 MB.':'Choose each photo under 24 MB. Try a cropped screenshot or smaller image.');
    }
    if(files.reduce((total,file)=>total+file.size,0)>maxBatchBytes)throw new Error('Choose photos totaling 60 MB or less.');
    return files;
  }
  function assertReadableFile(file) {
    if(!file||typeof file.arrayBuffer!=='function'||typeof file.slice!=='function')throw new Error('An invalid or unreadable file was provided. Choose a real invoice photo or PDF.');
  }
  async function verifyPdfHeader(file,signal) {
    check(signal);assertReadableFile(file);
    const bytes=new Uint8Array(await file.slice(0,1024).arrayBuffer());
    check(signal);
    let found=false;
    for(let i=0;i<=bytes.length-5;i++){
      if(bytes[i]===0x25&&bytes[i+1]===0x50&&bytes[i+2]===0x44&&bytes[i+3]===0x46&&bytes[i+4]===0x2d){found=true;break;}
    }
    if(!found)throw new Error('Unsupported or unreadable PDF. Choose a valid PDF file.');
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
      if(isPdf(file)){await verifyPdfHeader(file,signal);continue;}
      let canvas;
      try{await verifyJpegComplete(file,signal);canvas=await imageCanvas(file,signal);}
      catch(e){if(e.name==='AbortError')throw e;throw new Error((files.length>1?'Photo '+(i+1)+' of '+files.length+': ':'')+e.message);}
      finally{if(canvas)canvas.width=canvas.height=1;}
    }
    return files;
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
  async function extract(input,{signal,onProgress=()=>{}}={}) {
    const files=validateSelection(input),file=files[0],pdf=isPdf(file);
    let photoLabel='';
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
          logger:m=>{if(!signal?.aborted&&m.status==='recognizing text')onProgress((photoLabel||'Reading image')+'… '+Math.round((m.progress||0)*100)+'%');}
        });
        check(signal);
      }
      const result=await worker.recognize(canvas);check(signal);
      return result.data.text||'';
    }
    try{
      check(signal);
      if(!pdf){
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
      }
      await verifyPdfHeader(file,signal);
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
  window.InvoiceExtract = Object.freeze({ extract, validateSelection, verifySelection });
})();
