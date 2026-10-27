import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {cachePartition} from '../shared/core/client-cache.ts';
import {createReadTracker,lineReadKey,lineReadSeq,markRead} from '../shared/core/read-watermark.ts';
import * as readCore from '../shared/core/read-watermark.ts';
import {hookRuntime,clientModule} from './helpers/hook-runtime.ts';

test('T775 background native scroll and a hidden browser cannot mark read even if AppState reports active',()=>{
 assert.equal(readCore.readForeground('active','hidden'),false);assert.equal(readCore.readForeground('background','visible'),true);
 const runtime=hookRuntime(),partition=cachePartition({partitions:{}},'host','0.13.0'),appState={currentState:'background'},module=clientModule('client/read-watermark.ts',{react:runtime.react,'react-native':{AppState:appState},'./cache-scope.tsx':{useCachePartition:()=>partition},'../shared/core/read-watermark.ts':readCore});
 try{const read=runtime.render(()=>module.useReadSeq('room',()=>{}));read.group('group',0);read.row('L1','group',0,40,11);read.onLayout({nativeEvent:{layout:{width:320,height:100}}});const scroll={nativeEvent:{contentOffset:{y:0},layoutMeasurement:{height:100}}};read.onScroll(scroll);assert.equal(lineReadSeq(partition,'room','L1'),0);appState.currentState='active';read.onScroll(scroll);assert.equal(lineReadSeq(partition,'room','L1'),11);}finally{runtime.dispose();}
});

test('T775 line changes follow related ledger seq; drawing time and unrelated room changes do not create unread',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),config=room.state.controller!.rules.tiers[2];
  for(const n of [1,2]){room.append({event:'line_created',line_id:'L'+n,n,title:'line '+n,workdir:f.copy+'/'+n,tier:'复杂'});room.append({event:'round_planned',line_id:'L'+n,round:1,role:'implementation',config,brief:f.brief,text:'test',create_key:'read-'+n,message_id:'read-message-'+n,main_digest:null,new_session:true});}
  const first=buildControllerView(room.state,room.events,undefined,f.service.health(),1000);
  room.append({event:'round_progress',line_id:'L1',round:1,phase:'running',action:'new action'});
  const change=room.state.lastSeq;
  room.append({event:'room_pause_changed',paused:true,actor:'host'});
  const second=buildControllerView(room.state,room.events,undefined,f.service.health(),99999999);
  assert.equal(second.lines[0].lastChangedSeq,change);assert.equal(second.lines[1].lastChangedSeq,first.lines[1].lastChangedSeq);
  room.append({event:'notice_queued',notice_id:'read-result',message_id:'read-result-msg',line_id:'L2',round:1,kind:'result',text:'test result'});
  room.append({event:'notice_delivered',notice_id:'read-result',agent_id:room.state.controller!.agentId!,member_ids:['read-result']});
  const last=buildControllerView(room.state,room.events,undefined,f.service.health());assert.equal(last.lines[1].lastChangedSeq,room.state.lastSeq);assert.equal(last.lines[0].lastChangedSeq,change);
 }finally{f.cleanup();}
});

test('T775 only visible rows on a valid scroll advance a device room watermark; zero layout and hidden groups stay unread',()=>{
 const device=cachePartition({partitions:{}},'host','0.13.0'),other=cachePartition({partitions:{}},'host','0.13.0'),anchors:any[]=[],tracker=createReadTracker((line,seq)=>markRead(device,'room',line,seq),(id,y)=>anchors.push({id,y}));
 tracker.group('g1',50);tracker.row('L1','g1',10,30,7);tracker.row('L2','g1',200,30,12);
 tracker.layout(320,0);tracker.scroll(0,100);assert.equal(lineReadSeq(device,'room','L1'),0);
 tracker.layout(320,100);tracker.scroll(0,100);assert.equal(lineReadSeq(device,'room','L1'),7);assert.equal(lineReadSeq(device,'room','L2'),0);assert.equal(lineReadSeq(other,'room','L1'),0);assert.deepEqual(anchors.find(row=>row.id==='L1'),{id:'L1',y:60});
 tracker.retain([{id:'L1',seq:9}]);tracker.scroll(240,100);assert.equal(lineReadSeq(device,'room','L1'),7);tracker.scroll(0,100);assert.equal(lineReadSeq(device,'room','L1'),9);
 assert.equal(markRead(device,'room','L1',4),false);assert.equal(lineReadSeq(device,'room','L1'),9);assert.deepEqual(Object.keys(device.readSeq),[lineReadKey('room','L1')]);assert.doesNotThrow(()=>JSON.stringify(device));
});

test('T775 actual panel dot clears on opening and visible scroll; another device has its own seq',()=>{
 const first=panelHarness(),second=panelHarness();try{
  second.view.roomId=first.view.roomId;first.view.lines[0].lastChangedSeq=7;second.view.lines[0].lastChangedSeq=7;first.render();second.render();
  assert.ok(first.find('View',props=>props.testID==='unread-L1'));assert.ok(second.find('View',props=>props.testID==='unread-L1'));
  first.find('Pressable',props=>props.accessibilityLabel?.startsWith('L1 task'))!.props.onPress();first.render();assert.equal(first.find('View',props=>props.testID==='unread-L1'),undefined);assert.ok(second.find('View',props=>props.testID==='unread-L1'));
  first.view.lines[0].lastChangedSeq=10;first.render();assert.ok(first.find('View',props=>props.testID==='unread-L1'));
  const group=first.find('View',props=>props.onLayout&&props.children?.[0]?.props?.testID==='stage-phase-1')??first.nodes().find(node=>node.type==='View'&&node.props.onLayout&&!node.props.testID);
  assert.ok(group);group.props.onLayout({nativeEvent:{layout:{y:0}}});
  first.find('View',props=>props.testID==='panel-line-L1')!.props.onLayout({nativeEvent:{layout:{y:20,height:40}}});
  const scroll=first.find('ScrollView')!;scroll.props.onLayout({nativeEvent:{layout:{width:320,height:100}}});scroll.props.onScroll({nativeEvent:{contentOffset:{y:0},layoutMeasurement:{height:100},contentSize:{height:300}}});first.render();assert.equal(first.find('View',props=>props.testID==='unread-L1'),undefined);
 }finally{first.dispose();second.dispose();}
});
