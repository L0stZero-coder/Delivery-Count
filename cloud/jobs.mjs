import {randomUUID,now,requireValue,AppError} from './core.mjs';
import {can,apiSections} from './permissions.mjs';
export class Jobs {
    constructor(store,execute){this.store=store;this.execute=execute;this.active=new Map();}
    async create(kind,input,context,requestId=null){
        const id=await this.store.write('queue-'+kind,state=>{const old=requestId?state.rows('jobs').find(job=>job.request_id===requestId && job.kind===kind && job.owner===context?.appUser?.username):null;if(old)return old.id;const id=randomUUID();state.set('jobs',id,{id,kind,input,owner:context?.appUser?.username,request_id:requestId,state:'queued',message:'Preparing the operation…',created_at:now(),lease_until:'',worker:null,result:null});return id;});
        this.schedule(id,context);return id;
    }
    schedule(id,context){if(this.active.has(id))return;const promise=this.run(id).catch(()=>{}).finally(()=>this.active.delete(id));this.active.set(id,promise);context?.waitUntil?.(promise);}
    async run(id){
        const worker=randomUUID(),job=await this.store.write('claim-job',state=>{const job=state.get('jobs',id);if(!job || ['ready','failed'].includes(job.state) || job.state==='running' && job.lease_until>now())return null;Object.assign(job,{state:'running',worker,lease_until:new Date(Date.now()+120000).toISOString()});return structuredClone(job);});if(!job)return;
        const progress=message=>this.store.write('job-progress',state=>{const current=state.get('jobs',id);requireValue(current?.worker===worker,'The operation was restarted.');current.message=message;current.lease_until=new Date(Date.now()+120000).toISOString();});
        const heartbeat=setInterval(()=>{this.store.write('job-heartbeat',state=>{const current=state.get('jobs',id);if(current?.worker===worker && current.state==='running')current.lease_until=new Date(Date.now()+120000).toISOString();}).catch(()=>{});},30000);
        heartbeat.unref?.();
        try{const result=await this.execute(job,progress);await this.store.write('finish-job',state=>{const current=state.get('jobs',id);if(current?.worker===worker)Object.assign(current,{state:'ready',message:'Ready.',result,finished_at:now(),lease_until:''});});}
        catch(error){await this.store.write('fail-job',state=>{const current=state.get('jobs',id);if(current?.worker===worker)Object.assign(current,{state:'failed',message:error instanceof AppError?error.message:'This operation could not finish. Check the saved records before retrying.',finished_at:now(),lease_until:''});});}
        finally{clearInterval(heartbeat);}
    }
    async read(id,context){const job=await this.store.read(['jobs'],state=>state.get('jobs',id));requireValue(job,'This operation is no longer available. Try again.',404);const user=context?.appUser;if(user && !user.is_admin){const section=job.kind==='migration'?'cloud_settings':['route','travel'].includes(job.kind)?'unit_maintenance':job.kind==='binary-upload'?apiSections(job.input.target,'POST')[0]:job.input?.replaceId?'edit_deliveries':'delivery_tracker';requireValue(job.owner===user.username && can(user,section),'You do not have permission to view this operation.',403);}if(job.state==='queued' || job.state==='running' && job.lease_until<=now())this.schedule(id,context);return {state:job.state,message:job.message,result:job.result,...(job.result?.plan?{plan:job.result.plan}:{})};}
}
