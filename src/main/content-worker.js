const {parentPort:threadPort,workerData:threadData}=require('node:worker_threads');
const parentPort=threadPort||{on:(event,handler)=>process.on(event,handler),postMessage:value=>process.send?.(value)};
const workerData=threadData||JSON.parse(process.env.SHI_NIAN_CONTENT_CONFIG);
if(!threadPort)process.on('disconnect',()=>process.exit());
const fs=require('node:fs/promises');
const {StringDecoder}=require('node:string_decoder');
const {Readable}=require('node:stream');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {signature}=require('../shared/file-signature');
const TEXT_LIMIT=2097152,FILE_LIMIT=100*1024*1024,XML_LIMIT=30000000;
let database,cacheGet,cachePut;
async function cachedText(file){
  if(!database){database=new DatabaseSync(workerData.database);database.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS content(file TEXT PRIMARY KEY,stamp TEXT NOT NULL,text TEXT NOT NULL)');cacheGet=database.prepare('SELECT text FROM content WHERE file=? AND stamp=?');cachePut=database.prepare('INSERT INTO content VALUES(?,?,?) ON CONFLICT(file) DO UPDATE SET stamp=excluded.stamp,text=excluded.text');}
  const stat=await fs.lstat(file);if(!stat.isFile())return '';const stamp=signature(stat),cached=cacheGet.get(file,stamp);if(cached){if(signature(await fs.lstat(file))!==stamp)throw Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});return cached.text;}
  const text=await extract(file,stat);if(text.length>TEXT_LIMIT)throw new Error('提取文字超过 2 MB 限制');if(signature(await fs.lstat(file))!==stamp)throw Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});
  cachePut.run(file,stamp,text);return text;
}
let ocr;
async function recognize(image){
  if(!ocr){const {createWorker}=require('tesseract.js');const directory=workerData.modelDirectory;await fs.mkdir(directory,{recursive:true});for(const code of ['eng','chi_sim']){const model=require(`@tesseract.js-data/${code}`);const source=path.join(path.dirname(model.langPath),'4.0.0_best_int',`${code}.traineddata.gz`);try{await fs.copyFile(source,path.join(directory,`${code}.traineddata.gz`),require('node:fs').constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}}ocr=await createWorker('eng+chi_sim',1,{langPath:directory,gzip:true,cacheMethod:'none',logger:()=>{}});}
  return(await ocr.recognize(image)).data.text;
}
// Stop oversized text and compressed Office XML during extraction rather
// than building the entire result first. Keep the existing character limits.
function accumulator(limit,message){
  let value='',length=0;
  return{append(part){length+=part.length;if(length>limit)throw new Error(message);value+=part;},get text(){return value;},get length(){return length;}};
}
async function readBuffer(file,stat,limit,message){
  if(stat.size>limit)throw new Error(message);
  // One allocation based on the observed size. A racing grow/shrink must not
  // silently read or parse a truncated document or allocate unbounded memory.
  const handle=await fs.open(file,'r');
  const changed=()=>Object.assign(new Error('文件在内容识别期间发生变化'),{code:'FILE_CHANGED',path:file});
  try{
    const buffer=Buffer.allocUnsafe(stat.size);let offset=0;
    while(offset<buffer.length){const {bytesRead}=await handle.read(buffer,offset,Math.min(1024*1024,buffer.length-offset),offset);if(!bytesRead)throw changed();offset+=bytesRead;}
    if((await handle.read(Buffer.allocUnsafe(1),0,1,offset)).bytesRead)throw changed();
    return buffer;
  }finally{await handle.close();}
}
function* textNodes(node,key=''){
  if(node==null)return;
  if(Array.isArray(node)){for(const child of node)yield* textNodes(child,key);return;}
  if(typeof node==='object'){for(const [k,v]of Object.entries(node))yield* textNodes(v,k);return;}
  if(/(^|:)(t|v)$/.test(key)||key==='#text')yield String(node);
}
async function office(file,ext,stat){
  const zip=await require('jszip').loadAsync(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件'));
  const {XMLParser}=require('fast-xml-parser');const parser=new XMLParser({ignoreAttributes:false,parseTagValue:false});
  const output=accumulator(TEXT_LIMIT,'提取文字超过 2 MB 限制');let total=0;
  const pattern=ext==='.docx'?/^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/:ext==='.pptx'?/^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/:/^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;
  for(const entry of Object.values(zip.files).filter(e=>pattern.test(e.name)).sort((a,b)=>a.name.localeCompare(b.name))){
    const xml=accumulator(XML_LIMIT-total,'Office 展开内容超过 30 MB 限制'),decoder=new StringDecoder('utf8');
    const stream=entry.nodeStream('nodebuffer');
    try{for await(const chunk of Readable.wrap(stream))xml.append(decoder.write(chunk));}finally{stream.destroy();}
    xml.append(decoder.end());total+=xml.length;
    let first=true;for(const value of textNodes(parser.parse(xml.text))){if(!first)output.append(' ');output.append(value);first=false;}output.append('\n');
  }
  return output.text;
}
async function extract(file,stat){
  if(stat.size>FILE_LIMIT)throw new Error('内容识别仅支持 100 MB 以下文件');
  const ext=path.extname(file).toLowerCase();
  if(['.docx','.xlsx','.pptx'].includes(ext))return office(file,ext,stat);
  if(['.png','.jpg','.jpeg','.bmp','.tif','.tiff','.webp'].includes(ext)){
    const {loadImage,createCanvas}=require('@napi-rs/canvas');const image=await loadImage(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件'));if(image.width*image.height>40000000)throw new Error('图片超过 4000 万像素限制');const canvas=createCanvas(image.width,image.height);canvas.getContext('2d').drawImage(image,0,0);return recognize(canvas.toBuffer('image/png'));
  }
  if(ext==='.pdf'){
    const canvas=require('@napi-rs/canvas');for(const key of ['DOMMatrix','ImageData','Path2D'])if(!globalThis[key])globalThis[key]=canvas[key];
    const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const base=path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g,'/')+'/';
    const loading=pdfjs.getDocument({data:new Uint8Array(await readBuffer(file,stat,FILE_LIMIT,'内容识别仅支持 100 MB 以下文件')),useSystemFonts:true,isImageDecoderSupported:false,isOffscreenCanvasSupported:false,useWasm:false,isEvalSupported:false,cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/'});const doc=await loading.promise;
    try{if(doc.numPages>100)throw new Error('PDF 超过 100 页限制');const text=accumulator(TEXT_LIMIT,'提取文字超过 2 MB 限制');for(let n=1;n<=doc.numPages;n++){const page=await doc.getPage(n);const data=await page.getTextContent();const line=data.items.map(i=>i.str||'').join(' ');if(line.trim())text.append(line+'\n');else{const viewport=page.getViewport({scale:2});if(viewport.width*viewport.height>40000000)throw new Error('PDF 页面过大');const surface=canvas.createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));await page.render({background:"rgb(255,255,255)",canvas:surface,canvasContext:surface.getContext('2d'),viewport}).promise;text.append((await recognize(surface.toBuffer('image/png')))+'\n');}page.cleanup();}return text.text;}finally{await loading.destroy();}
  }
  if(['.txt','.md','.csv','.json','.xml','.html','.htm','.log','.yaml','.yml','.js','.ts','.css','.sql','.ini'].includes(ext)){if(stat.size>TEXT_LIMIT)throw new Error('文本超过 2 MB 限制');const data=await readBuffer(file,stat,TEXT_LIMIT,'文本超过 2 MB 限制');return data[0]===255&&data[1]===254?data.subarray(2).toString('utf16le'):data.toString('utf8');}
  throw new Error(`不支持内容识别的格式：${ext||'无扩展名'}（支持 PDF、DOCX、XLSX、PPTX、图片及文本）`);
}
let queue=Promise.resolve();parentPort.on('message',({id,file})=>{queue=queue.then(async()=>{try{parentPort.postMessage({id,text:await cachedText(file)});}catch(error){parentPort.postMessage({id,error:error.message,code:error.code});}});});
