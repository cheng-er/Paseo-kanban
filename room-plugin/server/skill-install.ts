import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {RoomSkillAction,RoomSkillState} from '../shared/contracts.ts';

type Entry=RoomSkillState['entries'][number];
type Options={userHome?:string;env?:NodeJS.ProcessEnv;log?:(line:string)=>void};
function normalized(value:string):string{
 const absolute=path.win32.isAbsolute(value)?path.win32.resolve(value):path.resolve(value);
 return absolute.replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
}
function samePath(a:string,b:string):boolean{return process.platform==='win32'?normalized(a)===normalized(b):path.resolve(a)===path.resolve(b);}
function item(file:string):fs.Stats|null{
 try{return fs.lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
function markedSkill(content:string):boolean{
 const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1].replace(/\r/g,'');
 return !!header&&/^name: room-line$/m.test(header)&&/^metadata:\n(?:  [^\n]*\n)*?  owner: discussion-room(?:\n|$)/m.test(header);
}
function pluginDirectory(dir:string):boolean{
 try{return JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8')).name==='discussion-room';}catch{return false;}
}
function ownedSource(source:string):boolean{
 if(path.basename(source)!=='room-line'||path.basename(path.dirname(source))!=='skills')return false;
 try{return markedSkill(fs.readFileSync(path.join(source,'SKILL.md'),'utf8'))&&pluginDirectory(path.dirname(path.dirname(source)));}catch{return false;}
}
function danglingSource(source:string):boolean{
 if(path.basename(source)!=='room-line'||path.basename(path.dirname(source))!=='skills'||item(source))return false;
 const parent=path.dirname(path.dirname(source));
 // 0.16.0 fix: an unavailable volume or an existing foreign library cannot prove plugin ownership.
 return !!item(path.parse(parent).root)&&(!item(parent)||pluginDirectory(parent));
}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);

export class RoomSkillInstaller{
 private readonly source:string;
 private readonly env:NodeJS.ProcessEnv;
 private readonly defaultHome:string;
 private readonly log:(line:string)=>void;
 private state:RoomSkillState;
 constructor(pluginDir:string,{userHome=os.homedir(),env=process.env,log=line=>console.log(line)}:Options={}){
  this.source=path.resolve(pluginDir,'skills','room-line');this.env=env;this.log=log;this.defaultHome=path.join(userHome,'.paseo');
  // 0.16.0 skill: local CLI evidence verifies these roots; .agents also covers Devin without its legacy aliases.
  const roots=[['claude','Claude Code',path.join(userHome,'.claude','skills')],['codex','Codex',path.join(env.CODEX_HOME||path.join(userHome,'.codex'),'skills')],['agents','Codex / Devin（通用）',path.join(userHome,'.agents','skills')]];
  this.state={ok:true,entries:roots.filter((root,i)=>roots.findIndex(other=>samePath(root[2],other[2]))===i).map(([id,label,root])=>({id,label,path:path.join(root,'room-line'),status:'missing',message:'尚未安装'})),content:null,error:null};
 }
 run(action:RoomSkillAction):RoomSkillState{
  if(action==='read')return structuredClone(this.state);
  if(action==='view'){
   try{return {...structuredClone(this.state),content:fs.readFileSync(path.join(this.source,'SKILL.md'),'utf8')};}
   catch(error){return {...structuredClone(this.state),ok:false,content:null,error:errorText(error)};}
  }
  const skip=this.env.PASEO_HOME&&normalized(this.env.PASEO_HOME)!==normalized(this.defaultHome)&&this.env.ROOM_SKILL_INSTALL!=='1'?'非默认测试宿主：跳过技能安装与移除':action==='install'&&this.env.ROOM_SKILL_INSTALL==='0'?'ROOM_SKILL_INSTALL=0：已关闭安装':null;
  const entries=this.state.entries.map(row=>{
   if(skip)return {...row,status:'skipped' as const,message:skip};
   try{return this.change(row,action);}
   catch(error){return {...row,status:'failed' as const,message:errorText(error)};}
  });
  this.state={ok:!entries.some(row=>row.status==='failed'),entries,content:null,error:null};
  // 0.16.0 fix: one summary makes successful, skipped and conflicting installs visible in host logs.
  this.log(`0.16.0 skill${this.state.ok?'':' warning'} ${action}: `+entries.map(row=>`[${row.id}] ${row.path}: ${row.message}`).join('；'));
  return structuredClone(this.state);
 }
 private change(row:Entry,action:'install'|'remove'):Entry{
  if(action==='install'&&!ownedSource(this.source))throw Error('插件自带技能缺失或归属标记无效');
  const before=item(row.path);
  if(!before){
   if(action==='remove')return {...row,status:'missing',message:'未安装'};
   fs.mkdirSync(path.dirname(row.path),{recursive:true});this.link(this.source,row.path);
   return {...row,status:'installed',message:'已安装'};
  }
  const oldTarget=before.isSymbolicLink()?path.resolve(path.dirname(row.path),fs.readlinkSync(row.path)):null;
  const danglingOwned=oldTarget&&danglingSource(oldTarget);
  if(!oldTarget||!ownedSource(oldTarget)&&!danglingOwned)return {...row,status:'conflict',message:'同名技能已存在，未安装；无法核实归属，不移除'};
  if(action==='install'&&!danglingOwned&&samePath(fs.realpathSync(oldTarget),fs.realpathSync(this.source)))return {...row,status:'current',message:'已是最新'};
  // 0.16.0 skill: recheck identity before unlink; unlink never follows the junction into its target.
  const current=item(row.path);
  if(!current?.isSymbolicLink()||current.dev!==before.dev||current.ino!==before.ino||path.resolve(path.dirname(row.path),fs.readlinkSync(row.path))!==oldTarget)throw Error('联接已变动，本次未操作');
  fs.unlinkSync(row.path);
  if(action==='remove')return {...row,status:'removed',message:'已移除本插件技能联接'};
  try{this.link(this.source,row.path);}
  catch(error){
   let recovery='旧联接未恢复';
   try{if(!item(row.path)){this.link(oldTarget,row.path);recovery='已恢复旧联接';}}catch(restoreError){recovery+=`：${errorText(restoreError)}`;}
   throw Error(`${errorText(error)}；${recovery}`);
  }
  return {...row,status:'installed',message:'已改指到当前插件'};
 }
 private link(source:string,destination:string):void{fs.symlinkSync(source,destination,process.platform==='win32'?'junction':'dir');}
}
