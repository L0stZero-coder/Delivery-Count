import {createHash} from 'node:crypto';
import {requireValue,now} from './core.mjs';
export function inspectFile(content,name,imagesOnly=false){
    requireValue(content.length>0 && content.length<=(imagesOnly?10:100)*1024*1024,imagesOnly?'Choose an image up to 10 MB.':'Choose a file up to 100 MB.');
    name=String(name || '').replace(/\\/g,'/').split('/').at(-1).trim();requireValue(name && name.length<=200 && !/[\x00-\x1f]/.test(name),'Choose a valid filename under 200 characters.');
    let mime;for(const [signature,type] of [[Buffer.from('%PDF-'),'application/pdf'],[Buffer.from([137,80,78,71,13,10,26,10]),'image/png'],[Buffer.from([255,216,255]),'image/jpeg'],[Buffer.from('GIF87a'),'image/gif'],[Buffer.from('GIF89a'),'image/gif']])if(content.subarray(0,signature.length).equals(signature))mime=type;
    if(content.subarray(0,4).toString()==='RIFF' && content.subarray(8,12).toString()==='WEBP')mime='image/webp';
    const extension=name.split('.').at(-1).toLowerCase(),brand=content.subarray(8,12).toString();
    if(content.subarray(4,8).toString()==='ftyp'){
        if(extension==='mov' && brand==='qt  ')mime='video/quicktime';
        else if(['mp4','m4v','mov'].includes(extension) && ['isom','iso2','iso3','iso4','iso5','iso6','mp41','mp42','avc1','M4V ','M4VH','MSNV','dash'].includes(brand))mime='video/mp4';
    }
    if(extension==='webm' && content.subarray(0,4).equals(Buffer.from([26,69,223,163])) && content.subarray(0,4096).includes(Buffer.from('webm')))mime='video/webm';
    requireValue(mime && (!imagesOnly || mime.startsWith('image/')),imagesOnly?'Choose a JPG, PNG, GIF or WebP image.':'Use a PDF, JPG, PNG, GIF, WebP, MP4, M4V, MOV or WebM file.');
    const digest=createHash('sha256').update(content).digest('hex');return {name,mime,digest,size:content.length,blob_key:'files/'+digest};
}
export function saveAttachment(state,issueId,kind,file){const issue=state.get('maintenance_issues',issueId);requireValue(issue && !issue.deleted_at && !state.get('maintenance_units',issue.unit)?.deleted_at,'Restore this unit before adding issue attachments.');requireValue(['photo','document','invoice','completion'].includes(kind),'Choose an attachment category.');const old=state.rows('maintenance_attachments').find(row=>row.issue===issueId && row.kind===kind && row.digest===file.digest);if(old)return old.id;return state.insert('maintenance_attachments',{issue:issueId,kind,...file,created_at:now()}).id;}
export function savePhoto(state,unitId,revision,file){requireValue(state.get('maintenance_units',unitId) && !state.get('maintenance_units',unitId).deleted_at,'Restore this unit before uploading its photo.');const old=state.get('maintenance_unit_photos',unitId),current=old?.revision || 0;if(revision!==current){requireValue(old?.digest===file.digest,'This image changed. Refresh before uploading.',409);return true;}state.set('maintenance_unit_photos',unitId,{unit:unitId,...file,revision:current+1});return true;}
export function fileResponse(file,content,request,preview){
    requireValue(content,'File not found.',404);const size=content.length,inline=preview && /^(image|video)\//.test(file.mime),headers={'Content-Type':file.mime,'Content-Disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(file.name),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'};
    let start=0,end=size-1,partial=false;const range=request.headers.get('range');
    if(inline){headers['Accept-Ranges']='bytes';if(range){const match=/^bytes=(\d*)-(\d*)$/.exec(range);if(match && (match[1] || match[2])){if(match[1]){start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}else start=Math.max(0,size-Number(match[2]));if(start>=size || end<start)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});partial=true;}}}
    if(partial)headers['Content-Range']='bytes '+start+'-'+end+'/'+size;headers['Content-Length']=String(end-start+1);return new Response(content.subarray(start,end+1),{status:partial?206:200,headers});
}

export async function removeUnusedProductImages(store,files,keys){const referenced=await store.read(['product_images','maintenance_attachments','maintenance_unit_photos'],state=>new Set(['product_images','maintenance_attachments','maintenance_unit_photos'].flatMap(name=>state.rows(name).map(row=>row.blob_key))));for(const key of keys)if(/^files\/[a-f0-9]{64}$/.test(key) && !referenced.has(key))await files.remove(key);}
