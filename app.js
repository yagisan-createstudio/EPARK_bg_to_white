"use strict";
const field=document.querySelector('#file'), drop=document.querySelector('#drop'), info=document.querySelector('#status'), link=document.querySelector('#download');
let working=false, url;
async function handle(file){
  if(!file||working)return;
  if(url)URL.revokeObjectURL(url);
  url=undefined; link.hidden=true; link.removeAttribute('href');
  if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'){info.textContent='PDFファイルを選んでください。';return;}
  if(file.size>35*1024*1024){info.textContent='35 MB以下のPDFを選んでください。';return;}
  working=true; drop.setAttribute('aria-busy','true'); info.textContent='黒い背景を確認しています…';
  try {
    await new Promise(resolve=>setTimeout(resolve,30));
    const result=await repairReservationPdf(await file.arrayBuffer(),PDFLib);
    if(!result){info.textContent='修正できる黒い背景が見つかりませんでした。元のファイルは変更していません。';return;}
    url=URL.createObjectURL(new Blob([result.bytes],{type:'application/pdf'}));
    link.href=url;link.download=file.name.replace(/\.pdf$/i,'')+'_背景修正版.pdf';
    info.textContent='変換できました。下のボタンから保存できます。';link.hidden=false;
  } catch {
    info.textContent='このPDFは変換できませんでした。開ける元の予約表PDFを選び直してください。';
  } finally {working=false;drop.removeAttribute('aria-busy');field.value='';}
}
field.addEventListener('change',()=>handle(field.files[0]));
drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('drag');});
drop.addEventListener('dragleave',()=>drop.classList.remove('drag'));
drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('drag');handle(e.dataTransfer.files[0]);});
