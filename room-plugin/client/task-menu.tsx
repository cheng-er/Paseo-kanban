import {ActionButton as Button,MotionSheet as Sheet} from './motion-ui.tsx';
import {useEffect,useRef,useState} from 'react';
import {Text,View} from 'react-native';
import type {ControllerView,TaskView} from '../shared/core/controller-view.ts';
import type {TaskRun} from './task-board.tsx';
import {Field,usePalette} from './ui.tsx';
export function useTaskMenu(view:ControllerView,run:TaskRun,disabled:boolean){
 const p=usePalette(),[menu,setMenu]=useState<{kind:'goto'|'done'|'rename'|'drop';taskId:string}|null>(null),[text,setText]=useState('');
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),target=view.tasks?.find(t=>t.id===menu?.taskId),close=()=>{clearTimeout(timer.current);setMenu(null);};
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 const open=(kind:'goto'|'done'|'rename'|'drop',t:TaskView)=>{clearTimeout(timer.current);setText(kind==='rename'?t.title:'');setMenu({kind,taskId:t.id});};
 const submit=async(payload:Record<string,unknown>)=>{const ok=await run('task',payload);if(ok)timer.current=setTimeout(close,500);return ok;};
 const items=(t:TaskView)=>[
  {id:'goto',label:'跳到阶段…',icon:'ArrowRightLeft',onPress:()=>open('goto',t)},
  {id:'done',label:'标为完成',icon:'Check',onPress:()=>open('done',t)},
  {id:'rename',label:'改名',icon:'PenLine',onPress:()=>open('rename',t)},
  {id:'drop',label:'放弃任务…',icon:'Archive',danger:true,onPress:()=>open('drop',t)},
 ];
 const notLast=!!target&&target.currentIndex<target.stages.length-1;
 const sheets=<>
  <Sheet open={menu?.kind==='goto'&&!!target} title={target?`${target.id} 跳到阶段`:''} onClose={close} testID="task-goto-sheet"><View style={{gap:10}}><Field value={text} onChangeText={setText} placeholder="原因（往回走时写给总控，可不填）" testID="task-goto-reason"/>{target?.stages.filter(s=>s.id!==target.current).map(s=><Button key={s.id} label={`${s.id} ${s.name}`} disabled={disabled} onPress={()=>submit({op:'goto',task:target.id,stage:s.id,reason:text.trim()})} testID={`task-goto-${s.id}`}/>)}</View></Sheet>
  <Sheet open={menu?.kind==='done'&&!!target} title={target?`${target.id} 标为完成`:''} onClose={close} testID="task-done-sheet"><View style={{gap:12}}><Text style={p.body}>{notLast?`${target!.id} 还没到最后一个阶段；标为完成后，后面的阶段不再做，并告诉总控。`:`把 ${target?.id??''} 标为完成，并告诉总控。`}</Text><Button label="标为完成" kind="primary" disabled={disabled} onPress={()=>target&&submit({op:'done',task:target.id})} testID="task-done-submit"/></View></Sheet>
  <Sheet open={menu?.kind==='rename'&&!!target} title={target?`${target.id} 改名`:''} onClose={close} testID="task-rename-sheet"><View style={{gap:12}}><Field value={text} onChangeText={setText} placeholder="新的任务名" testID="task-rename-input"/><Button label="改名" kind="primary" disabled={disabled||!text.trim()||text.trim()===target?.title} onPress={()=>target&&submit({op:'rename',task:target.id,title:text.trim()})} testID="task-rename-submit"/></View></Sheet>
  <Sheet open={menu?.kind==='drop'&&!!target} title={target?`放弃 ${target.id}`:''} onClose={close} testID="task-drop-sheet"><View style={{gap:12}}><Text style={p.body}>放弃后这个任务收进「已完成」，标「已放弃」，并告诉总控原因。</Text><Field value={text} onChangeText={setText} placeholder="放弃的原因（会告诉总控）" multiline testID="task-drop-input"/><Button label="放弃任务" kind="danger" disabled={disabled||!text.trim()} onPress={()=>target&&submit({op:'drop',task:target.id,reason:text.trim()})} testID="task-drop-submit"/></View></Sheet>
 </>;
 return {items,sheets};
}

