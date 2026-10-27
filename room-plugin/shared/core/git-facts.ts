import type {FactCheck} from './controller.ts';
export interface GitFacts {
 status:'verified'|'not-applicable'|'unverified';collectedAt:string;top:string|null;objectFormat:'sha1'|'sha256'|null;head:string|null;dirty:boolean|null;submoduleStatus:string;reason:string;
}
const sameDir=(a:string|null,b:string|null)=>!!a&&!!b&&a.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase()===b.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
export function gitFactsLabel(f:GitFacts|undefined):string {return !f?'未采集':f.status==='not-applicable'?'不适用':f.status==='unverified'?'未核对：'+f.reason:`${f.head} · git status ${f.dirty?'不干净':'干净'}`;}
export function reviewGitChecks(line:string,firstLine:string,before:GitFacts|undefined,after:GitFacts):FactCheck[]{
 if(!before)return [{name:'Git 事实',status:'unverified',detail:'本轮派活时未采集，不回填历史 HEAD'}];
 if(before.status==='not-applicable'&&after.status==='not-applicable')return [{name:'Git 事实',status:'not-applicable',detail:'工作目录不是 Git 仓库'}];
 if(before.status!=='verified'||after.status!=='verified')return [{name:'Git 事实',status:'unverified',detail:`开工：${gitFactsLabel(before)}；结束：${gitFactsLabel(after)}`}];
 const header=/^验收对象[：:]\s*(L\d+)\s*@\s*([0-9a-fA-F]+)[，,]\s*git status (干净|不干净)\s*$/.exec(firstLine.replace(/^\uFEFF/,''));
 const make=(name:string,ok:boolean,detail:string):FactCheck=>({name,status:ok?'passed':'failed',detail});
 return [
  make('报告首行',!!header,header?'已解析验收对象首行':'首行应写 验收对象：Lx @ <完整对象号>，git status 干净/不干净'),
  make('验收线号',header?.[1]===line,`本轮 ${line}；报告 ${header?.[1]??'未提供'}`),
  make('Git 对象格式',!!header&&before.objectFormat===after.objectFormat&&header[2].length===(before.objectFormat==='sha256'?64:40),`仓库对象格式 ${before.objectFormat}；报告必须是完整对象号`),
  make('Git 仓库',sameDir(before.top,after.top),`开工仓库 ${before.top}；结束仓库 ${after.top}`),
  make('Git HEAD 前后',before.head===after.head,`开工 ${before.head}；结束 ${after.head}`),
  make('报告对象号',header?.[2]?.toLowerCase()===before.head&&header?.[2]?.toLowerCase()===after.head,`报告 ${header?.[2]??'未提供'}；与开工、结束分别比对`),
  make('报告工作区状态',!!header&&(header[3]==='不干净')===before.dirty&&(header[3]==='不干净')===after.dirty,`开工 ${before.dirty?'不干净':'干净'}；结束 ${after.dirty?'不干净':'干净'}。dirty 相同不能证明内容没变；父仓库核对不覆盖子模块内部内容一致性。`),
 ];
}
