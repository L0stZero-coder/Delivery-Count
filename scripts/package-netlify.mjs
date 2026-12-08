import {mkdir,copyFile,cp,rm,lstat,realpath,writeFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {webFiles} from './web-assets.mjs';
await import('./build-netlify.mjs');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=join(root,'NETLIFY-UPLOAD');
try {
    const stat=await lstat(output);
    if(stat.isSymbolicLink() || await realpath(output)!==output)throw new Error('Refusing to replace a redirected upload directory.');
    await rm(output,{recursive:true});
} catch(error) {if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
for(const file of [...webFiles,'netlify.toml','package.json','NETLIFY.md'])await copyFile(join(root,file),join(output,file));
for(const folder of ['vendor','netlify','scripts','dist'])await cp(join(root,folder),join(output,folder),{recursive:true});
await writeFile(join(output,'START-HERE.txt'),[
    'DELIVERY COUNT - NETLIFY UPLOAD PACKAGE','',
    'Upload this whole NETLIFY-UPLOAD folder while signed in to Netlify, or use the GitHub deployment already connected to your site.',
    'Build command: node scripts/build-netlify.mjs',
    'Publish directory: dist','',
    'REQUIRED BEFORE THE SHARED APPLICATION CAN WORK:',
    '1. A running, publicly reachable HTTPS Python backend for the shared database.',
    '2. DELIVERY_API_URL: that backend origin, without /api.',
    '3. DELIVERY_API_TOKEN: the same private server token in Netlify and the Python backend.',
    '4. DELIVERY_SITE_USERNAME and DELIVERY_SITE_PASSWORD, or DELIVERY_SITE_AUTH=netlify if Netlify already enforces visitor authentication.',
    'Set the Netlify variables in the Functions scope and redeploy. See NETLIFY.md.',
    '',
    'A folder upload cannot start the Python backend or transfer your existing database automatically.',
    'This package contains website code only. No SQLite files, unit photos, attachments or private routing keys are included.',
    'Missing setup produces a clear setup message for every API instead of an HTML/JSON parser error.',''
].join('\r\n'));
console.log('Upload package:',output);
