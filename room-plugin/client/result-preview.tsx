import {useEffect,useRef,useState} from 'react';
import {Image,Text,View} from 'react-native';
import {controllerArtifactRpc} from '../shared/contracts.ts';
import {relativeArtifactPath,type ArtifactPreview} from '../shared/core/artifacts.ts';
import {useRpc} from './rpc.ts';
import {Button,Sheet,usePalette} from './ui.tsx';

// 0.16.0 fix: Android limits each Text; the host Sheet owns the only scrolling container.
function textChunks(text:string){
 const chunks:string[]=[];
 for(let at=0;at<text.length;){
  let end=Math.min(at+8192,text.length);
  if(end<text.length){const newline=text.lastIndexOf('\n',end-1);if(newline>=at+4096)end=newline+1;if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;}
  chunks.push(text.slice(at,end));at=end;
 }
 return chunks;
}

export function ResultPreview({roomId,lineId,round,workdir,resultPath,autoOpen=false,onClose,inline=false,sheet:PreviewSheet=Sheet}:{roomId:string;lineId:string;round:number;workdir:string;resultPath:string;autoOpen?:boolean;onClose?:()=>void;inline?:boolean;sheet?:typeof Sheet}){
 const p=usePalette(),call=useRpc(controllerArtifactRpc),[open,setOpen]=useState(false),[file,setFile]=useState<ArtifactPreview|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false),request=useRef(0);
 const root=relativeArtifactPath(workdir,resultPath);
 useEffect(()=>{request.current++;setOpen(false);setFile(null);setError(null);return()=>{request.current++;};},[roomId,lineId,round,root]);
 const close=()=>{request.current++;setOpen(false);onClose?.();};
 const load=async(path:string)=>{
  const id=++request.current;setOpen(true);setBusy(true);setError(null);setFile(null);
  try{const reply=await call({roomId,line:lineId,round,path});if(id!==request.current)return;if(reply.ok&&reply.file)setFile(reply.file);else setError(reply.error??'预览未取得');}
  catch(e){if(id===request.current)setError(e instanceof Error?e.message:String(e));}finally{if(id===request.current)setBusy(false);}
 };
 useEffect(()=>{if(autoOpen)void load(root);},[autoOpen,roomId,lineId,round,root]);
 return <>{autoOpen?null:<Button business={false} label="看结果文件" icon="FileText" size="sm" onPress={()=>void load(root)} testID={`result-preview-${lineId}-${round}`}/>}
  {/* 0.16.0: the host modal escapes line-row clipping in a narrow desktop panel. */}
  <PreviewSheet nativeModal={!inline} open={open} onClose={close} title={`${lineId} · 第 ${round} 轮 · ${file?.name??'结果文件'}`} narrow={false} testID="result-preview-sheet">
   {busy?<Text style={p.small}>正在读取…</Text>:null}{error?<View style={{gap:8}}><Text style={[p.small,{color:p.t.danger}]}>{error}</Text><Button business={false} label="重试结果文件" onPress={()=>void load(root)}/></View>:null}
   {file?<View style={{gap:12}}><Text selectable style={p.faint}>{file.path} · {file.size.toLocaleString()} 字节{file.truncated?' · 已截断':''}</Text>
    {file.kind==='text'?<View>{textChunks(file.text??'').map((text,i)=><Text key={i} selectable style={p.mono}>{text}</Text>)}</View>:file.kind==='image'&&file.dataUri?<Image source={{uri:file.dataUri}} resizeMode="contain" style={{width:'100%',height:320}} accessibilityLabel={file.name}/>:<Text style={p.small}>{file.kind==='image'?'图片超过 2 MB，仅显示名字和大小':'此类型仅显示名字和大小'}</Text>}
    {file.path!==root?<Button business={false} label="返回结果文件" onPress={()=>void load(root)}/>:null}
    {file.references.length?<View style={{gap:6}}><Text style={p.strong}>结果文件引用</Text>{file.references.map(path=><Button key={path} business={false} label={path} kind="ghost" onPress={()=>void load(path)}/>)}</View>:null}
   </View>:null}
  </PreviewSheet></>;
}
