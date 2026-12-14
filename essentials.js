(()=>{
    const el=id=>document.getElementById(id),number=new Intl.NumberFormat('en-GB');
    const compare=new Intl.Collator('en-GB',{numeric:true,sensitivity:'base'}).compare;
    let products=[],matches=[],shown=100,request,editing=null,saving=false,previewUrl;
    const dialog=el('product-image-dialog');
    const make=(tag,text,className)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(className)node.className=className;return node;};
    function preview(url){const node=url?make('img'):make('span','No product image added');if(url){node.src=url;node.alt=editing.name;}el('product-image-preview').replaceChildren(node);}
    function openImage(product){editing=product;el('product-image-description').textContent=product.name+' · '+product.model;el('product-image-file').value='';el('product-image-message').textContent='';preview(product.image_url);dialog.showModal();}
    function render(){
        const terms=el('product-search').value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
        matches=products.filter(product=>terms.every(term=>(product.name+' '+product.model+' '+(product.colours || []).join(' ')).toLocaleLowerCase().includes(term)));
        const fragment=document.createDocumentFragment(),editable=Api.can('delivery_tracker',true);
        for(const product of matches.slice(0,shown)){
            const row=document.createElement('tr'),image=make(editable?'button':'div',null,'essentials-image');
            if(editable){image.type='button';image.setAttribute('aria-label',(product.image_url?'Edit image for ':'Add image for ')+product.name+', '+product.model);image.addEventListener('click',()=>openImage(product));}
            if(product.image_url){const photo=make('img');photo.src=product.image_url;photo.alt=product.name;photo.loading='lazy';image.append(photo);if(editable)image.append(make('span','Change image','essentials-image-action'));}
            else {const empty=make('span',null,'essentials-image-empty');empty.innerHTML='<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m16 3 12 7v13l-12 7L4 23V10Z M4 10l12 7 12-7 M16 17v13 M10 6l12 7"/></svg>';empty.append(make('span',editable?'Add image':'Image not added'));image.append(empty);}
            row.insertCell().append(image);row.insertCell().textContent=product.name;row.insertCell().textContent=product.model || '—';
            const colours=row.insertCell();
            if(product.colours?.length){const list=make('ul',null,'essentials-colours');for(const colour of product.colours)list.append(make('li',colour));colours.append(list);}
            else colours.textContent='—';
            fragment.append(row);
        }
        if(!matches.length){const row=make('tr',null,'essentials-empty'),cell=row.insertCell();cell.colSpan=4;cell.textContent=products.length?'No products match this search.':'Import a delivery to add your first products.';fragment.append(row);}
        el('catalogue-rows').replaceChildren(fragment);
        el('product-count').textContent=number.format(products.length);
        el('catalogue-status').className='note';el('catalogue-status').textContent='Showing '+number.format(Math.min(shown,matches.length))+' of '+number.format(matches.length)+' products';
        el('catalogue-more').hidden=shown>=matches.length;
    }
    async function load(){
        if(saving || dialog.open)return;request?.abort();const current=new AbortController();request=current;
        try{const response=await Api.fetch('/api/essentials',{signal:current.signal}),data=await Api.read(response);products=data.products.sort((a,b)=>compare(a.name,b.name)||compare(a.model,b.model));render();}
        catch(error){if(error.name==='AbortError')return;el('catalogue-status').className='note error';el('catalogue-status').textContent=error.message || 'Could not load products. Refresh to try again.';}
    }
    el('product-search').addEventListener('input',()=>{shown=100;render();});
    el('catalogue-more').addEventListener('click',()=>{shown+=100;render();});
    el('product-image-file').addEventListener('change',()=>{if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;}const file=el('product-image-file').files[0];if(file && file.size<=10*1024*1024){previewUrl=URL.createObjectURL(file);preview(previewUrl);}else preview(editing.image_url);});
    el('product-image-cancel').addEventListener('click',()=>{if(!saving)dialog.close();});
    dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
    dialog.addEventListener('close',()=>{if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;}editing=null;});
    el('product-image-form').addEventListener('submit',async event=>{
        event.preventDefault();if(saving || !editing)return;const file=el('product-image-file').files[0],message=el('product-image-message');
        if(!file || !file.size || file.size>10*1024*1024){message.textContent='Choose a non-empty JPG, PNG, GIF or WebP image up to 10 MB.';return;}
        saving=true;const controls=[...el('product-image-form').elements];controls.forEach(input=>input.disabled=true);message.textContent='Saving image…';
        try{const query=new URLSearchParams({name:file.name,revision:editing.image_revision}),response=await Api.fetch('/api/essentials/'+editing.id+'/image?'+query,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});await Api.read(response);dialog.close();}
        catch(error){message.textContent=error.message || 'Could not save the image. Try again.';}
        finally{saving=false;controls.forEach(input=>input.disabled=false);if(!dialog.open)load();}
    });
    load();setInterval(()=>{if(!document.hidden && !Api.busy)load();},30000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
})();
