/* DPD credentials stay in the server's ignored private configuration. */
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {requireValue,AppError} from './core.mjs';

export class DPDSettings {
    constructor(path){this.path=path;this.queue=Promise.resolve();}
    async read(){try{return JSON.parse((await readFile(this.path,'utf8')).replace(/^\uFEFF/,''));}catch(error){if(error.code==='ENOENT')return {environment:'production',api_key:'',secret_key:'',revision:0};throw new AppError('DPD configuration could not be read.',503);}}
    async status(){const c=await this.read();return {environment:c.environment,api_key_saved:Boolean(c.api_key),secret_key_saved:Boolean(c.secret_key),credentials_saved:Boolean(c.api_key && c.secret_key),configured:Boolean(c.api_key && c.secret_key && c.environment==='production'),tracking_connected:false,revision:c.revision || 0};}
    save(values){const run=this.queue.then(async()=>{
        requireValue(values && typeof values==='object' && !Array.isArray(values),'Invalid DPD settings.');
        const old=await this.read();requireValue(values.revision===(old.revision || 0),'DPD settings changed. Reload before saving.',409);
        requireValue(['production','sandbox'].includes(values.environment),'Choose Production or Test.');
        for(const field of ['api_key','secret_key'])requireValue(values[field]==null || typeof values[field]==='string' && values[field].trim().length<=500 && !/[\r\n]/.test(values[field]),'Enter valid DPD credentials.');
        const api_key=values.api_key?.trim() || old.api_key || '',changed=api_key!==old.api_key;
        const secret_key=values.secret_key?.trim() || (changed?'':old.secret_key) || '';
        requireValue(api_key,'Enter the DPD API Key.');
        const next={environment:values.environment,api_key,secret_key,revision:(old.revision || 0)+1};
        await mkdir(dirname(this.path),{recursive:true});const temporary=this.path+'.new';await writeFile(temporary,JSON.stringify(next),{mode:0o600});await rename(temporary,this.path);return this.status();
    });this.queue=run.catch(()=>{});return run;}
}

