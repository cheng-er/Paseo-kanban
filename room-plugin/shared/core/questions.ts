export interface QuestionOption {key:string;text:string}
export interface ControllerQuestion {id:string;n:number;question:string;options:QuestionOption[];recommend:string;taskId:string|null;askedAt:string;answer:string|null;answeredAt:string|null}
export const ASK_USAGE='room-line ask "<问题>" --option "A=<文字>" --option "B=<文字>" --recommend <键> [--task Tn] --room <房间编号>';
export function questionSpec(question:unknown,options:unknown,recommend:unknown,task:unknown=null):{question:string;options:QuestionOption[];recommend:string;taskId:string|null}{
 const fail=(reason:string):never=>{throw Error(`${reason}。正确写法：${ASK_USAGE}`);};
 if(typeof question!=='string'||!question.trim()||question.length>4000)fail('问题要有 1–4000 个字');
 if(!Array.isArray(options)||options.length<2||options.length>6)fail('需要 2–6 个选项');
 const choices=options as QuestionOption[];
 if(choices.some(o=>!o||typeof o.key!=='string'||!/^[A-F]$/.test(o.key)||typeof o.text!=='string'||!o.text.trim()||o.text.length>500)||new Set(choices.map(o=>o.key)).size!==choices.length)fail('选项键必须是不重复的 A–F，文字要有 1–500 个字');
 if(typeof recommend!=='string'||!choices.some(o=>o.key===recommend))fail('--recommend 必填，且必须是其中一个选项键');
 if(task!==null&&(typeof task!=='string'||!/^T[1-9][0-9]{0,3}$/.test(task)))fail('--task 要写任务编号 Tn');
 return {question:question as string,options:choices.map(o=>({...o})),recommend:recommend as string,taskId:task as string|null};
}
export function askedNote(id:string){return `已交给主持人：${id}。等回答期间只做不受这个问题影响的事，受影响的线先不派；收到回答会以主持人消息送到。`;}
export function answeredText(q:ControllerQuestion){return `主持人回答 ${q.id}：选 ${q.answer}（${q.options.find(o=>o.key===q.answer)!.text}）。`;}
