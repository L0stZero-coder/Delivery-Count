import policy from '../access-policy.json' with {type:'json'};
export {policy};
export const can=(user,section,write=false)=>Boolean(user?.is_admin || user?.permissions?.[section]==='edit' || !write && user?.permissions?.[section]==='view');
export const home=user=>policy.find(section=>can(user,section.key))?.path || '/login';
export const publicUser=user=>({username:user.username,display_name:user.display_name || user.username,is_admin:Boolean(user.is_admin),permissions:user.is_admin?Object.fromEntries(policy.map(section=>[section.key,'edit'])):user.permissions || {},landing_path:home(user),pages:policy.filter(section=>can(user,section.key))});
export function pageSections(path){if(['/unit-tracker','/unit-tracker.html','/mobile-phones','/mobile-phones.html'].includes(path))return ['delivery_tracker'];if(['/','/index.html'].includes(path))return ['delivery_tracker'];if(['/delivery','/delivery.html'].includes(path))return ['delivery_tracker','edit_deliveries'];if(['/maintenance','/maintenance.html','/trip-print','/trip-print.html'].includes(path))return ['unit_maintenance'];if(['/dispatch','/dispatch.html'].includes(path))return ['dispatch_tasks'];if(['/edit','/edit.html'].includes(path))return ['edit_deliveries'];if(['/cloud-settings','/cloud-settings.html'].includes(path))return ['cloud_settings'];if(['/admin-settings','/admin-settings.html'].includes(path))return ['admin_settings'];return [];}
export function apiSections(path,method='GET'){
    if(path==='/api/maintenance/issues/deleted' || /^\/api\/maintenance\/issues\/\d+\/(delete|restore)$/.test(path) || path==='/api/maintenance/units/deleted' || /^\/api\/maintenance\/units\/\d+\/(delete|restore)$/.test(path))return ['admin_settings'];
    if(path==='/api/unit-tracker' || path.startsWith('/api/unit-tracker/'))return ['delivery_tracker'];
    if(path==='/api/mobile-phones' || path.startsWith('/api/mobile-phones/'))return ['delivery_tracker'];
    if(path==='/api/essentials' || path.startsWith('/api/essentials/'))return ['delivery_tracker'];
    if(path.startsWith('/api/admin/'))return ['admin_settings'];
    if(path.startsWith('/api/cloud/'))return ['cloud_settings'];
    if(path==='/api/status' || path==='/api/auth/session' || path==='/api/auth/logout')return [];
    if(/^\/api\/jobs\//.test(path))return ['delivery_tracker','edit_deliveries','unit_maintenance'];
    if(path.startsWith('/api/uploads/'))return ['delivery_tracker','edit_deliveries','unit_maintenance'];
    if(path==='/api/history' || path==='/api/deliveries' && method==='GET')return ['delivery_tracker','edit_deliveries'];
    if(path==='/api/deliveries' || /^\/api\/deliveries\/\d+\/status$/.test(path))return ['delivery_tracker'];
    if(path.startsWith('/api/deliveries/') || path.startsWith('/api/activity'))return ['edit_deliveries'];
    if(path.startsWith('/api/dispatch'))return ['dispatch_tasks'];
    if(method==='GET' && /^\/api\/maintenance\/attachments\/\d+$/.test(path))return ['unit_maintenance','dispatch_tasks'];
    if(path.startsWith('/api/maintenance'))return ['unit_maintenance'];
    return ['admin_settings'];
}
