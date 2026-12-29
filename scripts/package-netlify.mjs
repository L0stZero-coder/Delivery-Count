import {mkdir,copyFile,cp,rm,lstat,realpath,writeFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {webFiles} from './web-assets.mjs';
await import('./build-netlify.mjs');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=join(root,'NETLIFY-UPLOAD');
const includeData=process.argv.includes('--include-data');
try {
    const stat=await lstat(output);
    if(stat.isSymbolicLink() || await realpath(output)!==output)throw new Error('Refusing to replace a redirected upload directory.');
    await rm(output,{recursive:true});
} catch(error) {if(error.code!=='ENOENT')throw error;}
await mkdir(output,{recursive:true});
for(const file of [...webFiles,'access-policy.json','netlify.toml','package.json','package-lock.json','NETLIFY.md']){await mkdir(dirname(join(output,file)),{recursive:true});await copyFile(join(root,file),join(output,file));}
for(const folder of ['vendor','netlify','cloud','scripts','dist'])await cp(join(root,folder),join(output,folder),{recursive:true});
// The Python gateway is retained only for regression tests of older deployments.
await rm(join(output,'netlify','legacy-gateway'),{recursive:true,force:true});
try{
    await lstat(join(root,'private-config','site-auth.json'));
    await mkdir(join(output,'private-config'),{recursive:true});
    await copyFile(join(root,'private-config','site-auth.json'),join(output,'private-config','site-auth.json'));
}catch(error){if(error.code!=='ENOENT')throw error;}
if(includeData){
    const localPython=join(root,'.venv','Scripts','python.exe');
    let python='python';try{await lstat(localPython);python=localPython;}catch(error){if(error.code!=='ENOENT')throw error;}
    execFileSync(python,[join(root,'scripts','export-netlify.py'),'--output',join(output,'PRIVATE-DATA'),'--include-sqlite'],{cwd:root,stdio:'inherit',windowsHide:true});
}
await writeFile(join(output,'.gitignore'),'PRIVATE-DATA/\nprivate-config/\ncloud/private-auth-config.mjs\ndist/\nnode_modules/\n.netlify/\n.env*\n');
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
    includeData?'THIS COPY INCLUDES PRIVATE-DATA: all current records and original attachments, plus numbered migration ZIP parts.':'No business data is included. To add current records locally, run: node scripts/package-netlify.mjs --include-data',
    includeData?'After deployment select all PRIVATE-DATA/delivery-migration-*.zip files in Cloud settings. Data is not imported automatically.':'The migration export is separate from this code-only package.',
    includeData?'PRIVATE-DATA/deliveries.sqlite3 is a full PC database snapshot. Keep this folder and its ZIP private; never publish PRIVATE-DATA or the whole source folder as static files.':'',
    'Application login is configured in private-config/site-auth.json using a password hash and private session key.',
    'Keep private-config out of GitHub and dist. For GitHub deployment set DELIVERY_LOGIN_CONFIG in Netlify to its JSON content.',
    'Publish directory must remain dist. Routing API keys are excluded.',
    'See NETLIFY.md for deployment, data migration and backup details.',''
].join('\r\n'));
console.log('Upload package:',output);
