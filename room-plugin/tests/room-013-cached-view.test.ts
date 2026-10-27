import test from 'node:test';import assert from 'node:assert/strict';import {acceptRoomReply} from '../shared/core/cached-view.ts';
test('R604/R605 unchanged verifies only the captured matching resource, worker and snapshot',()=>{
 const snapshot={data:{view:{roomId:'r',health:{ready:false}},error:null,worker:'old'},worker:'w',revision:'v',updatedAt:1},wire={view:null,error:null,worker:'connected',workerInstance:'w',viewRevision:'v',resource:'r',verifiedAt:123,unchanged:true};
 assert.equal(acceptRoomReply('r',wire,snapshot).view?.health,snapshot.data.view.health);
 assert.throws(()=>acceptRoomReply('other',wire,snapshot),/身份/);assert.throws(()=>acceptRoomReply('r',{...wire,workerInstance:'new'},snapshot),/快照/);assert.throws(()=>acceptRoomReply('r',{...wire,viewRevision:'different'},snapshot),/快照/);assert.throws(()=>acceptRoomReply('r',wire,null),/快照/);assert.throws(()=>acceptRoomReply('r',{view:{roomId:'r'},error:null,worker:'connected'},null),/不完整/);
 const full=acceptRoomReply('r',{...wire,unchanged:false,view:{roomId:'r'}},null);assert.equal(full.view?.roomId,'r');assert.throws(()=>acceptRoomReply('r',{...wire,unchanged:false,view:{roomId:'other'}},null),/身份/);
});
