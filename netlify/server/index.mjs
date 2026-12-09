import {Service} from '../../cloud/service.mjs';
import {Authentication} from '../../cloud/auth.mjs';
const service=new Service({auth:new Authentication()});
export default (request,context)=>service.handle(request,context);
export const config={path:['/api','/api/*','/healthz'],region:'fra',size:'small',scale:{max:1},includedFiles:['../../private-config/site-auth.json']};
