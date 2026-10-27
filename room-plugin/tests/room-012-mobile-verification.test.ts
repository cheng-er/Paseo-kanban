import test from 'node:test';import assert from 'node:assert/strict';
import {createVerifiedPoll} from '../shared/core/freshness.ts';
test('T720 failed verification stays read-only and an actual successful roundtrip restores it',async()=>{
 let fail=true,changed=0,now=0;const poll=createVerifiedPoll(()=>fail?Promise.reject(Error('unavailable')):Promise.resolve({roomId:'live'}),()=>now,()=>changed++);
 await poll.refresh();assert.equal(poll.data,null);assert.equal(poll.freshness.get(now).stale,true);assert.equal(poll.error,'unavailable');
 fail=false;now=200;await poll.refresh();assert.deepEqual(poll.data,{roomId:'live'});assert.equal(poll.error,null);assert.equal(poll.freshness.get(now).stale,false);assert.equal(changed,2);
});
