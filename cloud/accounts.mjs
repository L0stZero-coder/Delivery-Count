import {randomBytes,pbkdf2} from 'node:crypto';
import {promisify} from 'node:util';
import {requireValue,now,checkRevision} from './core.mjs';
import {policy} from './permissions.mjs';
const derive=promisify(pbkdf2);
export const accountSummary=account=>Object.fromEntries(['id','username','display_name','permissions','active','revision'].map(key=>[key,account[key]]));
export function cleanAccount(values,owner){
    const username=String(values.username || '').trim(),display_name=String(values.display_name || '').trim(),permissions=values.permissions;
    requireValue(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(username) && username.toLowerCase()!==owner.toLowerCase(),'Choose a unique username using letters, numbers, dots, underscores or hyphens.');
    requireValue(display_name.length<=120,'Use a display name under 120 characters.');
    const allowed=new Set(policy.filter(item=>!item.admin_only).map(item=>item.key));
    requireValue(permissions && !Array.isArray(permissions) && typeof permissions==='object' && Object.keys(permissions).length && Object.entries(permissions).every(([key,value])=>allowed.has(key) && ['view','edit'].includes(value)) && !values.is_admin,'Choose at least one permitted section. Cloud and admin settings are reserved for the administrator.');
    requireValue(values.active===undefined || typeof values.active==='boolean','Choose a valid account status.');
    return {username,username_key:username.toLowerCase(),display_name,permissions,active:values.active ?? true,is_admin:false};
}
export async function saveAccount(store,id,values,owner){
    const clean=cleanAccount(values,owner);let credential=null;
    requireValue(values.password===undefined || typeof values.password==='string','Enter a valid password.');
    if(values.password || id==null){requireValue(typeof values.password==='string' && values.password.length>=4 && values.password.length<=1000,'Enter a password with 4–1,000 characters.');const salt=randomBytes(32),iterations=600000;credential={algorithm:'pbkdf2-sha256',iterations,salt:salt.toString('base64url'),password_hash:(await derive(values.password,salt,iterations,32,'sha256')).toString('base64url')};}
    return store.write('account-save',state=>{const previous=id==null?null:state.get('accounts',id);if(id!=null)checkRevision(previous,values.revision);requireValue(!state.rows('accounts').some(row=>row.id!==id && row.username_key===clean.username_key),'That username is already in use.',409);let row;if(previous){Object.assign(previous,clean,credential,{revision:previous.revision+1,updated_at:now()});row=previous;}else row=state.insert('accounts',{...clean,...credential,revision:0,created_at:now(),updated_at:now()});return accountSummary(row);});
}
