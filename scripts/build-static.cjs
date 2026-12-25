const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dist = path.join(root,'dist');
// Publish only the application and explicitly public assets; never local data.
fs.rmSync(dist, {recursive:true,force:true});
fs.mkdirSync(path.join(dist,'examples'),{recursive:true});
for(const file of ['index.html','LICENSE','examples/supplier-template.csv']){
  fs.copyFileSync(path.join(root,file),path.join(dist,file));
}
console.log('Static demo built in dist/');
