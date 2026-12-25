// Synthetic, non-confidential invoice fixtures used by the public demo and tests.
'use strict';
function makePdf(objects) {
 const chunks=[Buffer.from('%PDF-1.4\n')];const offsets=[0];let length=chunks[0].length;
 for(let i=0;i<objects.length;i++){
  offsets.push(length);
  const obj=Buffer.concat([Buffer.from((i+1)+' 0 obj\n'),Buffer.isBuffer(objects[i])?objects[i]:Buffer.from(objects[i]),Buffer.from('\nendobj\n')]);
  chunks.push(obj);length+=obj.length;
 }
 chunks.push(Buffer.from('xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+length+'\n%%EOF\n'));
 return Buffer.concat(chunks);
}
function pdfStream(data,extras='') {
 const bytes=Buffer.isBuffer(data)?data:Buffer.from(data);
 return Buffer.concat([Buffer.from('<< /Length '+bytes.length+' '+extras+' >>\nstream\n'),bytes,Buffer.from('\nendstream')]);
}
function textPdf(){
 return makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  pdfStream('BT /F1 18 Tf 40 730 Td (SYNTHETIC INVOICE) Tj ET\nBT /F1 16 Tf 40 680 Td (Turkey breast 10 lb 48.00) Tj ET\nBT /F1 16 Tf 40 644 Td (Cheddar cheese 10 lb 42.00) Tj ET\nBT /F1 16 Tf 40 595 Td (SUBTOTAL 90.00) Tj ET')
 ]);
}
module.exports={makePdf,pdfStream,textPdf};
