import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeDaemon,tempHome} from './helpers/fake.ts';
import {act,drive,events,idle,open,service,spec,sleep} from './helpers/task.ts';

test('R511/r2: an unobserved fresh session sends once without poisoning later incremental sends',async()=>{
 const env=tempHome(),daemon=new FakeDaemon();
 const list=daemon.listAgents.bind(daemon),send=daemon.send.bind(daemon),read=daemon.readReply.bind(daemon);
 daemon.listAgents=async()=>{const page=await list();for(const [id,a]of page)if(!daemon.agents.get(id)!.sends.length)page.set(id,{...a,status:'closed',live:false});return page;};
 daemon.send=async(...args)=>{await sleep(100);return send(...args);};
 daemon.readReply=async(...args)=>{assert.ok(daemon.agents.get(args[0])!.sends.length,'Never read a fresh unobserved timeline');return read(...args);};
 const svc=service(daemon);
 try {
  const room=svc.createRoom(spec(env.project));
  await open(svc,room);
  assert.equal(events(room).filter(e=>e.event==='participant_closed').length,0,'Guarded status before first send is not an actual close');
  const ids=room.state.participants.map(p=>p.agentId);
  act(svc,room,'say',{to:['p1'],text:'second exact message'});
  await drive(svc,room,()=>idle(room));
  assert.deepEqual(room.state.participants.map(p=>p.agentId),ids);
  assert.equal(daemon.agents.size,2);
  assert.equal([...daemon.agents.values()].find(a=>a.provider==='claude')!.sends.length,2);
  assert.equal(events(room).filter(e=>e.event==='participant_rebuilt').length,0);
 }finally{await svc.stop();env.cleanup();}
});
