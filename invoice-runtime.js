/* Browser-only PDF text extraction and local OCR. No invoice contents leave this tab. */
(function(root){
 const base='/vendor/invoice/';let scriptPromise;
 function abort(signal){if(signal?.aborted)throw new DOMException('Invoice reading cancelled.','AbortError');}
 function loadOCR(){return scriptPromise??=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=base+'tesseract.min.js';script.onload=()=>resolve(root.Tesseract);script.onerror=()=>{scriptPromise=null;reject(Error('The local OCR files could not load. Refresh the page and try again.'));};document.head.append(script);});}
 function positionLines(words,file,page){
  const groups=[];for(const word of words.filter(w=>w.text.trim()).sort((a,b)=>a.y-b.y||a.x-b.x)){
   let line=groups.find(l=>Math.abs(l.y-word.y)<=Math.max(3,word.height*.4));if(!line){line={y:word.y,words:[]};groups.push(line);}line.words.push(word);
  }
  return groups.sort((a,b)=>a.y-b.y).map(line=>{line.words.sort((a,b)=>a.x-b.x);return {text:line.words.map(w=>w.text).join(' '),words:line.words,file,page};});
 }
 function splitItem(item){const result=[],parts=[...item.str.matchAll(/\S+/g)],length=Math.max(1,item.str.length);for(const match of parts)result.push({text:match[0],x:item.transform[4]+item.width*match.index/length,y:-item.transform[5],width:item.width*match[0].length/length,height:item.height || 12});return result;}
 async function read(files,{signal,onProgress=()=>{}}={}){
  if(!files.length)throw Error('Choose an invoice PDF or image first.');if(files.length>8)throw Error('Read up to 8 invoice files at a time.');
  let worker=null,pdf=null,pdfTask=null,pages=0;const lines=[],warnings=[];
  const stop=()=>{worker?.terminate().catch(()=>{});pdfTask?.destroy().catch(()=>{});};signal?.addEventListener('abort',stop,{once:true});
  async function ocr(image,file,page){
   abort(signal);if(!worker){onProgress('Loading the local invoice reader…');const api=await loadOCR();abort(signal);worker=await api.createWorker('eng',1,{workerPath:base+'worker.min.js',corePath:base+'core',langPath:base+'lang',workerBlobURL:false,cacheMethod:'none',logger:m=>{if(m.status==='recognizing text')onProgress('Reading '+file+' · '+Math.round((m.progress||0)*100)+'%');}});abort(signal);}
   const {data}=await worker.recognize(image,{}, {text:true,blocks:true});abort(signal);
   if(data.confidence<70)warnings.push(file+': some text is unclear. Check names and amounts carefully.');
   const words=(data.blocks || []).flatMap(b=>b.paragraphs||[]).flatMap(p=>p.lines||[]).flatMap(l=>l.words||[]).map(w=>({text:w.text,x:w.bbox.x0,y:w.bbox.y0,width:w.bbox.x1-w.bbox.x0,height:w.bbox.y1-w.bbox.y0}));
   return words.length?positionLines(words,file,page):String(data.text || '').split(/\r?\n/).map(text=>({text,file,page}));
  }
  try{
   for(const file of files){
    abort(signal);if(!file.size||file.size>25*1024*1024)throw Error('Invoice reading supports files up to 25 MB each. Larger invoices can still be attached and entered manually.');
    if(/\.pdf$/i.test(file.name)||file.type==='application/pdf'){
     onProgress('Reading PDF '+file.name+'…');const lib=await import(base+'pdf.min.mjs');lib.GlobalWorkerOptions.workerSrc=base+'pdf.worker.min.mjs';lib.GlobalWorkerOptions.rendererSrc=base+'pdf.renderer.min.mjs';
     pdfTask=lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,wasmUrl:base+'wasm/',standardFontDataUrl:base+'standard_fonts/',cMapUrl:base+'cmaps/',cMapPacked:true});
     pdf=await pdfTask.promise;abort(signal);if(pages+pdf.numPages>10)throw Error('Read at most 10 invoice pages at a time. Split a longer invoice or enter its parts manually.');
     for(let n=1;n<=pdf.numPages;n++){
      abort(signal);onProgress('Reading '+file.name+' · page '+n+' of '+pdf.numPages);const page=await pdf.getPage(n),content=await page.getTextContent();let pageLines=positionLines(content.items.filter(i=>i.str).flatMap(splitItem),file.name,n);
      if(!root.InvoiceParser.parse(pageLines).items.length){const initial=page.getViewport({scale:2}),scale=Math.min(2,2500/Math.max(initial.width/2,initial.height/2)),viewport=page.getViewport({scale}),canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;const recognised=await ocr(canvas,file.name,n);canvas.width=canvas.height=0;if(root.InvoiceParser.parse(recognised).items.length||!pageLines.length)pageLines=recognised;}
      lines.push(...pageLines);pages++;page.cleanup();
     }
     await pdfTask.destroy();pdfTask=null;pdf=null;
    }else if(/\.(?:png|jpe?g|gif|webp)$/i.test(file.name)||/^image\//.test(file.type)){
     if(++pages>10)throw Error('Read at most 10 invoice pages at a time.');const image=await createImageBitmap(file);const scale=Math.min(1,2500/Math.max(image.width,image.height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);image.close();lines.push(...await ocr(canvas,file.name,1));canvas.width=canvas.height=0;
    }else throw Error('Choose a PDF, JPG, PNG, GIF or WebP invoice.');
   }
   abort(signal);const result=root.InvoiceParser.parse(lines);result.warnings=[...new Set([...warnings,...result.warnings])];return result;
  }catch(error){if(signal?.aborted)throw new DOMException('Invoice reading cancelled.','AbortError');if(error.name==='PasswordException')throw Error('This PDF is password-protected. Upload an unlocked copy or enter its parts manually.');throw error;}
  finally{signal?.removeEventListener('abort',stop);if(worker)await worker.terminate().catch(()=>{});if(pdfTask)await pdfTask.destroy().catch(()=>{});}
 }
 root.LocalInvoiceReader={read};
})(window);
