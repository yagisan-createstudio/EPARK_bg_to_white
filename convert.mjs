const el = id => document.getElementById(id);
const fileInput=el('file'), drop=el('drop'), status=el('status'), download=el('download');
const clear=el('clear-file'), fileLabel=el('file-label'), downloadPng=el('download-png'), pngHint=el('png-hint');
const defaultLabel='ファイルを選択する';
let filename='', pngUrl, pdfSaveUrl;
const fileRow=el('file-row');
function removePdfSave(){
  if(pdfSaveUrl)URL.revokeObjectURL(pdfSaveUrl);
  pdfSaveUrl=undefined;
  download.removeAttribute('href');download.removeAttribute('download');download.hidden=true;
}
function preparePdfSave(bytes){
  const name=filename.replace(/\.pdf$/i,'')+'_背景修正版.pdf';
  const pdf=new Blob([bytes],{type:'application/pdf'});
  // Give the browser a direct attachment link rather than opening the PDF viewer.
  pdfSaveUrl=URL.createObjectURL(pdf.slice(0,pdf.size,'application/octet-stream'));
  download.href=pdfSaveUrl;download.download=name;download.hidden=false;
  return pdf;
}
function removePng(){
  if(pngUrl) URL.revokeObjectURL(pngUrl);
  pngUrl=undefined;downloadPng.removeAttribute('href');downloadPng.hidden=true;pngHint.hidden=true;
}
const pngBlob=canvas=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
async function rasterizePng(page, dpi){
  const base=page.getViewport({scale:1});
  // Cap the temporary canvas to avoid large allocations on mobile.
  const scale=Math.min(dpi/72,4608/Math.max(base.width,base.height),Math.sqrt(9_800_000/(base.width*base.height)));
  const view=page.getViewport({scale});
  const exportCanvas=document.createElement('canvas');
  try{
    exportCanvas.width=Math.ceil(view.width);
    exportCanvas.height=Math.ceil(view.height);
    const canvasContext=exportCanvas.getContext('2d',{alpha:false});
    if(!canvasContext)throw Error('PNG canvas unavailable');
    await page.render({canvasContext,viewport:view}).promise;
    return await pngBlob(exportCanvas);
  }finally{
    exportCanvas.width=0;exportCanvas.height=0;
  }
}
async function preparePng(canvas,pdfPage,page,total){
  removePng();
  let blob=null;
  for(const dpi of [300,220]){
    blob=await rasterizePng(pdfPage,dpi).catch(()=>null);
    if(blob)break;
  }
  if(!blob){
    blob=await pngBlob(canvas);
    if(blob)status.textContent='高解像度で書き出せなかったため、プレビューと同じ解像度で保存します。';
  }
  if(!blob)return;
  pngUrl=URL.createObjectURL(blob);
  downloadPng.href=pngUrl;
  downloadPng.download=filename.replace(/\.pdf$/i,'')+'_背景修正版'+(total>1?'_'+page+'ページ':'')+'.png';
  downloadPng.hidden=false;pngHint.hidden=total<=1;
}
const pdfState = ['before','after'].map(id=>({id,canvas:el(id),note:el(id+'-note'),link:el(id+'-link')}));
let working=false, enginePromise, current=1, switching=false;
async function engine(){
  if(!enginePromise) enginePromise=(async()=>{
    const [pdf,worker]=await Promise.all([import('./pdfjs.mjs'),fetch('./pdf-worker.mjs.gz')]);
    if(!worker.ok||!worker.body)throw Error('preview assets');
    const stream=worker.body.pipeThrough(new DecompressionStream('gzip'));
    const blob=new Blob([await new Response(stream).arrayBuffer()],{type:'text/javascript'});
    pdf.GlobalWorkerOptions.workerSrc=URL.createObjectURL(blob);
    return pdf;
  })().catch(e=>{enginePromise=null;throw e;});
  return enginePromise;
}
async function clearPanels(){
  await Promise.all(pdfState.map(async p=>{
    if(p.task)await p.task.destroy().catch(()=>{});
    if(p.url)URL.revokeObjectURL(p.url);
    p.document=p.task=p.url=null;
    p.canvas.hidden=true;p.canvas.width=p.canvas.height=0;
    p.link.hidden=true;p.link.removeAttribute('href');
    p.note.textContent=p.id==='before'?'元のPDFを読み込んでいます…':'変換しています…';
  }));
}
async function draw(p,n){
  if(!p.document)return;
  if(n>p.document.numPages){p.canvas.hidden=true;p.note.textContent='このページはありません。';return;}
  try{
    const page=await p.document.getPage(n);
    const base=page.getViewport({scale:1});
    const view=page.getViewport({scale:Math.min(1600/base.width,1600/base.height)});
    p.canvas.width=Math.ceil(view.width);p.canvas.height=Math.ceil(view.height);
    await page.render({canvasContext:p.canvas.getContext('2d',{alpha:false}),viewport:view}).promise;
    p.canvas.hidden=false;p.note.textContent='';
    if(p.id==='after')await preparePng(p.canvas,page,n,p.document.numPages).catch(()=>{});
  }catch{
    p.canvas.hidden=true;p.note.textContent='プレビューを表示できませんでした。下のリンクからPDFを開けます。';
  }
}
function nav(){
  const count=Math.max(1,...pdfState.map(x=>x.document?.numPages||0));
  el('pages').hidden=count===1;el('page-number').textContent=current+' / '+count;
  el('previous').disabled=working||switching||current<=1;
  el('next').disabled=working||switching||current>=count;
}
async function attach(p,source){
  p.url=URL.createObjectURL(source instanceof Blob?source:new Blob([source],{type:'application/pdf'}));
  p.link.href=p.url;p.link.hidden=false;
  try{
    const pdf=await engine();
    let data=source instanceof Blob?new Uint8Array(await source.arrayBuffer()):new Uint8Array(source);
    p.task=pdf.getDocument({data,isEvalSupported:false,enableXfa:false,useWasm:false,useSystemFonts:true,isOffscreenCanvasSupported:false});
    p.document=await p.task.promise;
    await draw(p,current);
  }catch{
    p.note.textContent='プレビューを表示できませんでした。下のリンクからPDFを開けます。';
  }
}
async function choose(file){
  if(!file||working||switching)return;
  fileInput.value='';
  if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'){status.textContent='PDFファイルを選んでください。';return;}
  if(file.size>35*1024*1024){status.textContent='35 MB以下のPDFを選んでください。';return;}
  working=true;current=1;nav();fileInput.disabled=true;clear.disabled=true;
  filename=file.name;fileLabel.textContent=filename;drop.title=filename;clear.hidden=false;fileRow.classList.add('has-file');removePng();
  drop.setAttribute('aria-busy','true');removePdfSave();
  status.textContent='PDFを確認しています…';
  await clearPanels();
  el('comparison').hidden=false;
  const sourcePreview=attach(pdfState[0],file);
  try{
    const result=await window.repairReservationPdf(await file.arrayBuffer(),window.PDFLib);
    if(!result){
      status.textContent='修正が必要な箇所を見つけられませんでした。元のPDFは変更していません。';
      pdfState[1].note.textContent='修正版はありません。';
    }else{
      const output=attach(pdfState[1],preparePdfSave(result.bytes));
      status.textContent='';
      await output;
    }
  }catch{
    status.textContent='このPDFは変換できませんでした。元のPDFは変更していません。';
    pdfState[1].note.textContent='修正版はありません。';
  }finally{
    await sourcePreview;
    working=false;fileInput.disabled=false;clear.disabled=false;drop.removeAttribute('aria-busy');nav();
  }
}
async function move(delta){
  if(working||switching)return;
  const count=Math.max(1,...pdfState.map(x=>x.document?.numPages||0));
  const n=current+delta;
  if(n<1||n>count)return;
  switching=true;current=n;nav();removePng();clear.disabled=true;
  await Promise.all(pdfState.map(p=>draw(p,n)));
  switching=false;clear.disabled=false;nav();
}
clear.addEventListener('click',async()=>{
  if(working||switching)return;
  working=true;fileInput.disabled=true;clear.disabled=true;
  clear.hidden=true;fileRow.classList.remove('has-file');removePdfSave();removePng();
  filename='';fileInput.value='';fileLabel.textContent=defaultLabel;drop.removeAttribute('title');
  status.textContent='';el('comparison').hidden=true;current=1;
  await clearPanels();
  working=false;fileInput.disabled=false;clear.disabled=false;nav();fileInput.focus();
});
fileInput.addEventListener('change',()=>choose(fileInput.files[0]));
drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('drag');});
drop.addEventListener('dragleave',()=>drop.classList.remove('drag'));
drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('drag');choose(e.dataTransfer.files[0]);});
el('previous').addEventListener('click',()=>move(-1));
el('next').addEventListener('click',()=>move(1));

