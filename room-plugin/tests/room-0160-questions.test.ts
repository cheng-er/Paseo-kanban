import test from 'node:test';
import assert from 'node:assert/strict';
const {parseArgs}=await import(new URL('../commands/room-line.mjs',import.meta.url).href);
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {roomCards} from '../shared/core/room-cards.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {until} from './helpers/fake.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {Room} from '../server/store.ts';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {readOnlyExplanation} from '../shared/core/controller-presentation.ts';

const rid='abcdef12-1234-4234-8234-abcdef123456';
const argv=['ask','怎么做','--option','A=先验证','--option','B=直接做','--recommend','A','--room',rid];
test('WP8 ask parses repeated options, required recommendation and optional task',()=>{
 const p=parseArgs([...argv,'--task','T1']);assert.equal(p.command,'ask');assert.equal(p.options.question,'怎么做');assert.deepEqual(JSON.parse(p.options.choices),[{key:'A',text:'先验证'},{key:'B',text:'直接做'}]);assert.equal(p.options.recommend,'A');
});
for(const [name,args] of [
 ['missing recommendation',argv.slice(0,6).concat(['--room',rid])],['one option',['ask','问题','--option','A=一个','--recommend','A','--room',rid]],
 ['duplicate key',[...argv,'--option','A=重复']],['lowercase key',argv.map(s=>s==='A=先验证'?'a=先验证':s)],['unknown recommendation',argv.map(s=>s==='A'?'F':s)],
 ['empty text',argv.map(s=>s==='A=先验证'?'A= ':s)],['extra positional',[...argv,'多余']],['unknown flag',[...argv,'--fast']],['stage as task',[...argv,'--task','T1.1']],
 ['missing equals',argv.map(s=>s==='A=先验证'?'AB':s)],['too many options',[...argv,'--option','C=三','--option','D=四','--option','E=五','--option','F=六','--option','G=七']],
] as const)test(`WP8 ask rejects ${name} with correct usage`,()=>assert.throws(()=>parseArgs([...args]),/正确写法：room-line ask/));

