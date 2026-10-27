import fs from 'node:fs';import path from 'node:path';import {execFile} from 'node:child_process';
import type {GitFacts} from '../shared/core/git-facts.ts';
import {isVanishedPathError} from './realpath.ts';
const GIT_TIMEOUT_MS=15000;
function git(dir:string,args:string[]):Promise<string>{
 return new Promise((resolve,reject)=>{
  const child=execFile('git',['-C',dir,...args],{encoding:'utf8',windowsHide:true,timeout:GIT_TIMEOUT_MS,maxBuffer:262144,env:{...process.env,LC_ALL:'C'}},(error,stdout,stderr)=>{
   if(!error)return resolve(stdout);
   const e=error as NodeJS.ErrnoException&{stderr?:string;killed?:boolean};
   e.stderr=String(stderr??'');
   if(e.killed&&e.code===undefined)e.code='ETIMEDOUT';
   reject(e);
  });
  child.stdin?.end();
 });
}
function workspaceVanished(dir:string):boolean{
 try{fs.realpathSync.native(path.resolve(dir));return false;}
 catch(error){if(isVanishedPathError(error))return true;throw error;}
}
// 0.15.6: directory sources can resolve to host-owned worktrees, so archive only after a read-only status check.
export async function workspaceHasChanges(dir:string):Promise<boolean>{
 if(workspaceVanished(dir))return false;
 try{
  try{await git(dir,['rev-parse','--git-dir']);}
  catch(error){const e=error as NodeJS.ErrnoException&{stderr?:string};if(e.code!=='ENOENT'&&/not a git repository/i.test(String(e.stderr??'')))return false;throw error;}
  return (await git(dir,['--no-optional-locks','status','--porcelain'])).length>0;
 }catch(error){if(workspaceVanished(dir))return false;throw error;}
}
export async function collectGitFacts(dir:string,now=Date.now()):Promise<GitFacts>{
 const result:GitFacts={status:'unverified',collectedAt:new Date(now).toISOString(),top:null,objectFormat:null,head:null,dirty:null,submoduleStatus:'',reason:''};
 let real:string;try{real=fs.realpathSync.native(path.resolve(dir));if(!fs.statSync(real).isDirectory())throw Error('不是目录');}catch(error){result.reason='目录无法核对：'+String(error);return result;}
 try{result.top=fs.realpathSync.native((await git(real,['rev-parse','--show-toplevel'])).trim());}
 catch(error){const e=error as NodeJS.ErrnoException&{stderr?:string};if(e.code!=='ENOENT'&&/not a git repository/i.test(String(e.stderr??''))){result.status='not-applicable';result.reason='不是 Git 仓库';}else result.reason='Git 仓库未核对：'+(e.code??e.message);return result;}
 try{
  const hasSubmodules=fs.existsSync(path.join(result.top,'.gitmodules'));
  const [format,head,dirty,submodule]=await Promise.all([
   git(real,['rev-parse','--show-object-format']),
   git(real,['rev-parse','--verify','HEAD']),
   git(real,['status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none']),
   hasSubmodules?git(real,['submodule','status','--recursive']):Promise.resolve(''),
  ]);
  const objectFormat=format.trim();if(!['sha1','sha256'].includes(objectFormat))throw Error('未知对象格式 '+objectFormat);result.objectFormat=objectFormat as 'sha1'|'sha256';
  const headId=head.trim().toLowerCase();if(!(objectFormat==='sha256'?/^[0-9a-f]{64}$/:/^[0-9a-f]{40}$/).test(headId))throw Error('HEAD 对象号无效');result.head=headId;
  result.dirty=dirty.length>0;result.submoduleStatus=submodule.trim();result.status='verified';
 }catch(error){const e=error as NodeJS.ErrnoException;result.reason='Git 事实未核对（HEAD、状态或子模块）：'+(e.code??e.message);}
 return result;
}
