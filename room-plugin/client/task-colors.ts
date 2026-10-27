import type { Tokens } from './ui.tsx';
import type { ControllerLineView, ControllerRoundView, TaskStageView, TaskView, ControllerView } from '../shared/core/controller-view.ts';

// 0.18 colors: keep contrast adjustment local so legacy palettes remain untouched.
function rgb(color:string):number[]|null{
 const h=color?.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
 if(h){const s=h[1].length===3?h[1].split('').map(c=>c+c).join(''):h[1];return [0,2,4].map(i=>parseInt(s.slice(i,i+2),16));}
 const m=color?.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);return m?m.slice(1,4).map(Number):null;
}
export function blend(a:string,b:string,weight:number):string{
 const x=rgb(a),y=rgb(b);return x&&y?`rgb(${x.map((v,i)=>Math.round(v*weight+y[i]*(1-weight))).join(',')})`:a;
}
export function contrast(a:string,b:string):number{
 const lum=(c:number[])=>c.map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[0.2126,0.7152,0.0722][i],0);
 const x=rgb(a),y=rgb(b);if(!x||!y)return NaN;const l=lum(x),r=lum(y);return (Math.max(l,r)+0.05)/(Math.min(l,r)+0.05);
}
export function readable(color:string,background:string,foreground:string,ratio=4.5):string{
 const initial=contrast(color,background);
 if(!Number.isFinite(initial)||initial>=ratio)return color;
 for(let i=1;i<=20;i++){const c=blend(foreground,color,i/20);if(contrast(c,background)>=ratio)return c;}
 return foreground;
}
export function statusColor(t:Tokens,state:string):string{
 const token=['running','dispatching','checking','current','active'].includes(state)?t.info:
 ['delivered','queued'].includes(state)?t.lav:state==='done'?t.ok:
 ['permission','pending','question','waiting','blocked'].includes(state)?t.warn:
 ['error','interrupted','canceled','aborted'].includes(state)?t.danger:state==='skipped'?t.lav:t.muted;
 return readable(token,t.surface,t.fg);
}
export function lineColor(t:Tokens,line:Pick<ControllerLineView,'done'|'phase'>,round?:Pick<ControllerRoundView,'phase'|'aborted'|'quiet'>|null):string{
 return statusColor(t,line.done?'done':round?.aborted?'aborted':['error','interrupted','canceled'].includes(round?.phase??line.phase)?round?.phase??line.phase:round?.quiet?'blocked':round?.phase??line.phase);
}
export function stageColor(t:Tokens,s:TaskStageView,view?:Pick<ControllerView,'lines'>&Partial<Pick<ControllerView,'pending'|'questions'>>):string{
 if(s.state!=='current')return statusColor(t,s.state);
 return statusColor(t,stageStatus(s,view??{lines:[]}));
}
export function taskColor(t:Tokens,task:TaskView,view:Pick<ControllerView,'lines'>):string{
 return task.status==='active'&&task.stages[task.currentIndex]?stageColor(t,task.stages[task.currentIndex],view):statusColor(t,task.status);
}
// 0.18 colors: Claude terracotta and DeepSeek blue follow their marks; monochrome vendors use distinct theme hues.
export function boardProviderColors(t:Tokens,provider:string):{bg:string;fg:string}{
 const base:Record<string,string>={claude:t.dark?'#e89b7f':'#a74628',codex:t.ok,devin:t.info,deepseek:t.dark?'#87a4ff':'#365bd6',kimi:t.accent};
 const color=base[provider.toLowerCase()]??t.muted,bg=blend(color,t.surface,0.10);
 return {bg,fg:readable(color,bg,t.fg)};
}
export function boardTokens(t:Tokens):Tokens{
 const surface=blend(t.fg,t.bg,t.dark?0.035:0.025),surface2=blend(t.fg,t.bg,t.dark?0.065:0.045);
 const warnSoft=blend(t.warn,t.bg,0.06);
 const safe=(c:string)=>[t.bg,surface,surface2,warnSoft].reduce((color,bg)=>readable(color,bg,t.fg),c);
 return {...t,surface,surface2,warnLine:blend(t.warn,t.border,0.35),fg2:safe(t.fg2),muted:safe(t.muted),faint:safe(t.faint),warn:safe(t.warn),danger:safe(t.danger),info:safe(t.info),ok:safe(t.ok),warnSoft};
}

// 0.18 colors: v8 uses pale tracks independently from readable status text.
export function stageTrack(t:Tokens,s:TaskStageView,view?:Pick<ControllerView,'lines'>&Partial<Pick<ControllerView,'pending'|'questions'>>):string{
 return s.state==='todo'||s.state==='skipped'?blend(t.fg,t.bg,t.dark?0.10:0.09):s.state==='done'?blend(t.ok,t.bg,0.70):stageColor(t,s,view);
}
export function statusLabel(state:string):string{
 return ({running:'运行中',dispatching:'派出中',checking:'核对中',delivered:'待验收',queued:'待验收',permission:'等你批准',pending:'等你同意',question:'有提问',blocked:'卡住',error:'出错',interrupted:'被打断',canceled:'已取消',aborted:'已中止',done:'已完成',stopped:'已停止',current:'总控在做',todo:'未做',skipped:'跳过'} as Record<string,string>)[state]??state;
}
export function stageStatus(s:TaskStageView,view:Pick<ControllerView,'lines'>&Partial<Pick<ControllerView,'pending'|'questions'>>):string{
 if(s.state!=='current')return s.state;
 const lines=view.lines.filter(l=>s.lineIds.includes(l.id)&&!l.done);
 const error=lines.find(l=>l.current?.aborted||['error','interrupted','canceled'].includes(l.phase));
 if(error)return error.current?.aborted?'aborted':error.phase;
 if(s.stuck)return 'blocked';
 const wait=lines.find(l=>['permission','pending'].includes(l.phase));
 if(wait)return wait.phase;
 if(view.pending?.some(p=>p.input.taskStage===s.id))return 'pending';
 if(view.questions?.some(q=>q.answer===null&&q.taskId===s.id.split('.')[0]))return 'question';
 return s.worker?.kind==='line'?s.worker.phase:'current';
}
