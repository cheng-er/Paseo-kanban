import test from 'node:test';import assert from 'node:assert/strict';import {controllerFixture} from './helpers/controller-fixture.ts';
test('host writes ignore observation-only records after their base, any other record still makes them stale',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;
  let base=room.state.lastSeq;
  room.append({event:'controller_activity_observed',agent_id:id,at:new Date().toISOString()});
  room.append({event:'controller_silence_observed',agent_id:id,since:new Date().toISOString(),turn_id:null,status:'idle'});
  await f.service.setPaused(room,true,base,'pause-after-observations');
  assert.equal(room.state.controller!.paused,true);
  base=room.state.lastSeq;
  room.append({event:'notice_queued',notice_id:'other',message_id:'other-id',line_id:null,round:null,kind:'result',text:'other'});
  room.append({event:'controller_activity_observed',agent_id:id,at:new Date().toISOString()});
  await assert.rejects(f.service.setPaused(room,false,base,'resume-after-notice'),/房间已变化/);
  await assert.rejects(f.service.setPaused(room,false,room.state.lastSeq+1,'resume-from-future'),/房间已变化/);
 }finally{await f.cleanup();}
});
