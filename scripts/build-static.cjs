const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {textPdf}=require('./invoice-fixtures.cjs');
const root = path.resolve(__dirname, '..');
const dist = path.join(root,'dist');
const pkgRoot = name => path.dirname(require.resolve(name+'/package.json',{paths:[root]}));
function copy(src,dest){
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.cpSync(src,dest,{recursive:true});
}
function put(src,relative){copy(src,path.join(dist,relative));}
// Publish only explicitly listed application assets and licensed dependencies.
fs.rmSync(dist,{recursive:true,force:true});
fs.mkdirSync(dist,{recursive:true});
for(const file of ['index.html','invoice-core.js','invoice-extract.js','history-core.js','report-core.js','review-core.js','experiments/invoice-assist/assist.cjs','experiments/invoice-assist/connect.cjs','LICENSE','THIRD_PARTY_NOTICES.md','examples/supplier-template.csv']){
  put(path.join(root,file),file);
}
fs.writeFileSync(path.join(dist,'examples/sample-invoice.pdf'),textPdf());
const pdf=pkgRoot('pdfjs-dist'),tess=pkgRoot('tesseract.js'),core=pkgRoot('tesseract.js-core');
for(const file of ['pdf.min.mjs','pdf.worker.min.mjs'])put(path.join(pdf,'build',file),'vendor/pdf/'+file);
for(const dir of ['cmaps','standard_fonts','wasm'])put(path.join(pdf,dir),'vendor/pdf/'+dir);
put(path.join(pdf,'LICENSE'),'vendor/pdf/LICENSE');
for(const file of ['tesseract.min.js','worker.min.js','tesseract.min.js.LICENSE.txt','worker.min.js.LICENSE.txt']){
 const source=path.join(tess,'dist',file);if(fs.existsSync(source))put(source,'vendor/tesseract/'+(file.startsWith('worker.min.js')?'core/':'')+file);
}
put(path.join(tess,'LICENSE.md'),'vendor/tesseract/LICENSE.md');
put(path.join(core,'LICENSE'),'vendor/tesseract/core/LICENSE');
// The browser worker dynamically chooses an appropriate LSTM build for the
// device. Copy separate .wasm files and compatible wrappers under expected names.
for(const suffix of ['-lstm','-simd-lstm','-relaxedsimd-lstm']){
  const stem='tesseract-core'+suffix;
  const wrapper=fs.existsSync(path.join(core,stem+'.js'))?stem+'.js':stem+'.wasm.js';
  put(path.join(core,wrapper),'vendor/tesseract/core/'+stem+'.wasm.js');
  put(path.join(core,stem+'.wasm'),'vendor/tesseract/core/'+stem+'.wasm');
}
const langDir=path.join(dist,'vendor/tesseract/lang');fs.mkdirSync(langDir,{recursive:true});
try{
 const lang=pkgRoot('@tesseract.js-data/eng');
 copy(path.join(lang,'4.0.0_best_int','eng.traineddata.gz'),path.join(langDir,'eng.traineddata.gz'));
 const license=fs.readdirSync(lang).find(x=>/^license(?:\.|$)/i.test(x));if(license)copy(path.join(lang,license),path.join(langDir,license));
}catch(error){
 // Explicit developer-only fallback for environments with system tessdata
 // but without access to npm. Release/CI builds use the pinned npm model.
 const local=process.env.LUMEN_DEV_TESSDATA;
 if(!local)throw new Error('English OCR language package missing; run npm install before building. '+error.message);
 fs.writeFileSync(path.join(langDir,'eng.traineddata.gz'),zlib.gzipSync(fs.readFileSync(local)));
 console.warn('Using explicit local developer tessdata.');
}
console.log('Static app and same-origin PDF/OCR assets built in dist/');
