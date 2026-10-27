import test from 'node:test';import assert from 'node:assert/strict';import {ControllerRpc} from '../server/controller-rpc.ts';import {controllerFixture} from './helpers/controller-fixture.ts';import {requestFingerprint} from '../shared/core/client-cache.ts';
import {RoomRpc} from '../server/rpc.ts';
import {RoomService} from '../server/engine.ts';
import {loadCatalog} from '../server/config.ts';
import {FakeDaemon,tempHome} from './helpers/fake.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {fileURLToPath,URL} from 'node:url';
test('R604 query persisted request result after reload and reject different parameters for same ID',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service),input={requestId:'query-one',roomId:room.id,action:'say',payload:{text:'test'},baseSeq:room.state.lastSeq},finger=requestFingerprint(input.action,input.payload,input.baseSeq);
 assert.equal(rpc.requestResult(room.id,input.requestId,finger).status,'missing');const reply=await rpc.act(input);assert.equal(reply.ok,true);
 const reloaded=new ControllerRpc(f.service),found=reloaded.requestResult(room.id,input.requestId,finger);assert.equal(found.status,'completed');assert.equal(found.reply?.seq,reply.seq);
 const count=room.events.length;assert.equal((await reloaded.act(input)).duplicate,true);assert.equal(room.events.length,count);assert.throws(()=>reloaded.requestResult(room.id,input.requestId,requestFingerprint('say',{text:'different'},input.baseSeq)),/参数不一致/);
 assert.equal((await reloaded.act({...input,payload:{text:'different'}})).ok,false);
 }finally{f.cleanup();}
});
test('R604 partial intent stays distinguishable from a definitive result',async()=>{const f=await controllerFixture();try{const room=await f.service.create(f.spec);f.service.queueHost(room,'partial','partial-id');const rpc=new ControllerRpc(f.service);assert.equal(rpc.requestResult(room.id,'partial-id',requestFingerprint('say',{text:'partial'},1)).status,'partial');assert.equal(room.events.filter(e=>e.event==='controller_rpc_completed').length,0);}finally{f.cleanup();}});

test('R604 concurrent creation does not clear the original in-progress owner; receipt survives reload',async()=>{
 const f=await controllerFixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;}),original=f.service.create.bind(f.service);let creates=0;
 f.service.create=async spec=>{creates++;await gate;return original(spec);};
 try{const rpc=new ControllerRpc(f.service),input={requestId:'concurrent-create',spec:f.spec},finger=requestFingerprint('create',f.spec,0),first=rpc.create(input);
 assert.equal(rpc.createResult(input.requestId,finger).status,'in-progress');
 assert.equal((await rpc.create(input)).code,'unconfirmed');
 assert.equal((await rpc.create({...input,spec:{...f.spec,shortName:'different'}})).code,'rejected');
 assert.equal(rpc.createResult(input.requestId,finger).status,'in-progress');assert.equal(creates,1);release();const result=await first;assert.equal(result.ok,true,result.error??'');
 const reloaded=new ControllerRpc(f.service);assert.equal(reloaded.createResult(input.requestId,finger).reply?.roomId,result.roomId);assert.equal((await reloaded.create(input)).duplicate,true);assert.equal(creates,1);
 }finally{release();f.cleanup();}
});

test('R604 finish receipt is valid after close and repeated finish does not change business state',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service),input={requestId:'finish-result',roomId:room.id,action:'finish',payload:{archive:false},baseSeq:room.state.lastSeq};
 const reply=await rpc.act(input);assert.equal(reply.ok,true,reply.error??'');assert.ok(room.state.closed);assert.deepEqual(validateEvents(room.events),[]);
 const reloaded=new ControllerRpc(f.service),count=room.events.length;assert.equal(reloaded.requestResult(room.id,input.requestId,requestFingerprint(input.action,input.payload,input.baseSeq)).reply?.seq,reply.seq);assert.equal((await reloaded.act(input)).duplicate,true);assert.equal(room.events.length,count);
 assert.equal((await reloaded.act({...input,requestId:'already-finished'})).ok,true);assert.deepEqual(validateEvents(room.events),[]);assert.equal(room.events.filter(e=>e.event==='room_closed').length,1);
 }finally{f.cleanup();}
});

test('R604 legacy creation, act and reopen results retain exact parameters after reload',async()=>{
 const f=tempHome(),svc=new RoomService({adapter:new FakeDaemon(),log:()=>{},catalog:loadCatalog(fileURLToPath(new URL('../',import.meta.url)))});
 try{const rpc=new RoomRpc(svc,()=> 'connected'),spec={template:'room' as const,shortName:'legacy-result',projectDir:f.project,participants:[{provider:'claude',model:null,mode:'plan'},{provider:'codex',model:null,mode:'auto'}]},create={requestId:'legacy-create',spec},created=await rpc.create(create);assert.equal(created.ok,true,created.error??'');const room=svc.store.get(created.roomId!)!;
 const closed=await rpc.act({requestId:'legacy-close',roomId:room.id,action:'abandon',payload:{},baseSeq:null,draftVersion:2});assert.equal(closed.ok,true,closed.error??'');
 const next=new RoomRpc(svc,()=> 'connected'),finger=requestFingerprint('abandon',{},null,{draftVersion:2});assert.equal(next.requestResult(room.id,'legacy-close',finger).status,'completed');assert.throws(()=>next.requestResult(room.id,'legacy-close',requestFingerprint('abandon',{},0,{draftVersion:2})),/参数不一致/);assert.throws(()=>next.requestResult(room.id,'legacy-close',requestFingerprint('abandon',{},null,{draftVersion:3})),/参数不一致/);
 const input={requestId:'legacy-reopen',roomId:room.id,note:'continue'},reopened=await next.reopen(input);assert.equal(reopened.ok,true,reopened.error??'');const count=room.events.length,again=new RoomRpc(svc,()=> 'connected');assert.equal(again.requestResult(room.id,input.requestId,requestFingerprint('reopen',{note:input.note},null)).reply?.seq,reopened.seq);assert.equal((await again.reopen(input)).duplicate,true);assert.equal(room.events.length,count);assert.deepEqual(validateEvents(room.events),[]);
 }finally{f.cleanup();}
});
