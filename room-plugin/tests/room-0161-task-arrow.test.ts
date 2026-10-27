import test from 'node:test';
import assert from 'node:assert/strict';
import { taskBoardRuntime } from './helpers/task-board-harness.ts';

test('0.16.1 regression: arrow and whole card share navigation and operations stay outside the card',()=>{
 const {mr,mod}=taskBoardRuntime(),opened:string[]=[];
 const task:any={id:'T1',n:1,title:'箭头任务',status:'active',revision:1,totalMs:0,currentIndex:0,current:'T1.1',unregistered:[],stages:[{id:'T1.1',name:'实施',state:'current',spentMs:0,quietMs:0,stuck:false,worker:{kind:'controller'},lineIds:[]}]};
 const props:any={view:{tasks:[task],lines:[]},disabled:false,run:async()=>true,renderLine:()=>null,onOpenTask:(id:string)=>opened.push(id)};
 mr.render({type:mod.TaskBoard,props});
 const row=mr.nodes().find(n=>n.props.testID==='task-row-T1')!;assert.equal(row.type,'Pressable');
 const nodes=mr.nodes(row);assert.ok(nodes.some(n=>n.type==='Icon'&&n.props.name==='ChevronRight'));
 assert.equal(nodes.some(n=>n.type==='MenuButton'),false);assert.equal(nodes.filter(n=>n.type==='Pressable').length,1);
 row.props.onPress();assert.deepEqual(opened,['T1']);assert.equal(mr.nodes().some(n=>n.props.testID==='task-stages-T1'),false);
 mr.render({type:mod.TaskDetail,props:{...props,taskId:'T1',onBack(){}}});
 const rename=mr.nodes().find(n=>n.props.testID==='task-operation-rename')!;rename.props.onPress();mr.render();
 assert.ok(mr.nodes().some(n=>n.props.testID==='task-rename-sheet'));assert.deepEqual(opened,['T1']);
});
