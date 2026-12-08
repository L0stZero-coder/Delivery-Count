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
for(const file of [...webFiles,'netlify.toml','package.json','package-lock.json','NETLIFY.md'])await copyFile(join(root,file),join(output,file));
for(const folder of ['vendor','netlify','cloud','scripts','dist'])await cp(join(root,folder),join(output,folder),{recursive:true});
// The Python gateway is retained only for regression tests of older deployments.
await rm(join(output,'netlify','legacy-gateway'),{recursive:true,force:true});
await writeFile(join(output,'START-HERE.txt'),[
    'DELIVERY COUNT - NETLIFY UPLOAD PACKAGE','',
    'Upload this whole NETLIFY-UPLOAD folder while signed in to Netlify, or use the GitHub deployment already connected to your site.',
    'Build command: node scripts/build-netlify.mjs',
    'Publish directory: dist','Node version: 24','',
    'The API runs on Netlify Server. Netlify Database is provisioned at build time.',
    'Images, videos, invoices and backups use Netlify Blobs.',
    'Keep the project private or enable Netlify team-login protection.',
    'No DELIVERY_API_URL, DELIVERY_API_TOKEN or separate Python backend is required.',
    '',
    'Upload the whole source folder while signed in. Uploading only dist publishes static pages without the backend.',
    'After deployment, open Cloud settings to import private migration ZIP parts and configure your routing key.',
    'The migration export is separate: existing private records and routing keys are never put in this website package.',
    'See NETLIFY.md for deployment, data migration and backup details.',''
].join('\r\n'));
console.log('Upload package:',output);
