import test from 'node:test';
import assert from 'node:assert/strict';
import {createVerifiedPoll} from '../shared/core/freshness.ts';
import {requestFingerprint} from '../shared/core/client-cache.ts';

test('R604 a reply started before suspension cannot unlock writes; background reads stay unverified',async()=>{
 let release!:(value:string)=>void,active=true,time=0;
 const poll=createVerifiedPoll(()=>new Promise<string>(resolve=>{release=resolve;}),()=>time,()=>{},3000,()=>active);
 const first=poll.refresh();await Promise.resolve();poll.suspend();release('old');await first;
 assert.equal(poll.data,null);assert.equal(poll.freshness.get(time).stale,true);
 active=false;const background=poll.refresh();await Promise.resolve();release('background');await background;
 assert.equal(poll.data,'background');assert.equal(poll.freshness.get(time).stale,true);
 active=true;poll.suspend();const fresh=poll.refresh();await Promise.resolve();time=10;release('fresh');await fresh;
 assert.equal(poll.data,'fresh');assert.equal(poll.freshness.get(time).stale,false);
});
test('R604 fingerprints distinguish absent base from zero and retain draft version',()=>{
 assert.notEqual(requestFingerprint('say',{},null),requestFingerprint('say',{},0));
 assert.equal(requestFingerprint('say',{},null,{draftVersion:undefined}),requestFingerprint('say',{},null));
 assert.notEqual(requestFingerprint('say',{},null,{draftVersion:2}),requestFingerprint('say',{},null,{draftVersion:3}));
});
