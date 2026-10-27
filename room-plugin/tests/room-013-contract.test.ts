import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {URL} from 'node:url';
import {CONTRACT_VERSION,assertContractVersion} from '../shared/version.ts';
import {reduce,type RoomState} from '../shared/core/state.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {roomCards} from '../shared/core/room-cards.ts';
test('T740 contract 12 rejects a 0.12 client and replays the real 0.12 fixture',()=>{
 assert.equal(CONTRACT_VERSION,12);assert.throws(()=>assertContractVersion(10),/契约不兼容/);
 const events=fs.readFileSync(new URL('../verify/0.13/real-012.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(events[0].plugin_version,'0.12.0');assert.equal(events.length,372);
 assert.deepEqual(validateEvents(events),[]);
 let state:RoomState|null=null;for(const event of events)state=reduce(state,event);
 assert.ok(state!.controller!.lines.length>0);assert.ok(roomCards(state!,events).length>0);
});
