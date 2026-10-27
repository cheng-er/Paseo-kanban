import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {roomsDir} from '../server/store.ts';
import {renderRoomMarkdown} from '../shared/core/render.ts';
import {miniReact,loadSource} from './helpers/mini-react.ts';

test('0.15.6 derived failures reach room view and health, retry fails then clears without ledger writes',async()=>{
  const f=await controllerFixture({tasks:true});try{
    const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service),md=path.join(room.recordDir,'room.md'),snapshot=path.join(roomsDir(),room.id+'.json');
    for(const file of [md,snapshot]){fs.unlinkSync(file);fs.mkdirSync(file);}
    room.persistDerived();
    const warnings=(await rpc.get(room.id)).view!.health.derived!;
    assert.deepEqual(warnings.map(w=>w.part),['快照','room.md']);
    for(const warning of warnings){assert.match(warning.reason,/EPERM|EISDIR|EACCES/);assert.ok(Number.isFinite(Date.parse(warning.at)));}
    assert.deepEqual(f.store.derivedWarnings(),warnings.map(w=>({roomId:room.id,...w})));
    const seq=room.state.lastSeq,ledger=fs.readFileSync(room.jsonlPath,'utf8');
    const failed=rpc.retryDerived(room.id);assert.equal(failed.ok,false);assert.match(failed.error!,/快照.*room.md/s);
    for(const file of [md,snapshot])fs.rmdirSync(file);
    room.readOnlyReason='test readonly';
    assert.equal(rpc.retryDerived(room.id).ok,true,'read-only rooms may retry derived writes');
    assert.deepEqual((await rpc.get(room.id)).view!.health.derived,[]);
    assert.deepEqual(f.store.derivedWarnings(),[]);
    assert.equal(fs.readFileSync(md,'utf8'),renderRoomMarkdown(room.events));
    assert.equal(JSON.parse(fs.readFileSync(snapshot,'utf8')).last_seq,seq);
    room.state.closed={outcome:'test'} as any;assert.equal(rpc.retryDerived(room.id).ok,true);
    assert.equal(room.state.lastSeq,seq);assert.equal(fs.readFileSync(room.jsonlPath,'utf8'),ledger);
    fs.appendFileSync(room.jsonlPath,'broken\n');
    assert.equal(rpc.retryDerived(room.id).ok,false,'an inconsistent ledger cannot be overwritten by a read-only room');
    fs.writeFileSync(room.jsonlPath,ledger);
    room.close();assert.equal(rpc.retryDerived(room.id).ok,false,'a stale writer cannot rewrite derived files');
    assert.equal(rpc.retryDerived('missing').ok,false);
  }finally{f.cleanup();}
});

test('0.15.6 derived warning row is conditional, exact, retryable while closed/read-only, and shows retry errors',async()=>{
  const r=miniReact(),calls:any[]=[];let settle!:(v:any)=>void;
  const ui={Button:'Button',Sheet:'Sheet',usePalette:()=>({t:{faint:'gray'},small:{},body:{}})};
  const mod=loadSource('client/controller-banner.tsx',{react:r.react,'react/jsx-runtime':r.jsxRuntime,'react-native':{Text:'Text',View:'View'}},{'client/ui.tsx':ui,'client/rpc.ts':{useRpc:()=>async(input:any)=>{calls.push(input);return new Promise(resolve=>{settle=resolve;});}},'shared/contracts.ts':{retryDerivedRpc:{}}});
  const view:any={roomId:'room',closed:true,health:{ready:false,derived:[]},controller:{pendingCount:0},controllerBanner:null};
  const render=()=>r.render(r.jsxRuntime.jsx(mod.ControllerBanner,{view,disabled:true,onBind(){},onRestart:async()=>true}));
  render();assert.doesNotMatch(r.text(),/没写成/);
  view.health.derived=[{part:'room.md',reason:'disk full',at:'now'}];render();
  assert.match(r.text(),/room.md 没写成：disk full。账本不受影响，下次写入时会自动重试。/);
  const button=()=>r.nodes().find(n=>n.type==='Button'&&n.props.label==='现在重试')!;
  assert.equal(button().props.business,false);assert.equal(button().props.disabled,false);
  const pending=button().props.onPress();render();assert.equal(button().props.disabled,true);assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{roomId:'room'}]);
  settle({ok:false,error:'still full'});await pending;render();assert.match(r.text(),/still full/);assert.equal(button().props.disabled,false);
  const retry=button().props.onPress();settle({ok:true,error:null});await retry;view.health.derived=[];render();assert.doesNotMatch(r.text(),/没写成|still full/);
});
