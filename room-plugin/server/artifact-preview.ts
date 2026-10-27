import fs from 'node:fs';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import type {ArtifactPreview} from '../shared/core/artifacts.ts';

export const ARTIFACT_DENIED='只能预览这一轮的结果文件和其中引用的文件';
const TEXT_LIMIT=256*1024,IMAGE_LIMIT=2*1024*1024,REFERENCE_LINE_LIMIT=64*1024;
const images:Record<string,string>={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp'};
const binary=new Set(['.pdf','.zip','.gz','.7z','.rar','.tar','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.exe','.dll','.bin','.ico','.bmp','.tif','.tiff','.avif','.mp3','.mp4','.wav','.woff','.woff2']);
const deny=():never=>{throw Error(ARTIFACT_DENIED);};
function inside(root:string,file:string){const rel=path.relative(root,file);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);}
function relative(value:string){if(!value||value.length>4000||/[\0:\r\n]/.test(value)||path.win32.isAbsolute(value)||path.posix.isAbsolute(value))deny();return value.replace(/\\/g,'/');}
function key(value:string){return process.platform==='win32'?value.toLowerCase():value;}
function safeFile(root:string,file:string){
 let real:string;
 try{real=fs.realpathSync.native(file);}catch(error){
  // 0.16.0: a missing leaf still has a real parent; a junction outside the copy must not enter the whitelist.
  if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??'')){
   let parent=path.dirname(file);
   for(;;){try{const actual=fs.realpathSync.native(parent);if(!inside(root,path.resolve(actual,path.relative(parent,file))))deny();break;}
    catch(parentError){if(!['ENOENT','ENOTDIR'].includes((parentError as NodeJS.ErrnoException).code??''))throw parentError;const next=path.dirname(parent);if(next===parent)throw parentError;parent=next;}}
  }
  throw error;
 }
 if(!inside(root,real))deny();
 const stat=fs.statSync(real);if(stat.nlink>1)throw Error('不能预览硬链接文件');if(!stat.isFile())throw Error('预览路径不是文件');return {real,stat};
}
function checkedFd(file:string,expected:fs.Stats){
 const fd=fs.openSync(file,'r');try{const stat=fs.fstatSync(fd);if(stat.nlink>1)throw Error('不能预览硬链接文件');if(stat.dev!==expected.dev||stat.ino!==expected.ino||stat.size!==expected.size)throw Error('文件已变化，请重试');if(!stat.isFile())throw Error('预览路径不是文件');return fd;}catch(error){fs.closeSync(fd);throw error;}
}
function read(file:string,limit:number,expected:fs.Stats):Buffer{
 // 0.16.0: compare the opened file identity so replacing a checked path cannot race the read.
 const fd=checkedFd(file,expected);try{const bytes=Buffer.alloc(Math.min(limit,expected.size));let n=0;
  while(n<bytes.length){const count=fs.readSync(fd,bytes,n,bytes.length-n,n);if(!count)break;n+=count;}return bytes.subarray(0,n);
 }finally{fs.closeSync(fd);}
}
// 0.16.0: parse destinations only; rendering Markdown must never fetch a URL or load arbitrary local files.
function referencesIn(text:string):string[]{
 const refs:string[]=[];
 for(const match of text.matchAll(/\]\(\s*(<[^>\r\n]+>|(?:\\.|[^\s()]|\([^()\r\n]*\))+)/g))refs.push(match[1].startsWith('<')?match[1].slice(1,-1):match[1]);
 for(const match of text.matchAll(/^\s{0,3}\[[^\]\r\n]+\]:\s*(<[^>\r\n]+>|\S+)/gm))refs.push(match[1].startsWith('<')?match[1].slice(1,-1):match[1]);
 for(const match of text.matchAll(/(?<!`)`([^`\r\n]+)`(?!`)/g))refs.push(match[1]);
 return refs;
}
function resultReferences(file:string,stat:fs.Stats):string[]{
 const fd=checkedFd(file,stat),decoder=new StringDecoder('utf8'),bytes=Buffer.alloc(65536),refs=new Set<string>();let carry='',size=0,discarding=false;
 const collect=()=>{for(const ref of referencesIn(carry))refs.add(ref);};
 // 0.16.0 fix: skip an entire line above 64 KiB UTF-8 so carry and scan cost stay bounded.
 try{for(;;){
  const n=fs.readSync(fd,bytes,0,bytes.length,null),text=n?decoder.write(bytes.subarray(0,n)):decoder.end();
  for(let at=0;at<text.length;){
   const newline=text.indexOf('\n',at),end=newline<0?text.length:newline,part=text.slice(at,end);
   if(!discarding){size+=Buffer.byteLength(part);if(size>REFERENCE_LINE_LIMIT){carry='';size=0;discarding=true;}else carry+=part;}
   if(newline<0)break;
   if(!discarding)collect();carry='';size=0;discarding=false;at=newline+1;
  }
  if(!n){if(!discarding)collect();break;}
 }}finally{fs.closeSync(fd);}
 return [...refs];
}
export function previewArtifact(workdir:string,resultPath:string,requested:string):ArtifactPreview{
 const base=path.resolve(workdir),root=fs.realpathSync.native(base),input=relative(requested),target=path.resolve(base,input);
 if(!inside(base,target)||!resultPath||/[\0\r\n]/.test(resultPath))deny();
 const result=path.resolve(base,resultPath),resultFile=safeFile(root,result),allowed=new Map<string,string>();
 if(!inside(base,result))deny();const resultRel=path.relative(base,result).replace(/\\/g,'/');allowed.set(key(resultRel),resultRel);
 for(const raw of resultReferences(resultFile.real,resultFile.stat)){
  let ref:string;try{const destination=raw.replace(/\\([ ()])/g,'$1').split(/[?#]/)[0];ref=relative(decodeURIComponent(destination));}catch{continue;}
  if(!/[\/\\]/.test(ref)&&!/^.+\.[a-zA-Z][a-zA-Z0-9]{0,9}$/.test(ref))continue;
  const file=path.resolve(path.dirname(result),ref);if(!inside(base,file))continue;
  try{safeFile(root,file);}catch(error){if(error instanceof Error&&error.message==='不能预览硬链接文件'&&key(file)===key(target))throw error;if(error instanceof Error&&[ARTIFACT_DENIED,'预览路径不是文件','不能预览硬链接文件'].includes(error.message))continue;if(!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))throw error;continue;}
  const rel=path.relative(base,file).replace(/\\/g,'/');allowed.set(key(rel),rel);
 }
 const rel=path.relative(base,target).replace(/\\/g,'/');if(!allowed.has(key(rel)))deny();
 const {real,stat}=safeFile(root,target),ext=path.extname(real).toLowerCase();
 const file:ArtifactPreview={path:rel,name:path.basename(target),size:stat.size,kind:'other',truncated:false,references:[...allowed.values()].filter(p=>key(p)!==key(resultRel))};
 if(images[ext]){file.kind='image';if(stat.size<=IMAGE_LIMIT)file.dataUri=`data:${images[ext]};base64,${read(real,IMAGE_LIMIT,stat).toString('base64')}`;return file;}
 if(binary.has(ext))return file;
 const bytes=read(real,TEXT_LIMIT,stat);if(bytes.some(b=>b<32&&![9,10,13].includes(b)))return file;
 try{file.truncated=stat.size>TEXT_LIMIT;file.text=new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:file.truncated});file.kind='text';}catch{file.truncated=false;}
 return file;
}
