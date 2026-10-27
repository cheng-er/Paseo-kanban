import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {rejectBatch} from '../shared/core/reject-batch.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';

test('T772 two rejection reasons reach the real ledger and notices using each acknowledged seq',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service),ids:string[]=[];
 for(const n of [1,2]){const workdir=path.join(f.home,'reject-'+n);fs.mkdirSync(workdir);ids.push((await f.service.dispatch(room,{title:'reject '+n,tier:'高风险',brief:f.brief,workdir})).pendingId!);}
 let acknowledged:number|null=null;const bases:number[]=[];
 const remaining=await rejectBatch(ids,room.state.lastSeq,async(pendingId,baseSeq)=>{bases.push(baseSeq);const out=await rpc.act({requestId:'reject-'+pendingId,roomId:room.id,action:'reject',baseSeq,payload:{pendingId,reason:'请缩小范围'}});acknowledged=out.seq;return out.ok;},()=>acknowledged);
 assert.deepEqual(remaining,[]);assert.ok(bases[1]>bases[0]);assert.equal(room.events.filter(e=>e.event==='dispatch_decided'&&e.reason==='请缩小范围').length,2);assert.equal(room.state.controller!.notices.filter(n=>n.text.includes('请缩小范围')).length,2);
 const ui=controllerRoomHarness(buildControllerView(room.state,room.events,undefined,f.service.health()));ui.view.pending=[{id:'pending',config:{provider:'claude',name:'task',model:'model'},input:{title:'task',workdir:'copy'}}];ui.render();ui.find('Seg')!.props.onChange('lines');ui.render();ui.find('Button',p=>p.testID==='controller-reject')!.props.onPress();ui.render();assert.ok(ui.find('Sheet',p=>p.testID==='controller-reject-reason'&&p.nativeModal));ui.find('Field',p=>p.testID==='controller-reject-input')!.props.onChangeText('需要先核对');ui.render();await ui.find('Button',p=>p.testID==='controller-reject-submit')!.props.onPress();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.at(-1)!.slice(0,2))),['reject',{pendingId:'pending',reason:'需要先核对'}]);
 }finally{f.cleanup();}
});
test('T772 batch stops on failure or a missing acknowledged seq and leaves only remaining decisions',async()=>{
 let calls=0;assert.deepEqual(await rejectBatch(['one','two','three'],1,async()=>++calls!==2,()=>2),['two','three']);assert.equal(calls,2);
 calls=0;assert.deepEqual(await rejectBatch(['one','two'],1,async()=>{calls++;return true;},()=>null),['two']);assert.equal(calls,1);
});
