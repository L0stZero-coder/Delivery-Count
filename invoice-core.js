/* Local invoice parsing. Invoice text is data, never executable instructions. */
(function(root){
 const clean=v=>String(v ?? '').normalize('NFKC').replace(/[\u00a0\t]/g,' ').trim();
 const cash='(?:£\\s*|GBP\\s*)?\\d[\\d,]*\\.\\d{2}';
 function money(value){const s=clean(value).replace(/^(?:GBP|£)\s*|\s*(?:GBP|£)$/gi,'').replace(/,/g,'');if(!/^\d+(?:\.\d{1,2})?$/.test(s))return null;const [a,b='']=s.split('.');const n=Number(a)*100+Number(b.padEnd(2,'0'));return Number.isSafeInteger(n)&&n<=99999999900?n:null;}
 function quantity(value){const s=clean(value).replace(/\s*(?:ea|pcs?|units?|x)$/i,'');if(!/^\d+(?:\.0+)?$/.test(s))return null;const n=Number(s);return Number.isInteger(n)&&n>0&&n<=1000000?n:null;}
 function words(text){return [...String(text).matchAll(/\S+/g)].map(m=>({text:m[0],x:m.index,width:m[0].length}));}
 function header(line){
  const tokens=line.words || words(line.text),columns=[];
  for(let i=0;i<tokens.length;i++){
   const t=clean(tokens[i].text).toLowerCase().replace(/[^a-z%]/g,''),next=clean(tokens[i+1]?.text).toLowerCase().replace(/[^a-z%]/g,'');let field=null,skip=0;
   if(['qty','quantity','quantities'].includes(t))field='quantity';
   else if(['description','details','product','part','item'].includes(t)){if(['code','no','number','sku'].includes(next)){field='code';skip=1;}else field='name';}
   else if(['sku','code'].includes(t))field='code';
   else if(['unit','net'].includes(t)&&['price','cost','rate','amount'].includes(next)){field=next==='amount'?'total':'unit';skip=1;}
   else if(['line','extended'].includes(t)&&['total','amount','price'].includes(next)){field='total';skip=1;}
   else if(['price','cost','each','rate'].includes(t))field='unit';
   else if(['total','amount','value'].includes(t))field='total';
   else if(['vat','tax'].includes(t)){field='vat';if(['%','rate'].includes(next))skip=1;}
   else if(['discount','disc'].includes(t))field='discount';
   if(field){const last=tokens[i+skip]||tokens[i];columns.push({field,x:tokens[i].x+(last.x+last.width-tokens[i].x)/2,vatPercent:field==='vat'&&(/%|rate/i.test(tokens[i].text+' '+(skip?last.text:'')))});i+=skip;}
  }
  return columns.some(c=>c.field==='name')&&columns.some(c=>c.field==='quantity')&&columns.some(c=>['unit','total'].includes(c.field))?columns.sort((a,b)=>a.x-b.x):null;
 }
 function cells(line,columns){const result={};for(const word of line.words || words(line.text)){const x=word.x+word.width/2;let closest=columns[0];for(const c of columns)if(Math.abs(c.x-x)<Math.abs(closest.x-x))closest=c;(result[closest.field]??=[]).push(word.text);}return Object.fromEntries(Object.entries(result).map(([k,v])=>[k,v.join(' ')]));}
 const footer=/^(?:sub\s*total|net\s*total|grand\s*total|total(?:\s+(?:net|due|amount|incl|excl|before|after|inc|ex|vat|payable))?\s*[:£\d]|balance\s*(?:due|:)|amount\s*(?:due|payable)|vat\s*(?:@|:|\d|£)|tax\s*(?:@|:|\d|£)|payment\s|bank\s|sort\s*code|account\s*(?:no|number)|iban\b|terms\b|thank\s*you)/i;
 function fallback(text){
  let m=new RegExp('^(.+?)\\s+(\\d+(?:\\.0+)?)\\s+('+cash+')\\s+('+cash+')(?:\\s+(\\d+(?:\\.\\d+)?)%)?$','i').exec(text);
  if(m)return {name:m[1],quantity:quantity(m[2]),unit_cost_pence:money(m[3]),line_total_pence:money(m[4]),vat_rate:m[5]==null?null:Number(m[5])};
  m=new RegExp('^(\\d+)\\s*[x×]\\s+(.+?)\\s+('+cash+')(?:\\s+('+cash+'))?$','i').exec(text);
  if(m)return {name:m[2],quantity:quantity(m[1]),unit_cost_pence:money(m[3]),line_total_pence:m[4]?money(m[4]):null,vat_rate:null};
  return null;
 }
 function parse(input){
  const lines=typeof input==='string'?input.split(/\r?\n/).map(text=>({text})):input;
  const text=lines.map(l=>l.text).join('\n'),items=[],warnings=new Set(),rates=new Set();let columns=null;
  for(const line of lines){
   const raw=clean(line.text);if(!raw)continue;const detected=header(line);if(detected){columns=detected;continue;}
   if(footer.test(raw)){columns=null;continue;}
   if(/^(?:invoice|credit note|customer|order|delivery|shipping|postage|date|telephone|phone|email|www\.|https?:|vat reg|registered|page\s+\d)\b/i.test(raw))continue;
   let item=null;
   if(columns){const c=cells(line,columns),qty=quantity(c.quantity),unit=money(c.unit),total=money(c.total);if(c.name&&qty!=null&&(unit!=null||total!=null)){
    const calculated=unit==null?total/qty:unit;
    item={name:c.name,quantity:qty,unit_cost_pence:Number.isInteger(calculated)?calculated:null,line_total_pence:total,vat_rate:null};
    if(unit==null){if(!Number.isInteger(calculated))warnings.add('A line total cannot be divided into an exact unit price. Enter that unit price manually.');else warnings.add('Some unit prices were calculated from line total ÷ quantity.');}
    if(c.vat && (columns.some(h=>h.field==='vat'&&h.vatPercent)||/%/.test(c.vat))){const rate=Number(c.vat.replace(/%/g,''));if(Number.isFinite(rate)&&rate>=0&&rate<=100)item.vat_rate=rate;}
   }}
   item??=fallback(raw);
   if(!item||!item.name||item.quantity==null)continue;
   item.name=clean(item.name).slice(0,500);item.source=raw;item.source_file=line.file || '';item.page=line.page || 1;
   if(item.vat_rate!=null)rates.add(item.vat_rate);
   if(item.unit_cost_pence!=null&&item.line_total_pence!=null&&Math.abs(item.quantity*item.unit_cost_pence-item.line_total_pence)>1)warnings.add('A line total differs from quantity × unit price. Check discounts or VAT-inclusive prices.');
   items.push(item);if(items.length>=100){warnings.add('Review limit reached: at most 100 parts can be applied to one issue.');break;}
  }
  for(const m of text.matchAll(/\b(?:vat|tax)\s*(?:rate)?\s*(?:@|:)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*%/gi)){const rate=Number(m[1]);if(rate<=100)rates.add(rate);}
  let vat_rate=rates.size===1?[...rates][0]:null;
  if(rates.size>1)warnings.add('Mixed VAT rates detected. This issue has one VAT percentage; review the amounts and choose the appropriate rate before applying.');
  if(!rates.size&&/(?:no\s+vat|vat\s+exempt|not\s+vat\s+registered|zero[- ]rated)/i.test(text))vat_rate=0;
  if(!rates.size&&vat_rate==null){
   let net=null,tax=null;
   for(const line of lines){const raw=clean(line.text),amount=[...raw.matchAll(new RegExp(cash,'gi'))].at(-1);if(!amount)continue;if(/^(?:sub\s*total|net\s*total|total\s*(?:excl|ex|before)\s*vat)\b/i.test(raw))net=money(amount[0]);if(/^(?:vat|tax)\b/i.test(raw)&&!/(?:reg|number|no\.)/i.test(raw))tax=money(amount[0]);}
   if(net>0&&tax!=null){const rate=Math.round(tax/net*10000)/100;if(rate>=0&&rate<=100&&Math.abs(Math.round(net*rate/100)-tax)<=1){vat_rate=rate;warnings.add('VAT percentage was calculated from the invoice subtotal and VAT amount.');}}
  }
  if(vat_rate==null)warnings.add('VAT percentage could not be confirmed. Enter it in the review; use 0 if no VAT should be added.');
  if(/(?:unit\s*price|all\s*prices|prices)\s*[^\n]{0,20}\b(?:incl(?:ud(?:e|es|ing))?|inc)\.?\s*vat/i.test(text))warnings.add('Invoice prices may include VAT already. Convert unit prices to net amounts or set VAT to 0 to avoid adding it twice.');
  if(/\b(?:credit\s*note|refund)\b/i.test(text))warnings.add('Credit/refund document detected. Negative parts are not supported; review this document manually.');
  if(!items.length)warnings.add('No reliable item rows found. You can add rows manually or edit the detected text and read it again.');
  return {items,vat_rate,warnings:[...warnings],text};
 }
 const api={parse,money,quantity};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.InvoiceParser=api;
})(typeof window!=='undefined'?window:globalThis);
