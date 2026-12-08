import {mkdir,copyFile,cp,rm,lstat,realpath,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {webFiles as files,setupMessage,pageRoutes} from './web-assets.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=join(root,'dist');
try {
    const stat=await lstat(output);
    if(stat.isSymbolicLink() || await realpath(output)!==output)throw new Error('Refusing to replace a redirected publish directory.');
    await rm(output,{recursive:true});
} catch(error) {if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
for(const file of files)await copyFile(join(root,file),join(output,file));
await cp(join(root,'vendor','leaflet'),join(output,'vendor','leaflet'),{recursive:true});
for(const file of files.filter(file=>file.endsWith('.html'))) {
    const html=(await readFile(join(output,file),'utf8')).replace('<html ','<html data-hosting="netlify" ');
    await writeFile(join(output,file),html);
    for(const [,asset] of html.matchAll(/(?:src|href)="(\/[^"?#]+\.(?:js|css))"/g))await lstat(join(output,asset.slice(1)));
}
await writeFile(join(output,'api-unavailable.json'),JSON.stringify({error:setupMessage,code:'BACKEND_NOT_CONFIGURED'}));
await writeFile(join(output,'_redirects'),'/api /api-unavailable.json 404!\n/api/* /api-unavailable.json 404!\n'+Object.entries(pageRoutes).map(([path,file])=>'/'+path+' /'+file+' 200').join('\n')+'\n');
await writeFile(join(output,'_headers'),'/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n  X-Frame-Options: SAMEORIGIN\n  Cache-Control: no-store\n/api-unavailable.json\n  Content-Type: application/json; charset=utf-8\n');
console.log('Netlify website built in dist. Database, uploads, Python source and private configuration are excluded.');
