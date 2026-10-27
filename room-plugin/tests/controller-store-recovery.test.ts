import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {RoomStore,roomsDir} from '../server/store.ts';

test('general-7/R511: snapshot and markdown rebuild from the durable record directory index', async () => {
  const f=await controllerFixture();
  try {
    const room=await f.service.create(f.spec);
    fs.renameSync(path.join(roomsDir(),room.id+'.json'),path.join(roomsDir(),room.id+'.saved'));
    fs.renameSync(path.join(room.recordDir,'room.md'),path.join(room.recordDir,'room.saved.md'));
    const next=new RoomStore(()=>{});next.loadAll(()=>{});
    assert.equal(next.get(room.id)?.state.lastSeq,room.state.lastSeq);
    assert.ok(fs.existsSync(path.join(roomsDir(),room.id+'.json')));
    assert.ok(fs.existsSync(path.join(room.recordDir,'room.md')));
  } finally {f.cleanup();}
});

test('general-7/R511: a torn final line is reported and ignored; complete sequence gaps are rejected', async () => {
  const f=await controllerFixture();
  try {
    const room=await f.service.create(f.spec);fs.appendFileSync(room.jsonlPath,'{"seq":');
    const next=new RoomStore(()=>{});next.loadAll(()=>{});
    assert.ok(next.get(room.id));assert.match(next.loadErrors.map(e=>e.error).join(),/末行.*残缺/);
    next.get(room.id)!.append({event:'controller_intro_reset',reason:'验证恢复后可继续写记录'});
    const third=new RoomStore(()=>{});third.loadAll(()=>{});assert.ok(third.get(room.id));
    const lines=fs.readFileSync(room.jsonlPath,'utf8').trim().split('\n');const last=JSON.parse(lines.at(-1)!);last.seq+=2;lines[lines.length-1]=JSON.stringify(last);fs.writeFileSync(room.jsonlPath,lines.join('\n')+'\n');
    const broken=new RoomStore(()=>{});broken.loadAll(()=>{});
    assert.equal(broken.get(room.id),null);assert.match(broken.loadErrors.map(e=>e.error).join(),/seq.*不连续/);
  } finally {f.cleanup();}
});
