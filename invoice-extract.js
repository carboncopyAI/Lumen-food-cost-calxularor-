'use strict';
(function () {
  const MiB=1024*1024, maxPhotoBytes=24*MiB, maxBatchBytes=60*MiB, maxPages=5, maxSide=2200;
  const isPdf=file=>file.type==='application/pdf'||/\.pdf$/i.test(file.name);
  const isPhoto=file=>/\.(?:png|jpe?g|webp|heic|heif)$/i.test(file.name)||/^image\/(?:png|jpeg|webp|heic|heif)(?:-sequence)?$/i.test(file.type);
  const isHeif=file=>/\.hei[cf]$/i.test(file.name)||/^image\/hei[cf](?:-sequence)?$/i.test(file.type);
  function validateSelection(input) {
    const files=Array.isArray(input)?input:input?[input]:[];
    if(!files.length)throw new Error('Choose invoice photos first.');
    if(files.length>maxPages)throw new Error('Choose up to 5 photos at a time.');
    for(const file of files){
      if(!file.size)throw new Error('An empty file was selected. Choose it again.');
      if(isPdf(file)||!isPhoto(file))throw new Error('Choose JPEG, PNG, WebP or HEIC/HEIF photos.');
      if(file.size>maxPhotoBytes)throw new Error('Choose each photo under 24 MB. Try a cropped screenshot or smaller image.');
    }
    if(files.reduce((total,file)=>total+file.size,0)>maxBatchBytes)throw new Error('Choose photos totaling 60 MB or less.');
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
      return result.data.text||'';
    }
    try{
      check(signal);
        const pages=[];
        for(let i=0;i<files.length;i++){
          check(signal);
          photoLabel='Reading photo '+(i+1)+' of '+files.length;
          onProgress('Opening photo '+(i+1)+' of '+files.length+'…');
          let canvas;
          try{canvas=await imageCanvas(files[i],signal);pages.push(await recognize(canvas));}
          catch(e){if(e.name==='AbortError')throw e;throw new Error('Photo '+(i+1)+' of '+files.length+': '+e.message);}
          finally{if(canvas)canvas.width=canvas.height=1;}
        }
        return {text:pages.join('\n\n'),pages:pages.length,method:'English image OCR'};
    }finally{
      signal?.removeEventListener('abort',abort);
      if(worker)try{await worker.terminate();}catch{}
    }
  }
  window.InvoiceExtract={extract,validateSelection};
})();
