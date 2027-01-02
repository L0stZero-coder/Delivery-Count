import {mkdir,copyFile,cp,rm,lstat,realpath,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {webFiles as files,pageRoutes} from './web-assets.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=join(root,'dist');
// Keep the private login configuration in the server module graph. This also
// works when Netlify carries Server through its Functions compatibility layer.
let loginConfig=null;
if(!process.env.DELIVERY_LOGIN_CONFIG){try{loginConfig=JSON.parse((await readFile(join(root,'private-config','site-auth.json'),'utf8')).replace(/^\uFEFF/,''));}catch(error){if(error.code!=='ENOENT')throw error;}}
await writeFile(join(root,'cloud','private-auth-config.mjs'),'// Generated for the private server bundle; never publish as a static asset.\nexport default '+JSON.stringify(loginConfig)+';\n');
try {
    const stat=await lstat(output);
    if(stat.isSymbolicLink() || await realpath(output)!==output)throw new Error('Refusing to replace a redirected publish directory.');
    await rm(output,{recursive:true});
} catch(error) {if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
for(const file of files){await mkdir(dirname(join(output,file)),{recursive:true});await copyFile(join(root,file),join(output,file));}
await cp(join(root,'vendor','leaflet'),join(output,'vendor','leaflet'),{recursive:true});
await cp(join(root,'vendor','invoice'),join(output,'vendor','invoice'),{recursive:true});
for(const file of files.filter(file=>file.endsWith('.html'))) {
    const html=(await readFile(join(output,file),'utf8')).replace('<html ','<html data-hosting="netlify" data-auth="required" ').replace('</nav>','<a class="nav-link" href="/cloud-settings">Cloud settings</a></nav>');
    await writeFile(join(output,file),html);
    for(const [,asset] of html.matchAll(/(?:src|href)="(\/[^"?#]+\.(?:js|css))"/g))await lstat(join(output,asset.slice(1)));
}
await writeFile(join(output,'_redirects'),Object.entries(pageRoutes).map(([path,file])=>'/'+path+' /'+file+' 200').join('\n')+'\n');
await writeFile(join(output,'_headers'),'/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n  X-Frame-Options: SAMEORIGIN\n  Cache-Control: no-store\n');
console.log('Frontend built in dist. Netlify builds the native server and provisions the managed database separately.');
