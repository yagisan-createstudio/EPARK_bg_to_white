/* Static PDF repair. No network or storage APIs. */
(function (root) {
  "use strict";
  const num='([-+]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+))';
  const rect=[num,num,num,num].join('\\s+');
  const pat=new RegExp(num+'\\s+\\1\\s+\\1\\s+sc\\s+'+rect+
    '\\s+re\\s+f\\s+Q\\s+q\\s+'+rect+'\\s+re\\s+W\\s+n\\s+/Perceptual\\s+ri\\s+q\\s+'+
    num+'\\s+0\\s+0\\s+-\\10\\s+'+num+'\\s+'+num+'\\s+cm\\s+/(Sh[0-9]+)\\s+sh(?=\\s|$)', 'g');
  // Quartz may also print transparent gaps of the red diagonal status fill as black.
  const redHatch=new RegExp('c\\s+h\\s+W\\*\\s+n\\s+'+rect+
    '\\s+re\\s+W\\s+n\\s+/Perceptual\\s+ri\\s+q\\s+'+
    num+'\\s+0\\s+0\\s+-\\5\\s+'+num+'\\s+'+num+'\\s+cm\\s+/(Sh[0-9]+)\\s+sh(?=\\s|$)','g');
  // Recognize the EPARK notice by its paint and wording, not its page coordinates.
  const n='[-+]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)';
  function noticeSlices(src){
    const color='(?:scn?|rg)';
    const gs='(?:\\/Gs[0-9]+\\s+gs\\s+)?';
    const white='(?:1(?:\\.0+)?)';
    const box=new RegExp('('+[n,n,n].join('\\s+')+'\\s+'+color+'\\s+'+gs+')('+
      [n,n,'('+n+')','('+n+')'].join('\\s+')+'\\s+re\\s+f)\\s+('+
      [white,white,white].join('\\s+')+'\\s+'+color+'\\s+'+gs+')','g');
    const matrix=Array(6).fill(n).join('\\s+');
    const block=new RegExp('^q\\s+'+matrix+'\\s+cm\\s+BT\\s+'+matrix+
      '\\s+Tm\\s+\\/[^\\s/]+\\s+'+n+'\\s+Tf\\s+(<[^>]*>|\\((?:\\\\[\\s\\S]|[^()\\\\])*\\)|\\[[^\\]]*\\])'+
      '\\s+(?:Tj|TJ)\\s+ET\\s+Q(?=\\s|$)\\s*');
    const matches=[];
    for(const m of src.matchAll(box)){
      const [r,g,b]=m[1].trim().split(/\s+/).slice(0,3).map(Number);
      if(Math.abs(r-105/255)>.002||Math.abs(g-165/255)>.002||Math.abs(b-254/255)>.002||
        +m[4]<=0||+m[3]/+m[4]<8)continue;
      const paintStart=m.index+m[1].length, textStart=m.index+m[0].length;
      let end=textStart, signature='';
      for(let i=0;i<48&&end-textStart<8192;i++){
        const glyph=block.exec(src.slice(end,end+2048));
        if(!glyph)break;
        signature+=[...glyph[1].matchAll(/<([0-9a-f\s]+)>/gi)]
          .map(h=>h[1].replace(/\s/g,'').toLowerCase()).join('');
        if(signature.length>=12&&!signature.startsWith('51164efce6ae'))break;
        end+=glyph[0].length;
        // The date is variable; keep the fixed warning text as the second anchor.
        if(signature.endsWith('4efce6af05da05e205b505fd05f105ce0606057605c75af0466b05c205d305c805b70576')){
          // Keep the color/opacity state, and remove only the two drawing ranges.
          matches.push([paintStart,paintStart+m[2].length],[textStart,end]);
          break;
        }
      }
    }
    return matches.length===2?matches:null;
  }
  async function repair(input, L, {removeNotice=true}={}) {
    const {PDFDocument, PDFName, PDFNumber, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream} = L;
    const doc = await PDFDocument.load(input, { updateMetadata: false, throwOnInvalidObject: true });
    const ctx = doc.context, key = PDFName.of;
    const bytes = raw => {
      if (!(raw instanceof PDFRawStream)) throw Error('stream');
      return new Uint8Array(decodePDFRawStream(raw).decode());
    };
    const dict = (container,name) => container?.lookupMaybe(key(name),PDFDict);
    const value = (d,n) => d.lookupMaybe(key(n),PDFNumber)?.asNumber();
    const ascii = new TextDecoder('latin1');
    const pending = new Map();
    const blocked = new Set();
    let noticeCount=0;
    for (const page of doc.getPages()) {
      const res = page.node.Resources();
      const shades = dict(res,'Shading');
      const contents = page.node.Contents();
      const blocks = (contents instanceof PDFArray ? contents.asArray().map(r=>ctx.lookup(r)) : [contents]).filter(Boolean);
      const parts=blocks.map(bytes);
      const src=parts.map(part=>ascii.decode(part)).join('\n');
      if(removeNotice){
        const cuts=noticeSlices(src);
        if(cuts){
          const raw=new Uint8Array(src.length);
          let pos=0;
          for(const [i,part] of parts.entries()){
            if(i)raw[pos++]=10;
            raw.set(part,pos);
            pos+=part.length;
          }
          const [[a,b],[c,d]]=cuts;
          const result=new Uint8Array(raw.length-(b-a)-(d-c));
          result.set(raw.subarray(0,a));
          result.set(raw.subarray(b,c),a);
          result.set(raw.subarray(d),a+c-b);
          page.node.set(key('Contents'),ctx.register(ctx.flateStream(result)));
          noticeCount++;
        }
      }
      if(!shades)continue;
      const all = [...src.matchAll(/\/(Sh[0-9]+)\s+sh(?=\s|$)/g)];
      for (const hit of src.matchAll(redHatch)) {
        const [,x,y,w,h,scale,tx,ty,name]=hit;
        if(+scale<=0||+w/+h<.4||+w/+h>30||+h/+scale<12||+h/+scale>80||
          Math.abs(+x- +tx)>.08||Math.abs(+y+ +h- +ty)>.08||all.filter(v=>v[1]===name).length!==1)continue;
        const sh=shades.lookupMaybe(key(name),PDFDict);
        if(!sh||value(sh,'ShadingType')!==2)continue;
        const coords=sh.lookupMaybe(key('Coords'),PDFArray);
        if(!coords||coords.size()!==4)continue;
        const [x0,y0,x1,y1]=[0,1,2,3].map(i=>coords.lookup(i,PDFNumber).asNumber());
        const dx=Math.abs(x1-x0),dy=Math.abs(y1-y0);
        if(Math.min(dx,dy)<2||Math.abs(dx-dy)/Math.max(dx,dy)>.04)continue;
        const ref=sh.get(key('Function'));
        if(!(ref instanceof PDFRef))continue;
        const raw=ctx.lookup(ref);
        if(!(raw instanceof PDFRawStream)||value(raw.dict,'FunctionType')!==0||value(raw.dict,'BitsPerSample')!==8)continue;
        const size=raw.dict.lookupMaybe(key('Size'),PDFArray);
        if(!size||size.size()!==1)continue;
        const N=size.lookup(0,PDFNumber).asNumber();
        if(N<100||N>20000)continue;
        const sample=bytes(raw);
        if(sample.length!==N*3)continue;
        let red=0,black=0,valid=true;
        for(let j=0;j<sample.length;j+=3){
          const r=sample[j],g=sample[j+1],b=sample[j+2];
          if(r===235&&g===87&&b===87)red++;
          else if(r===0&&g===0&&b===0)black++;
          else{valid=false;break;}
        }
        if(!valid||red<N*.12||black<N*.12)continue;
        if(pending.has(ref)&&pending.get(ref).tone!==255)blocked.add(ref);
        pending.set(ref,{raw,sample,tone:255});
      }
      const candidates = [...src.matchAll(pat)];
      if (candidates.length < 3) continue;
      const found = new Map();
      for (const m of candidates) {
        const [,base,x,y,w,h,cx,cy,cw,ch,scale,,,name]=m;
        // Quartz rounds fill and clip rectangles separately on some paper sizes.
        const tolerance=Math.max(.01,Number(scale)*.1);
        if([[x,cx],[y,cy],[w,cw],[h,ch]].some(([v,c])=>Math.abs(Number(v)-Number(c))>tolerance))continue;
        const tone = Math.round(Number(base)*255);
        if (![250,255].includes(tone) || +scale<=0 || +w/+h<15 || +h/+scale<12 || +h/+scale>140 || all.filter(v=>v[1]===name).length!==1) continue;
        const sh = shades.lookupMaybe(key(name),PDFDict);
        if (!sh || value(sh,'ShadingType')!==2) continue;
        const ref = sh.get(key('Function'));
        if (!(ref instanceof PDFRef)) continue;
        const raw = ctx.lookup(ref);
        if (!(raw instanceof PDFRawStream) || value(raw.dict,'FunctionType')!==0 || value(raw.dict,'BitsPerSample')!==8) continue;
        const size = raw.dict.lookupMaybe(key('Size'),PDFArray);
        if(!size || size.size()!==1) continue;
        const sampleCount = size.lookup(0,PDFNumber).asNumber();
        if(sampleCount<100 || sampleCount>20000) continue;
        const sample = bytes(raw);
        if(sample.length!==sampleCount*3) continue;
        let zero=0,grid=0,valid=true;
        for(let i=0;i<sample.length;i+=3){
          const v=sample[i];
          if(v!==sample[i+1] || v!==sample[i+2] || (v!==0 && v!==228 && v!==tone)) {valid=false; break;}
          if(v===0) zero++; else if(v===228) grid++;
        }
        if(!valid || grid<3 || zero<sampleCount*.85) continue;
        const prev=found.get(ref);
        if(prev && prev.tone!==tone) {blocked.add(ref);continue;}
        found.set(ref,{raw,sample,tone});
      }
      if (found.size<3) continue;
      for(const [ref,patch] of found) {
        if(pending.has(ref)&&pending.get(ref).tone!==patch.tone) blocked.add(ref);
        pending.set(ref,patch);
      }
    }
    if(blocked.size) throw Error('format');
    if(!pending.size&&!noticeCount) return null;
    for(const [ref,{raw,sample,tone}] of pending){
      const d=raw.dict.clone(ctx);
      for(const n of ['Filter','DecodeParms','Length'])d.delete(key(n));
      ctx.assign(ref, PDFRawStream.of(d, sample.map(v=>v===0?tone:v)));
    }
    return {count:pending.size, noticeCount, bytes:await doc.save({useObjectStreams:false, addDefaultPage:false, updateFieldAppearances:false})};
  }
  if(typeof module!=='undefined'&&module.exports)module.exports=repair;
  else root.repairReservationPdf=repair;
})(globalThis);