async function fixture(){
 const f=await controllerFixture({tasks:true}),room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);let n=0;
 const ask=(options:any={},id=`ask-${++n}`)=>f.service.command({requestId:id,roomId:room.id,command:'ask',line:null,options:{question:'怎么做',choices:JSON.stringify([{key:'A',text:'先验证'},{key:'B',text:'直接做'}]),recommend:'A',...options},callerId:null});
 const answer=(question:string,key:string,id=`answer-${++n}`,target=rpc)=>target.act({requestId:id,roomId:room.id,baseSeq:room.state.lastSeq,action:'question-answer',payload:{question,key}});
 const view=()=>buildControllerView(room.state,room.events,undefined,f.service.health());
 return {...f,room,rpc,ask,answer,view};
}
test('WP8 questions number monotonically, project cards and waiting counts, and answer only once across clients',async()=>{
 const f=await fixture();try{
  const first=await f.ask({},'same-ask');assert.equal(first.ok,true,first.error);assert.equal(first.note,'已交给主持人：Q1。等回答期间只做不受这个问题影响的事，受影响的线先不派；收到回答会以主持人消息送到。');
  await f.ask({},'same-ask');await f.ask();assert.equal(f.view().attentionCount,2);assert.equal(f.view().waitingCount,2);
  const cards=roomCards(f.room.state,f.room.events).filter(c=>c.data.type==='question');assert.equal(cards.length,2);assert.equal(cards[0].data.title,'Q1 等你拍板');
  const results=await Promise.all([f.answer('Q1','A'),f.answer('Q1','B','other',new ControllerRpc(f.service))]);assert.equal(results.filter(r=>r.ok).length,1);assert.equal(results.find(r=>!r.ok)?.error,'已经回答过了');
  assert.equal(f.room.events.filter(e=>e.event==='question_answered').length,1);assert.equal(f.view().waitingCount,1);
  const notice=f.room.state.controller!.notices.find(n=>n.text==='主持人回答 Q1：选 A（先验证）。');assert.ok(notice);assert.equal(notice.kind,'host');
  assert.deepEqual(validateEvents(f.room.events),[]);
 }finally{f.cleanup();}
});
test('WP8 ask validates RPC arguments and rejects ended or missing tasks',async()=>{
 const f=await fixture();try{
  for(const options of [{recommend:''},{choices:'bad'},{choices:'[]'},{task:'T999'},{question:' '},{recommend:'F'}]){const r=await f.ask(options);assert.equal(r.ok,false);assert.match(r.error??'',/正确写法：room-line ask/);}
  await f.service.command({requestId:'task-new',roomId:f.room.id,command:'task',line:null,options:{'task-action':'new',title:'任务',steps:'["做"]'},callerId:null});
  assert.equal((await f.ask({task:'T1'})).ok,true);const t=f.room.state.controller!.tasks![0];await f.rpc.act({requestId:'decline',roomId:f.room.id,baseSeq:f.room.state.lastSeq,action:'task',payload:{op:'decline',task:t.id}});
  assert.equal((await f.ask({task:'T1'})).ok,false);
 }finally{f.cleanup();}
});
test('WP8 answers reuse delivery queue and do not interrupt a running controller turn',async()=>{
 const f=await fixture();try{
  await f.ask();const controller=f.room.state.controller!.agentId!;await until(()=>f.fake.agents.get(controller)!.status==='idle');
  f.fake.nativeSend(controller,'稍等',{reply:'完成',delayMs:60});const before=f.fake.userMessages(controller);await f.answer('Q1','B');
  const delivery=await f.service.deliver(f.room);assert.equal(delivery.sent,false);assert.equal(f.fake.userMessages(controller),before);
  await until(()=>f.fake.agents.get(controller)!.status==='idle');await f.service.deliver(f.room,{force:true,acknowledged:true,pendingCount:0,requestId:'deliver-answer'});
  assert.ok(f.fake.agents.get(controller)!.timeline.some(i=>i.type==='user_message'&&i.text?.includes('主持人回答 Q1：选 B（直接做）。')));
 }finally{f.cleanup();}
});
test('WP8 question marker records minimum writer, reloads on this writer and rejects a future writer',async()=>{
 const f=await fixture();let reopened:Room|undefined;try{
  await f.ask();await f.ask();const markers=f.room.events.filter(e=>e.event==='controller_protocol_upgraded');assert.equal(markers.length,1);assert.equal(markers[0].min_writer_version,'0.16.0');
  f.room.close();reopened=new Room(f.room.recordDir,f.room.events,()=>{});assert.equal(reopened.readOnlyReason,null);reopened.close();
  reopened=new Room(f.room.recordDir,f.room.events.map(e=>e.event==='controller_protocol_upgraded'?{...e,min_writer_version:'9.9.9'}:e),()=>{});assert.match(readOnlyExplanation(reopened.readOnlyReason),/记录由较新的插件写入，当前只能查看/);
 }finally{reopened?.close();f.cleanup();}
});
test('WP8 question actions appear in the shared panel and narrow task page',async()=>{
 const f=await fixture();const panel=panelHarness();try{
  await f.ask();Object.assign(panel.view,f.view());const calls:any[]=[];panel.actions.run=async(...a:any[])=>{calls.push(a);return true;};panel.render();
  assert.ok(panel.find('Button',p=>p.label==='A. 先验证（推荐）'));await panel.find('Button',p=>p.label==='B. 直接做')!.props.onPress();assert.equal(calls[0][0],'question-answer');
  const page=controllerRoomHarness(f.view());assert.match(page.text(),/Q1\s+等你拍板/);await page.find('Button',p=>p.label==='A. 先验证（推荐）')!.props.onPress();assert.equal(page.calls[0][1].question,'Q1');
 }finally{panel.dispose();f.cleanup();}
});
for(const recovery of ['retry','repair'] as const)test(`WP8 answer notice ${recovery} fills a missing queue record without duplicating the answer`,async()=>{
 const f=await fixture();try{
  await f.ask();const append=f.room.append.bind(f.room);let fail=true;
  f.room.append=draft=>{if(fail&&draft.event==='notice_queued'&&draft.notice_id==='answer-Q1'){fail=false;throw Error('injected gap');}return append(draft);};
  const first=await f.answer('Q1','A','recover-answer');assert.equal(first.ok,false);assert.equal(first.code,'unconfirmed');
  if(recovery==='retry')assert.equal((await f.answer('Q1','A','recover-answer')).ok,true);else f.service.repairNotices(f.room);
  assert.equal(f.room.events.filter(e=>e.event==='question_answered').length,1);assert.equal(f.room.state.controller!.notices.filter(n=>n.id==='answer-Q1').length,1);
 }finally{f.cleanup();}
});



test('0.16.0 fix A03 answered question emphasizes actual selection instead of recommendation',async()=>{
 const f=await fixture();try{
  await f.ask();await f.answer('Q1','B');const mr=miniReact();
  const {questionContent}=loadSource('client/question-content.tsx',{'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text'}},{'client/ui.tsx':{Button:'Button'}});
  mr.render(questionContent(f.view().questions![0],{body:{},strong:{}} as any,false,()=>{}));
  const buttons=mr.nodes().filter(n=>n.type==='Button');assert.equal(buttons.find(n=>n.props.testID==='question-Q1-B')!.props.kind,'primary');assert.equal(buttons.find(n=>n.props.testID==='question-Q1-A')!.props.kind,'secondary');
  assert.match(buttons.find(n=>n.props.testID==='question-Q1-B')!.props.label,/已选/);
 }finally{f.cleanup();}
});
