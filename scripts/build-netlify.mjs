import {mkdir,copyFile,cp,rm,lstat,realpath,readFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=join(root,'dist');
try {
    const stat=await lstat(output);
    if(stat.isSymbolicLink() || await realpath(output)!==output)throw new Error('Refusing to replace a redirected publish directory.');
    await rm(output,{recursive:true});
} catch(error) {if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
const files=['index.html','maintenance.html','dispatch.html','edit.html','delivery.html','trip-print.html',
    'api-client.js','app.js','date-range.js','delivery.js','dispatch-badge.js','dispatch.js','edit.js','maintenance.js','multi-filter.js','report.js','trip-map.js','trip-print.js','trip-stop-details.js','van-trips.js',
    'style.css','maintenance.css','dispatch.css','trip-map.css','trip-print.css','trip-stop-details.css'];
for(const file of files)await copyFile(join(root,file),join(output,file));
await cp(join(root,'vendor','leaflet'),join(output,'vendor','leaflet'),{recursive:true});
for(const file of files.filter(file=>file.endsWith('.html'))) {
    const html=await readFile(join(output,file),'utf8');
    for(const [,asset] of html.matchAll(/(?:src|href)="(\/[^"?#]+\.(?:js|css))"/g))await lstat(join(output,asset.slice(1)));
}
console.log('Netlify website built in dist. Database, uploads, Python source and private configuration are excluded.');
