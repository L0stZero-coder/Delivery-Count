import {getDatabase} from '@netlify/database';
import {getStore} from '@netlify/blobs';
import {readFile,writeFile,mkdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {AppError,clone,now} from './core.mjs';

export const collections=['maintenance_kiosk_types','unit_transfer_orders','mobile_phone_entries','mobile_phone_catalog','deliveries','products','product_images','delivery_lines','delivery_activity','delivery_activity_lines','maintenance_units','maintenance_contacts','maintenance_issues','maintenance_attachments','maintenance_unit_photos','maintenance_route_trips','maintenance_route_charges','maintenance_route_quotes','maintenance_route_trip_versions','maintenance_route_trip_saves','maintenance_fuel','maintenance_mileage','maintenance_staff','dispatch_contacts','dispatch_tasks','accounts','settings','jobs','imports','backups'];
export class Records {
    constructor(rows=[]){this.tables=new Map(collections.map(name=>[name,new Map()]));this.counters=new Map();for(const row of rows)this.table(row.collection).set(String(row.record_id),clone(row.data));}
    table(name){if(!this.tables.has(name))throw Error('Unknown data collection');return this.tables.get(name);}
    rows(name){return [...this.table(name).values()];}
    get(name,id){return this.table(name).get(String(id));}
    set(name,id,data){this.table(name).set(String(id),data);if(this.counters.has(name) && /^\d+$/.test(String(id)))this.counters.set(name,Math.max(this.counters.get(name),Number(id)));return data;}
    remove(name,id){this.table(name).delete(String(id));}
    next(name){if(!this.counters.has(name))this.counters.set(name,[...this.table(name).keys()].reduce((maximum,value)=>/^\d+$/.test(value)?Math.max(maximum,Number(value)):maximum,0));const next=this.counters.get(name)+1;this.counters.set(name,next);return next;}
    insert(name,data,id=this.next(name)){return this.set(name,id,{...data,id});}
    export(){return [...this.tables].flatMap(([collection,records])=>[...records].map(([record_id,data])=>({collection,record_id,data})));}
}
export class PostgresStore {
    constructor(pool){this.pool=pool || getDatabase().pool;}
    async run(write,operation,handler,needed=collections){
        const client=await this.pool.connect();
        try {
            await client.query(write?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            if(write)await client.query('SELECT pg_advisory_xact_lock(20061208,8765)');
            const {rows}=await client.query('SELECT collection,record_id,data FROM delivery_records WHERE collection=ANY($1::text[])',[needed]);
            const before=new Map(rows.map(row=>[row.collection+'\0'+row.record_id,JSON.stringify(row.data)]));
            const state=new Records(rows);const result=await handler(state);
            if(write){
                const after=state.export(),present=new Set();let changed=0;
                const upserts=[];
                for(const row of after){const identity=row.collection+'\0'+row.record_id;present.add(identity);if(before.get(identity)!==JSON.stringify(row.data)){upserts.push(row);changed++;}}
                for(let index=0;index<upserts.length;index+=200){const batch=upserts.slice(index,index+200),params=[],values=batch.map((row,i)=>{params.push(row.collection,row.record_id,JSON.stringify(row.data));return `($${i*3+1},$${i*3+2},$${i*3+3}::jsonb)`;});await client.query('INSERT INTO delivery_records(collection,record_id,data) VALUES '+values.join(',')+' ON CONFLICT(collection,record_id) DO UPDATE SET data=EXCLUDED.data,updated_at=now()',params);}
                for(const row of rows)if(!present.has(row.collection+'\0'+row.record_id)){await client.query('DELETE FROM delivery_records WHERE collection=$1 AND record_id=$2',[row.collection,row.record_id]);changed++;}
                if(changed)await client.query('INSERT INTO delivery_audit(operation,changed_records) VALUES($1,$2)',[operation,changed]);
            }
            await client.query('COMMIT');return result;
        }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
    }
    read(needed,handler){return this.run(false,'read',handler,needed);}
    write(operation,handler){return this.run(true,operation,handler);}
}
export class MemoryStore {
    constructor(rows=[]){this.rows=rows;this.queue=Promise.resolve();}
    read(needed,handler){return this.queue.then(()=>handler(new Records(this.rows.filter(row=>needed.includes(row.collection)))));}
    write(operation,handler){const result=this.queue.then(async()=>{const state=new Records(this.rows),value=await handler(state);this.rows=state.export();return value;});this.queue=result.catch(()=>{});return result;}
}
export class Files {
    constructor(localDirectory=process.env.DELIVERY_TEST_FILES){this.localDirectory=localDirectory;}
    store(){return getStore({name:'delivery-files',consistency:'strong'});}
    async set(key,content){if(this.localDirectory){await mkdir(this.localDirectory,{recursive:true});await writeFile(join(this.localDirectory,encodeURIComponent(key)),content);}else await this.store().set(key,content);}
    async remove(key){if(this.localDirectory){try{await unlink(join(this.localDirectory,encodeURIComponent(key)));}catch(error){if(error.code!=='ENOENT')throw error;}}else await this.store().delete(key);}
    async get(key){if(this.localDirectory){try{return await readFile(join(this.localDirectory,encodeURIComponent(key)));}catch(error){if(error.code==='ENOENT')return null;throw error;}}const value=await this.store().get(key,{type:'arrayBuffer'});return value===null?null:Buffer.from(value);}
}
