import {collectGitFacts} from './git-facts.ts';
import {reviewGitChecks,type GitFacts} from '../shared/core/git-facts.ts';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { sha256 } from './store.ts';
import type { FactCheck, RoundRole } from '../shared/core/controller.ts';
import { MAIN_GIT_CHECK, MAIN_GIT_CHECK_NOTE } from '../shared/core/check-names.ts';

export function gitStatusDigest(dir: string): Promise<string | null> {
  return new Promise(resolve => {
    const child = execFile('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => resolve(error ? null : sha256(stdout)));
    child.stdin?.end();
  });
}
export interface ResultFile {
  path: string; exists: boolean; fresh: boolean | null; text: string; truncated: boolean; lastLine: string | null; report: string | null; error: string | null;
}
/** Count the whole 回报 section, including nested headings. Fenced examples are not headings;
 * multiple sections are combined so a second section cannot escape the same length limit. */
function reportSections(text:string,truncated:boolean):string|null{
  const lines=text.split(/\r?\n/),sections:string[][]=[];
  const last=lines.findLastIndex(line=>!!line.trim());
  let depth=0,current:string[]|null=null,fence:{char:string;size:number}|null=null;
  for(const [i,line] of lines.entries()){
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line);
    if(marker){
      if(!fence)fence={char:marker[1][0],size:marker[1].length};
      else if(marker[1][0]===fence.char&&marker[1].length>=fence.size&&!line.slice(marker[0].length).trim())fence=null;
      current?.push(line);continue;
    }
    if(!fence){
      const heading=/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
      if(heading){
        if(current&&heading[1].length<=depth)current=null;
        if(!current&&heading[2]==='回报'){depth=heading[1].length;current=[];sections.push(current);continue;}
      }
      if(i===last&&/^(?:自检退出码|结论)[ \t]*[:：]/.test(line)){current=null;continue;}
    }
    current?.push(line);
  }
  if(current&&truncated)return null;
  return sections.length?sections.map(lines=>lines.join('\n').trim()).join('\n').trim():null;
}
/** The detail view gets at most 64 KiB; checking the final line does not load a huge file. */
export function readControllerResult(workdir: string, role: RoundRole, startedAt: string): ResultFile {
  const file = path.join(workdir, role === 'review' ? 'REVIEW.md' : 'DELIVERY.md');
  const base: ResultFile = { path: file, exists: false, fresh: null, text: '', truncated: false, lastLine: null, report: null, error: null };
  let fd: number | null = null;
  try {
    const stat = fs.statSync(file); base.exists = true;
    if (!stat.isFile()) throw Error('结果路径不是文件');
    const relative = path.relative(fs.realpathSync.native(workdir), fs.realpathSync.native(file));
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('结果文件指向工作目录之外');
    base.fresh = stat.mtimeMs > Date.parse(startedAt);
    fd = fs.openSync(file, 'r');
    const size = Math.min(stat.size, 65536), first = Buffer.alloc(size);
    const read = fs.readSync(fd, first, 0, size, 0);
    base.text = first.subarray(0, read).toString('utf8'); base.truncated = stat.size > 65536;
    let tail = base.text;
    if (base.truncated) { const end = Buffer.alloc(65536); const count = fs.readSync(fd, end, 0, end.length, stat.size - end.length); tail = end.subarray(0, count).toString('utf8'); }
    base.lastLine = tail.trimEnd().split(/\r?\n/).at(-1) ?? '';
    base.report=reportSections(base.text,base.truncated);
    return base;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') { base.error = error instanceof Error ? error.message : String(error); base.fresh = null; }
    return base;
  } finally { if (fd !== null) fs.closeSync(fd); }
}
export async function checkControllerResult(input: {reportChars?:number;lineId?:string;gitPlanned?:GitFacts;gitEnded?:GitFacts; workdir: string; mainDir: string; role: RoundRole; startedAt: string; turnStatus: 'idle' | 'error' | 'permission' | 'unverified'; mainDigest: string | null; lastReply: string|null }): Promise<{ checks: FactCheck[]; verdict: string | null; resultPath: string; report: string }> {
  const file = readControllerResult(input.workdir, input.role, input.startedAt);
  const checks: FactCheck[] = [
    { name: '回合正常结束', status: input.turnStatus === 'unverified' ? 'unverified' : input.turnStatus === 'idle' ? 'passed' : 'failed', detail: input.turnStatus === 'idle' ? '空闲，未出错、未等批准' : input.turnStatus === 'permission' ? '正在等待原生批准' : input.turnStatus === 'error' ? '回合出错' : '本启动周期没有观察到回合正常结束' },
    { name: '结果文件新鲜', status: file.error ? 'unverified' : file.exists && file.fresh ? 'passed' : 'failed', detail: file.error ?? (!file.exists ? '文件不存在' : file.fresh ? '修改时间晚于本轮开始' : '文件早于或等于本轮开始') },
  ];
  let verdict: string | null = null;
  if (!file.exists || file.error) checks.push({ name: '末行格式', status: 'unverified', detail: file.error ?? '没有可读取的结果文件' });
  else if (input.role === 'review') {
    const match = /^结论\s*[:：]\s*(通过|不通过)$/.exec(file.lastLine ?? ''); verdict = match?.[1] ?? null;
    checks.push({ name: '末行格式', status: match ? 'passed' : 'failed', detail: match ? `文件原文结论：${verdict}` : '末行应为 结论: 通过 或 结论: 不通过' });
  } else {
    const match = /^自检退出码\s*[:：]\s*(-?\d+)$/.exec(file.lastLine ?? ''), code = match ? Number(match[1]) : null;
    checks.push({ name: '末行格式', status: code === 0 ? 'passed' : 'failed', detail: match ? `自检退出码：${code}` : '末行应为 自检退出码: <数字>' });
  }
  const now = await gitStatusDigest(input.mainDir);
  checks.push({ name: MAIN_GIT_CHECK, status: input.mainDigest === null || now === null ? 'unverified' : input.mainDigest === now ? 'passed' : 'failed', detail: input.mainDigest === null || now === null ? '不是 Git 仓库或无法取得状态摘要' : input.mainDigest === now ? `Git 状态摘要相同（${MAIN_GIT_CHECK_NOTE}）` : 'git status --porcelain 摘要已改变' });
  if(input.lineId&&input.gitEnded){if(input.role==='review')checks.push(...reviewGitChecks(input.lineId,file.text.split(/\r?\n/)[0]??'',input.gitPlanned,input.gitEnded));if(checks[3].status==='unverified'&&input.mainDigest===null&&(await collectGitFacts(input.mainDir)).status==='not-applicable')checks[3]={name:MAIN_GIT_CHECK,status:'not-applicable',detail:'主工作区不是 Git 仓库；没有 Git 摘要可比，未声称主目录内容未改'};}
  // Only newly planned rounds carry this contract. Check original content before summary clipping;
  // changing the rules later must not change the agreement or re-grade historical rounds.
  if(input.reportChars!==undefined){
    const limit=input.reportChars,count=(text:string)=>Array.from(text.replace(/\r\n/g,'\n').trim()).length;
    const lengthCheck=(name:string,text:string|null,unavailable:string|null):FactCheck=>{
      if(unavailable)return {name,status:'unverified',detail:unavailable};
      if(!text?.trim())return {name,status:'failed',detail:name==='回报长度'?'缺少非空的「## 回报」章节':'没有非空的最终回复'};
      const n=count(text);return {name,status:n<=limit?'passed':'failed',detail:`${n} 字 / 上限 ${limit} 字（按 Unicode 字符计数，含内部空白）`};
    };
    checks.push(lengthCheck('回报长度',file.report,file.error??(!file.exists?'没有可读取的结果文件':file.truncated?'结果文件过大，无法核对全文中的所有回报章节':null)));
    checks.push(lengthCheck('最终回复长度',input.lastReply,input.lastReply===null?'本轮最终回复未取得':null));
  }
  const report = file.report || (input.role === 'review' && verdict ? reviewSummary(file, verdict) : '') || replyTail(input.lastReply??'');
  return { checks, verdict, resultPath: file.path, report };
}
// 0.14.3 (E03): a review card without a 回报 section leads with the verdict and the report's
// first real paragraph — never the session's opening words. The 验收对象 header line is skipped.
function reviewSummary(file: ResultFile, verdict: string): string {
  let first = '';
  for (const line of file.text.split(/\r?\n/).slice(1)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) { if (first) break; continue; }
    first += (first ? '\n' : '') + t;
  }
  return Array.from(`终验报告已生成，结论：${verdict}${first ? `。${first}` : ''}`).slice(0, 200).join('');
}
// 0.14.3 (E03): with no usable file content the summary is the tail of the latest reply — the last
// whole non-empty paragraphs that fit, starting on a paragraph boundary rather than mid-sentence at
// the greeting.
function replyTail(text: string): string {
  const parts = text.split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean);
  // r1 (RV06): nothing usable → empty summary; never fall back to the raw whitespace input.
  if (!parts.length) return '';
  let out = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const joined = out ? parts[i] + '\n\n' + out : parts[i];
    if (Array.from(joined).length > 200) break;
    out = joined;
  }
  if (out) return out;
  // r1 (RV06): the last paragraph alone overflows — lead with its start and mark the cut,
  // never a mid-sentence suffix.
  return Array.from(parts.at(-1)!).slice(0, 199).join('') + '…';
}
