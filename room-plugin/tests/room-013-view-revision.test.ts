import test from 'node:test';import assert from 'node:assert/strict';import {verifiedView,viewRevision} from '../server/view-revision.ts';
test('R605 unchanged covers live state and buckets elapsed time independently of ledger seq',()=>{
 const view={roomId:'r',baseSeq:1,health:{ready:true},controller:{pendingCount:0,status:'idle'},lines:[{elapsedMs:30001}]},rev=viewRevision(view,'w');
 assert.equal(viewRevision({...view,lines:[{elapsedMs:39999}]},'w'),rev);assert.notEqual(viewRevision({...view,lines:[{elapsedMs:60000}]},'w'),rev);
 for(const next of [{...view,health:{ready:false}},{...view,controller:{pendingCount:1,status:'idle'}},{...view,controller:{pendingCount:0,status:'running'}},{...view,baseSeq:2}])assert.notEqual(viewRevision(next,'w'),rev);
 const result={view,error:null,worker:'connected'};
 assert.equal(verifiedView(result,'w',{roomId:'r',knownWorker:'w',knownRevision:rev},123).unchanged,true);
 assert.equal(verifiedView(result,'new',{roomId:'r',knownWorker:'w',knownRevision:rev}).unchanged,false);
 assert.equal(verifiedView({...result,error:'failed'},'w',{roomId:'r',knownWorker:'w',knownRevision:rev}).unchanged,false);
});
