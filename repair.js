/* Static PDF repair. No network or storage APIs. */
(function (root) {
  "use strict";
  const num = '([0-9.]+)';
  const pat = new RegExp(num+'\\s+\\1\\s+\\1\\s+sc\\s+'+num+'\\s+'+num+'\\s+'+num+'\\s+'+num+
    '\\s+re\\s+f\\s+Q\\s+q\\s+\\2\\s+\\3\\s+\\4\\s+\\5\\s+re\\s+W\\s+n\\s+/Perceptual\\s+ri\\s+q\\s+'+
    num+'\\s+0\\s+0\\s+-\\6\\s+[+-]?[0-9.]+\\s+[0-9.]+\\s+cm\\s+/(Sh[0-9]+)\\s+sh(?=\\s)', 'g');
  async function repair(input, L) {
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
    for (const page of doc.getPages()) {
      const res = page.node.Resources();
      const shades = dict(res,'Shading');
      if (!shades) continue;
      const contents = page.node.Contents();
      const blocks = (contents instanceof PDFArray ? contents.asArray().map(r=>ctx.lookup(r)) : [contents]).filter(Boolean);
      const src = blocks.map(s=>ascii.decode(bytes(s))).join('\n');
      const all = [...src.matchAll(/\/(Sh[0-9]+)\s+sh(?=\s|$)/g)];
      const candidates = [...src.matchAll(pat)];
      if (candidates.length < 3) continue;
      const found = new Map();
      for (const m of candidates) {
        const [,base,x,y,w,h,scale,name]=m;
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
    if(!pending.size) return null;
    for(const [ref,{raw,sample,tone}] of pending){
      const d=raw.dict.clone(ctx);
      for(const n of ['Filter','DecodeParms','Length'])d.delete(key(n));
      ctx.assign(ref, PDFRawStream.of(d, sample.map(v=>v===0?tone:v)));
    }
    return {count:pending.size, bytes:await doc.save({useObjectStreams:false, addDefaultPage:false, updateFieldAppearances:false})};
  }
  if(typeof module!=='undefined'&&module.exports)module.exports=repair;
  else root.repairReservationPdf=repair;
})(globalThis);
