import {createHash} from 'node:crypto';
import {key,label,ascending,requireValue} from './core.mjs';
import {normalizeModel} from './deliveries.mjs';

export const catalogueId=(name,model)=>createHash('sha256').update(JSON.stringify([key(name),key(normalizeModel(model))])).digest('hex');
export function catalogue(state){
    const items=new Map();
    for(const product of state.rows('products')){
        const id=catalogueId(product.name,product.model);
        if(!items.has(id)){
            const image=state.get('product_images',id);
            items.set(id,{id,name:label(product.name),model:normalizeModel(product.model),colours:[],image_revision:image?.revision || 0,
                image_url:image?'/api/essentials/'+id+'/image?v='+image.digest:null});
        }
        const item=items.get(id),colour=label(product.colour);
        if(colour && !item.colours.some(value=>key(value)===key(colour)))item.colours.push(colour);
    }
    for(const item of items.values())item.colours.sort(ascending);
    return [...items.values()].sort((a,b)=>ascending(a.name,b.name) || ascending(a.model,b.model));
}
export function saveImage(state,id,revision,file){
    requireValue(state.rows('products').some(product=>catalogueId(product.name,product.model)===id),'Product not found.',404);
    const old=state.get('product_images',id),current=old?.revision || 0;
    requireValue(Number.isInteger(revision) && revision>=0,'Reload the product before uploading.');
    if(revision!==current){requireValue(old?.digest===file.digest,'This product image changed. Refresh before replacing it.',409);return;}
    state.set('product_images',id,{id,...file,revision:current+1});
}
