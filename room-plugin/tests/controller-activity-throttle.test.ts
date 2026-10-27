import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
test('general-8/R507: burst activity is merged for ten seconds without regenerating derived files per event',async()=>{
 const f=await controllerFixture();
 try {
  f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec), out=await f.service.dispatch(room,{title:'活动',tier:'标准',workdir:f.copy,brief:f.brief});
  const impl=await f.sent(room);await until(()=>impl.round.sent);
  const file=room.recordDir+'/room.md',before=fs.readFileSync(file,'utf8'),now=Date.now();
  for(let i=0;i<100;i++)await f.service.activity(impl.agentId,'动作'+i,new Date(now+i*10).toISOString());
  assert.equal(room.events.filter(e=>e.event==='round_activity').length,1);assert.equal(fs.readFileSync(file,'utf8'),before);
  f.service.flushActivity(now+10000);assert.equal(room.events.filter(e=>e.event==='round_activity').length,2);
  assert.equal(room.state.controller!.lines[0].rounds[0].action,'动作99');
 }finally{f.cleanup();}
});
