import {readdir,readFile,stat} from 'node:fs/promises';
import {join,relative,resolve} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve('NETLIFY-UPLOAD');
async function walk(folder){const result=[];for(const entry of await readdir(folder,{withFileTypes:true})){const path=join(folder,entry.name);result.push(...entry.isDirectory()?await walk(path):[path]);}return result;}
const files=await walk(root);
const withData=process.argv.includes('--include-data');
for(const path of files){const name=relative(root,path).replaceAll('\\','/');if(name==='private-config/site-auth.json'){const config=JSON.parse(await readFile(path,'utf8'));assert.ok(config.password_hash && config.session_secret && !config.password);continue;}if(withData && name.startsWith('PRIVATE-DATA/')){assert.match(name,/^PRIVATE-DATA\/(?:deliveries\.sqlite3|PRIVATE-README\.txt|delivery-migration-\d+-of-\d+\.zip)$/);continue;}assert.ok(!/(^|\/)(data|PRIVATE-DATA|private-config|node_modules|\.git|\.env|\.venv)(\/|$)/.test(name),'Private directory in package: '+name);assert.ok(!/\.(sqlite3?|db|png|jpe?g|mp4|mov|zip)$/i.test(name) || name.startsWith('vendor/leaflet/'),'Unexpected private file: '+name);}
if(withData){assert.ok(await stat(join(root,'PRIVATE-DATA/deliveries.sqlite3')));assert.ok(files.some(file=>/^PRIVATE-DATA\/delivery-migration-\d+-of-\d+\.zip$/.test(relative(root,file).replaceAll('\\','/'))));}
for(const name of ['cloud/service.mjs','cloud/auth.mjs','netlify/server/index.mjs','netlify/functions/backup.mjs','package-lock.json','vendor/xlsx-0.20.3.tgz','dist/cloud-settings.html','dist/login.html','dist/login.js'])assert.ok(await stat(join(root,name)));
const redirects=await readFile(join(root,'dist/_redirects'),'utf8');assert.ok(!redirects.includes('/api'));
const config=await readFile(join(root,'netlify.toml'),'utf8');assert.ok(!config.includes('edge_functions'));
console.log('Verified '+files.length+' package files: native server, database migration and frontend present; '+(withData?'private data isolated outside the public dist directory.':'private data excluded.'));
