import {mkdir,copyFile,cp,readdir,writeFile} from 'node:fs/promises';
const root='vendor/invoice';await mkdir(root+'/core',{recursive:true});await mkdir(root+'/lang',{recursive:true});
for(const name of ['pdf.min.mjs','pdf.worker.min.mjs','pdf.renderer.min.mjs'])await copyFile('node_modules/pdfjs-dist/legacy/build/'+name,root+'/'+name);
for(const name of ['tesseract.min.js','worker.min.js','tesseract.min.js.LICENSE.txt','worker.min.js.LICENSE.txt'])await copyFile('node_modules/tesseract.js/dist/'+name,root+'/'+name);
for(const name of (await readdir('node_modules/tesseract.js-core')).filter(n=>n.endsWith('.wasm.js')||n==='LICENSE'))await copyFile('node_modules/tesseract.js-core/'+name,root+'/core/'+name);
await copyFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',root+'/lang/eng.traineddata.gz');
for(const folder of ['standard_fonts','cmaps','wasm'])await cp('node_modules/pdfjs-dist/'+folder,root+'/'+folder,{recursive:true});
await copyFile('node_modules/pdfjs-dist/LICENSE',root+'/LICENSE-PDFJS');await copyFile('node_modules/tesseract.js/LICENSE.md',root+'/LICENSE-TESSERACT');
await writeFile(root+'/NOTICE.txt','Local invoice reader assets: pdfjs-dist 6.5.438 (Apache-2.0), tesseract.js/core 7.0.0 (Apache-2.0), @tesseract.js-data/eng 1.0.0 (MIT). No invoice data is transmitted to these projects.\n');
console.log('Invoice reader assets bundled locally.');


