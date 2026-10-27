import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeDaemon,tempHome} from './helpers/fake.ts';
import {service} from './helpers/task.ts';

test('completed room closes release the shutdown deadline timer',async t=>{
 const env=tempHome(),svc=service(new FakeDaemon()),timers=new Set<ReturnType<typeof setTimeout>>();
 const start=globalThis.setTimeout,clear=globalThis.clearTimeout;
 t.mock.method(globalThis,'setTimeout',(callback:()=>void,ms:number)=>{const timer=start(callback,ms);if(ms===40000)timers.add(timer);return timer;});
 t.mock.method(globalThis,'clearTimeout',(timer:ReturnType<typeof setTimeout>)=>{timers.delete(timer);clear(timer);});
 (svc as any).closing.set('closing-room',{promise:Promise.resolve()});
 try {await svc.stop();assert.equal(timers.size,0,'finished close must not keep the event loop alive');}
 finally {for(const timer of timers)clear(timer);env.cleanup();}
});

test('an unresolved room close retains the bounded shutdown wait',async t=>{
 const env=tempHome(),svc=service(new FakeDaemon());
 t.mock.timers.enable({apis:['setTimeout']});
 (svc as any).closing.set('closing-room',{promise:new Promise<void>(()=>{})});
 try {
  let finished=false;const stopped=svc.stop().then(()=>{finished=true;});
  await Promise.resolve();assert.equal(finished,false);
  t.mock.timers.tick(39999);await Promise.resolve();assert.equal(finished,false);
  t.mock.timers.tick(1);await stopped;assert.equal(finished,true);
 } finally {env.cleanup();}
});
