import test from 'node:test';
import assert from 'node:assert/strict';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {observeButtonAgent,openAgentFromButton} from '../client/panel-target.ts';

function harness(){
 const mr=miniReact(),calls:any[]=[],opened:any[]=[],state:any={close:0,ok:true,stale:false};
 const view:any={roomId:'r',baseSeq:42,health:{ready:true},closed:false,controller:{agentId:'c',workspaceId:'w'},waitingCount:4,attention:[
  {id:'d',action:'approve-batch',pendingIds:['p']},{id:'t',action:'task-confirm',taskId:'T1',title:'新任务',revision:3},{id:'perm',action:'open-agent',agentId:'worker',title:'会话批准'},{id:'other',kind:'quiet',title:'没动静',action:'line-detail'},
 ],pending:[{id:'p',input:{title:'实施'},config:{alias:'标准'}}],tasks:[{id:'T1',revision:3,stages:[]}]};
 const actions:any={pending:false,error:null,run:async(...args:any[])=>{calls.push(args);if(!state.ok)actions.error='修订已变化';return state.ok;}};
 const ui:any={usePalette:()=>({t:{},row:{},small:{},strong:{},faint:{}})};
 for(const name of ['PaletteProvider','PopoverHost','Button','BusinessGate'])ui[name]=name;
 const mod=loadSource('client/attention-popover.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text',Pressable:'Pressable'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'}},{
  'client/ui.tsx':ui,'client/dispatch-steps.tsx':{CardIcon:'CardIcon'},'client/controller-api.ts':{useControllerActions:()=>actions},'client/verified-room.ts':{useVerifiedRoom:()=>({view,stale:state.stale,isFresh:()=>!state.stale,refresh(){}})},
 });
 const props:any={theme:{},layout:{compact:true},host:{id:'h'},context:'agent',agentId:'c',roomId:'r',client:{openSurface:(...args:any[])=>opened.push(args)},navigation:{openAgent:(id:any)=>opened.push(id)},close:()=>state.close++};
 const render=()=>mr.render({type:mod.AttentionPopover,props});render();
 const press=async(label:string)=>{const b=mr.nodes().find(n=>n.type==='Button'&&n.props.label===label);assert.ok(b,label);await b.props.onPress();await Promise.resolve();render();};
 return {mr,view,props,calls,state,actions,opened,render,press};
}
test('WP8 popover shares all attention types, exact task labels, verified base revision and closes on success',async()=>{
 const h=harness();assert.match(h.mr.text(),/等你处理（4）/);assert.ok(h.mr.nodes().find(n=>n.type==='PaletteProvider'));assert.ok(h.mr.nodes().find(n=>n.type==='PopoverHost'));
 await h.press('开始');assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0])),['task',{op:'confirm',task:'T1',revision:3},42]);assert.equal(h.state.close,1);
 await h.press('不建');assert.equal(h.calls[1][1].op,'decline');
 await h.press('批准');assert.equal(h.calls[2][0],'approve');await h.press('不派');assert.equal(h.calls[3][1].reason,'主持人在输入框旁选择不派');
 await h.press('去会话');assert.deepEqual(h.opened[0],['rooms']);await h.press('看看');assert.deepEqual(h.opened[1],['rooms']);
 await h.press('打开任务台');assert.equal(h.opened.length,3);
});
test('WP8 popover session navigation survives the surface mount and consumes its target once',()=>{
 const calls:string[]=[],client={openSurface:(id:string)=>calls.push(id)};openAgentFromButton(client,'navigation-test','worker');
 const off=observeButtonAgent('navigation-test',id=>calls.push(id));off();const off2=observeButtonAgent('navigation-test',id=>calls.push(id));off2();assert.deepEqual(calls,['rooms','worker']);
 const off3=observeButtonAgent('navigation-test',id=>calls.push(id));openAgentFromButton(client,'navigation-test','second');off3();assert.deepEqual(calls,['rooms','worker','rooms','second']);
});
test('WP8 failed popover action stays open with its reason; stale data cannot write',async()=>{
 const h=harness();h.state.ok=false;await h.press('批准');assert.equal(h.state.close,0);assert.match(h.mr.text(),/修订已变化/);
 h.state.stale=true;h.render();await h.press('开始');assert.equal(h.calls.length,1);
});



test('0.16.0 fix A02 session navigation expires after ten seconds',t=>{
 const calls:string[]=[],client={openSurface:(id:string)=>calls.push(id)};let now=1000;t.mock.method(Date,'now',()=>now);
 openAgentFromButton(client,'expired-target','worker');now+=10001;
 const off=observeButtonAgent('expired-target',id=>calls.push(id));off();assert.deepEqual(calls,['rooms']);
});

test('0.16.0 fix A01 popover count matches expanded rows including uncounted attention',async()=>{
 const h=harness();h.view.waitingCount=0;h.view.attention[3].counted=false;h.view.pending.push({id:'p2',input:{title:'二线'}});h.view.attention[0].pendingIds.push('p2');h.render();
 assert.match(h.mr.text(),/等你处理（5）/);assert.equal(h.mr.nodes().filter(n=>n.type==='View'&&n.props.testID?.startsWith('wait-')).length,5);
});
