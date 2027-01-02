/* Review and apply local invoice extraction to the current unit draft only. */
(()=>{
 const $=id=>document.getElementById(id);let job=null,pending=false;
 const status=(text,error=false)=>{const node=$('invoice-reader-status');node.textContent=text;node.className=error?'error':'success';};
 function lock(){const busy=Boolean(job);$('read-invoice').disabled=busy;$('stop-invoice-read').hidden=!busy;if(!saving)$('issue-save').disabled=busy||pending;}
 function reset(){const old=job;job=null;old?.controller.abort();pending=false;$('invoice-reader-review').hidden=true;$('invoice-review-rows').replaceChildren();$('invoice-reader-warnings').replaceChildren();$('invoice-detected-text').value='';$('invoice-review-vat').value='';status('');lock();}
 function reviewRow(item={}){
  const row=document.createElement('tr');for(const [field,label,type,value] of [['name','Part name','text',item.name||''],['quantity','QTY','number',item.quantity||1],['cost','Unit cost before VAT','number',item.unit_cost_pence==null?'':(item.unit_cost_pence/100).toFixed(2)]]){const input=document.createElement('input');input.type=type;input.dataset.invoiceField=field;input.setAttribute('aria-label',label);input.value=value;if(type==='number'){input.min=field==='quantity'?'1':'0';input.max=field==='quantity'?'1000000':'999999999';input.step=field==='quantity'?'1':'0.01';}else input.maxLength=500;row.insertCell().append(input);}
  const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='Remove';remove.onclick=()=>row.remove();row.insertCell().append(remove);if(item.source)row.title=(item.source_file?item.source_file+' · page '+item.page+' · ':'')+item.source;$('invoice-review-rows').append(row);
 }
 function review(result){
  pending=true;$('invoice-reader-review').hidden=false;$('issue-parts-details').open=true;$('invoice-review-rows').replaceChildren();for(const item of result.items)reviewRow(item);if(!result.items.length)reviewRow();
  $('invoice-reader-warnings').replaceChildren(...result.warnings.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));$('invoice-detected-text').value=result.text.slice(0,200000);$('invoice-review-vat').value=result.vat_rate==null?'':String(result.vat_rate);$('invoice-apply-mode').value=readPartRows().length?'append':'replace';
  status(result.items.length+' part row(s) detected. Review the names, quantities, net prices and VAT, then choose Use these parts.');lock();
 }
 async function read(){
  if(saving||job)return;const files=[...$('invoice-files').files];if(!files.length){status('Choose an invoice attachment first.',true);return;}
  reset();const run={controller:new AbortController(),owner:editing?.requestId};job=run;$('issue-parts-details').open=true;lock();status('Reading your invoice on this device…');
  try{const result=await LocalInvoiceReader.read(files,{signal:run.controller.signal,onProgress:text=>{if(job===run)status(text);}});if(job!==run||run.owner!==editing?.requestId)return;job=null;review(result);}
  catch(error){if(job===run){job=null;if(error.name!=='AbortError')status(error.message || 'Invoice could not be read. Enter the parts manually.',true);else status('Invoice reading stopped. Existing parts are unchanged.');lock();}}
 }
 $('invoice-files').addEventListener('change',()=>{reset();if($('invoice-files').files.length)read();});$('read-invoice').onclick=read;
 $('stop-invoice-read').onclick=()=>{reset();status('Invoice reading stopped. Existing parts are unchanged.');};
 $('add-invoice-review-row').onclick=()=>{if($('invoice-review-rows').children.length>=100){status('Use up to 100 parts per issue.',true);return;}reviewRow();};
 $('parse-invoice-text').onclick=()=>review(InvoiceParser.parse($('invoice-detected-text').value));
 $('discard-invoice-review').onclick=()=>{reset();status('Parts left unchanged. The invoice remains attached to this draft.');};
 $('apply-invoice-parts').onclick=()=>{
  try{
   const parts=[...$('invoice-review-rows').children].map(row=>({name:row.querySelector('[data-invoice-field="name"]').value.trim(),quantity:InvoiceParser.quantity(row.querySelector('[data-invoice-field="quantity"]').value),unit_cost_pence:InvoiceParser.money(row.querySelector('[data-invoice-field="cost"]').value)}));
   if(!parts.length||parts.some(p=>!p.name||p.quantity==null||p.unit_cost_pence==null))throw Error('Complete every part name, whole-number quantity and unit cost before applying.');
   const vat=InvoiceParser.money($('invoice-review-vat').value);if(vat==null||vat>10000)throw Error('Check the invoice VAT percentage (0–100). Enter 0 if no VAT should be added.');
   const existing=readPartRows(),append=$('invoice-apply-mode').value==='append';
   if(append&&existing.length&&Math.round(Number($('issue-parts-vat').value||0)*100)!==vat)throw Error('The invoice VAT rate differs from your existing parts. This issue uses one VAT rate: review the rate or choose Replace parts.');
   if((append?existing.length:0)+parts.length>100)throw Error('Use up to 100 parts per issue.');
   if(!append||!existing.length)$('issue-parts-list').replaceChildren();for(const part of parts)addPartRow(part);$('issue-parts-vat').value=(vat/100).toFixed(2);updateFinalCost();window.MultiIssue?.stash();window.MultiIssue?.refresh();
   const count=parts.length;reset();status(count+' reviewed part row(s) applied. You can edit them below before saving the issue.');
  }catch(error){status(error.message,true);}
 };
 $('issue-form').addEventListener('submit',event=>{if(job||pending){event.preventDefault();event.stopImmediatePropagation();$('issue-parts-details').open=true;status(job?'Wait for invoice reading to finish or stop it before saving.':'Review the invoice parts and choose Use these parts or Keep parts unchanged before saving.',true);$('invoice-reader-status').scrollIntoView({block:'nearest'});}},true);
 $('issue-dialog').addEventListener('close',reset);addEventListener('pagehide',()=>job?.controller.abort());
 window.InvoiceReader={reset};
})();
