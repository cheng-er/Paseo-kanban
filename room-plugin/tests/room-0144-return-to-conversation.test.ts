import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {openRoomView,observeSurfaceRoom,surfaceOrigin,forgetSurfaceOrigin} from '../client/panel-target.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';

// 0.14.4: a window narrower than the host's 720 px breakpoint has no conversation beside the room, so the
// page it lands on offers「回到对话」back to where the user clicked.
const opener=()=>({openPanel(){},openSurface(){}});
test('R1 the page learns which conversation sent it, even if it mounts afresh after the request',()=>{
 const rooms:string[]=[],stop=observeSurfaceRoom('r144',room=>rooms.push(room));
 openRoomView(opener(),{host:'r144',room:'room-a',agentId:'ctl',workspaceId:'w',compact:true,from:'worker-1'});
 stop();assert.deepEqual(rooms,['room-a']);
 assert.equal(surfaceOrigin('r144','room-a'),'worker-1','read at render time by whichever page instance shows the room');
 assert.equal(surfaceOrigin('r144','room-b'),null,'only for the room it was opened for');
 openRoomView(opener(),{host:'r144',room:'room-b',agentId:'ctl',workspaceId:'w',compact:true});
 assert.equal(surfaceOrigin('r144','room-a'),null);assert.equal(surfaceOrigin('r144','room-b'),null,'no conversation, no 回到对话');
 openRoomView(opener(),{host:'r144',room:'room-a',agentId:'ctl',workspaceId:'w',compact:true,from:'worker-1'});forgetSurfaceOrigin('r144');
 assert.equal(surfaceOrigin('r144','room-a'),null,'opening a room from the list forgets it');
});
test('R2 a wide window still opens the panel; the page is neither switched nor given an origin',()=>{
 const got:string[]=[],stop=observeSurfaceRoom('r144w',room=>got.push(room)),calls:string[]=[];
 openRoomView({openPanel:(id:string)=>calls.push(id),openSurface:(id:string)=>calls.push('surface:'+id)},{host:'r144w',room:'room-a',agentId:'ctl',workspaceId:'w',compact:false,from:'worker-1'});
 assert.deepEqual(calls,['room-agent']);assert.deepEqual(got,[]);assert.equal(surfaceOrigin('r144w','room-a'),null);stop();
});
test('R3 the room page header: 回到对话 when opened from a conversation, the list arrow otherwise',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),view=buildControllerView(room.state,room.events,undefined,f.service.health(room.id));
  let returned=0;
  const fromConversation=controllerRoomHarness(view,{onReturn:()=>returned++}),button=fromConversation.find('Button',p=>p.testID==='controller-return');
  assert.ok(button,'回到对话 is shown');assert.equal(button.props.label,'回到对话');assert.equal(fromConversation.find('Button',p=>p.testID==='controller-back'),undefined);
  button.props.onPress();assert.equal(returned,1);
  const fromList=controllerRoomHarness(view);
  assert.ok(fromList.find('Button',p=>p.testID==='controller-back'));assert.equal(fromList.find('Button',p=>p.testID==='controller-return'),undefined);
 }finally{f.cleanup();}
});