const dialog=el('pdf-dialog'), dialogCanvas=el('dialog-canvas'), dialogFrame=el('dialog-frame');
let dialogPanel=null, dialogPage=1, dialogToken=0;
function setDialogNav(busy=false){
  const count=dialogPanel?.document?.numPages||1;
  el('dialog-pages').hidden=count<=1;
  el('dialog-number').textContent=dialogPage+' / '+count;
  el('dialog-prev').disabled=busy||dialogPage<=1;
  el('dialog-next').disabled=busy||dialogPage>=count;
}
function dialogNative(){
  dialogCanvas.hidden=true;
  el('dialog-pages').hidden=true;
  dialogFrame.src=dialogPanel.url;
  dialogFrame.hidden=false;
  el('dialog-note').textContent='';
}
async function drawDialog(){
  const p=dialogPanel, n=dialogPage, token=++dialogToken;
  if(!p?.url)return;
  if(!p.document){dialogNative();return;}
  setDialogNav(true);el('dialog-note').textContent='PDFを表示しています…';
  try{
    const page=await p.document.getPage(n);
    const base=page.getViewport({scale:1});
    const view=page.getViewport({scale:Math.min(1800/base.width,1800/base.height)});
    const target=document.createElement('canvas');
    target.width=Math.ceil(view.width);target.height=Math.ceil(view.height);
    await page.render({canvasContext:target.getContext('2d',{alpha:false}),viewport:view}).promise;
    if(!dialog.open||token!==dialogToken)return;
    dialogCanvas.width=target.width;dialogCanvas.height=target.height;
    dialogCanvas.getContext('2d',{alpha:false}).drawImage(target,0,0);
    dialogCanvas.hidden=false;
    el('dialog-note').textContent='';
    setDialogNav();
  }catch{
    if(dialog.open&&token===dialogToken)dialogNative();
  }
}
for(const p of pdfState){
  p.link.addEventListener('click',async e=>{
    if(!p.url||typeof dialog.showModal!=='function')return;
    e.preventDefault();
    dialogPanel=p;
    dialogPage=Math.min(current,p.document?.numPages||1);
    el('dialog-title').textContent=p.id==='before'?'元のPDF':'修正版';
    if(!dialog.open)dialog.showModal();
    await drawDialog();
  });
}
el('dialog-close').addEventListener('click',()=>dialog.close());
dialog.addEventListener('close',()=>{
  dialogToken++;
  dialogPanel=null;dialogCanvas.hidden=true;dialogCanvas.width=dialogCanvas.height=0;
  dialogFrame.hidden=true;dialogFrame.removeAttribute('src');el('dialog-note').textContent='';
  el('dialog-pages').hidden=true;
});
el('dialog-prev').addEventListener('click',()=>{if(dialogPage>1){dialogPage--;drawDialog();}});
el('dialog-next').addEventListener('click',()=>{if(dialogPage<(dialogPanel?.document?.numPages||1)){dialogPage++;drawDialog();}});
