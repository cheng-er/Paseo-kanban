import fs from 'node:fs';import path from 'node:path';import {dataHome} from './config.ts';import {prefsFile,writeAtomic} from './store.ts';import {SESSION_DEFAULTS,validateSessionPreferences,type SessionPreferences} from '../shared/core/session-preferences.ts';
export function sessionPreferencesFile():string{return path.join(dataHome(),'session-prefs.json');}
export interface RuntimeSessionPreferences{prefsVersion:number;values:SessionPreferences;error:string|null}
interface RuntimePrefsCache{key:string;value:RuntimeSessionPreferences}
let runtimeCache:RuntimePrefsCache|null=null;
function fileStamp(file:string):string{try{const stat=fs.statSync(file);return `${stat.mtimeMs}:${stat.size}`;}catch{return 'missing';}}
/** O03: mtime+size of both the current file and the legacy fallback; content changes without either are out of scope. */
function runtimePrefsKey():string{return `${fileStamp(sessionPreferencesFile())}|${fileStamp(prefsFile())}`;}
/** B03: runtime reads continue on defaults and keep archive switches off; the settings page keeps `readSessionPreferences`. */
export function readSessionPreferencesForRuntime():RuntimeSessionPreferences{
 const key=runtimePrefsKey();
 if(runtimeCache?.key===key)return runtimeCache.value;
 const value=readRuntimePreferencesUncached();
 runtimeCache={key,value};
 return value;
}
function readRuntimePreferencesUncached():RuntimeSessionPreferences{
 try{return {...readSessionPreferences(),error:null};}
 catch(error){
  // The failing file is the one that exists: session-prefs.json, or the legacy prefs.json it replaces.
  const file=fs.existsSync(sessionPreferencesFile())?sessionPreferencesFile():prefsFile(),reason=error instanceof Error?error.message:String(error);
  return {prefsVersion:0,values:structuredClone(SESSION_DEFAULTS),error:`会话管理设置文件读不出：${file}（${reason}）。已按默认值继续，归档暂停。请到设置页重新保存，或删除该文件恢复默认。`};
 }
}
export function readSessionPreferences():{prefsVersion:number;values:SessionPreferences}{const file=sessionPreferencesFile();
 if(fs.existsSync(file)){const raw=JSON.parse(fs.readFileSync(file,'utf8'));if(!Number.isInteger(raw.prefsVersion)||raw.prefsVersion<1)throw Error('会话管理设置版本损坏');return {prefsVersion:raw.prefsVersion,values:validateSessionPreferences(raw.values)};}
 const values=structuredClone(SESSION_DEFAULTS);if(fs.existsSync(prefsFile())){const old=JSON.parse(fs.readFileSync(prefsFile(),'utf8'));if(!old||typeof old!=='object'||old.finishSessions!==undefined&&!['archive','keep'].includes(old.finishSessions))throw Error('旧会话归档设置损坏');if(old.finishSessions==='keep')values.archive.implementation=false;}return {prefsVersion:0,values};}
export function writeSessionPreferences(values:unknown,baseVersion:number){const current=readSessionPreferences();if(baseVersion!==current.prefsVersion)return {ok:false,code:'conflict',error:'设置已在另一窗口变化；本地编辑已保留',...current};const next={prefsVersion:current.prefsVersion+1,values:validateSessionPreferences(values)};writeAtomic(sessionPreferencesFile(),JSON.stringify(next,null,2)+'\n');runtimeCache=null;return {ok:true,code:null,error:null,...next};}
