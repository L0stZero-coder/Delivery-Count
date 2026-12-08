import {Service} from '../../cloud/service.mjs';
const service=new Service();
export default (request,context)=>service.handle(request,context);
export const config={path:['/api','/api/*','/healthz'],region:'fra',size:'small',scale:{max:1}};
