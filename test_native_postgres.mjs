import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {PostgresStore} from './cloud/store.mjs';
test('real Postgres serializes concurrent writes, rolls back failures and reads consistent snapshots',{skip:process.env.DELIVERY_PG_TEST!=='1'},async()=>{
    // Only the isolated local test cluster, never a production or environment-supplied URL.
    const options={host:'127.0.0.1',port:55433,user:'delivery_test',database:'postgres'},admin=new pg.Pool(options),schema='delivery_test_'+randomUUID().replaceAll('-','');
    assert.match(schema,/^delivery_test_[a-f0-9]{32}$/);
    await admin.query('CREATE SCHEMA '+schema);
    const pool=new pg.Pool({...options,options:'-c search_path='+schema}),store=new PostgresStore(pool);
    try {
        await pool.query(await readFile(new URL('./netlify/database/migrations/202612080001_native_backend/migration.sql',import.meta.url),'utf8'));
        await Promise.all(Array.from({length:20},()=>store.write('concurrent-create',state=>state.insert('dispatch_tasks',{title:'Task',revision:0}))));
        const ids=await store.read(['dispatch_tasks'],state=>state.rows('dispatch_tasks').map(row=>row.id));
        assert.equal(new Set(ids).size,20);
        await assert.rejects(store.write('rollback',state=>{state.insert('dispatch_tasks',{title:'Must not persist'});throw Error('Deliberate failure');}));
        assert.equal(await store.read(['dispatch_tasks'],state=>state.rows('dispatch_tasks').length),20);
        const update=()=>store.write('optimistic',async state=>{const task=state.get('dispatch_tasks',1);assert.equal(task.revision,0,'Revision conflict');await new Promise(resolve=>setTimeout(resolve,10));task.revision++;});
        const outcomes=await Promise.allSettled([update(),update()]);assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
        assert.equal(await store.read(['dispatch_tasks'],state=>state.get('dispatch_tasks',1).revision),1);
    }finally{await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
});
