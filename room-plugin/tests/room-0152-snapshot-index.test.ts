import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {RoomStore,roomsDir} from '../server/store.ts';

// O01: the snapshot is an index only (last_seq, room_id, record_dir, short_name, template, updated_at).
// It used to carry a full RoomState, so every ledger append rewrote the whole room as JSON.
test('O01 the snapshot holds index fields only and does not grow with the ledger',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec),file=path.join(roomsDir(),`${room.id}.json`);
  const snapshot=()=>JSON.parse(fs.readFileSync(file,'utf8')) as Record<string,unknown>;
  assert.deepEqual(Object.keys(snapshot()).sort(),['last_seq','record_dir','room_id','short_name','template','updated_at']);
  const size=fs.statSync(file).size;
  room.append({event:'notice_queued',notice_id:'big',message_id:'big',line_id:null,round:null,kind:'host',text:'x'.repeat(200_000)});
  assert.equal('state' in snapshot(),false);
  assert.ok(fs.statSync(file).size-size<=8,`snapshot grew from ${size} to ${fs.statSync(file).size}`);
  assert.equal(fs.readFileSync(file,'utf8').includes('x'.repeat(1000)),false);
 }finally{f.cleanup();}
});

test('O01 an old snapshot carrying a full state still loads',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec),file=path.join(roomsDir(),`${room.id}.json`);
  fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),state:room.state}));
  const next=new RoomStore(()=>{});next.loadAll(()=>{});
  const loaded=next.get(room.id);
  assert.ok(loaded);assert.equal(loaded!.state.lastSeq,room.state.lastSeq);
 }finally{f.cleanup();}
});
