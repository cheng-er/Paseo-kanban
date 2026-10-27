import test from 'node:test';import assert from 'node:assert/strict';
import {requestPanelLine,observePanelLine,clearPanelLine} from '../client/panel-target.ts';

test('T733 a pending panel intent is consumed once, including Android route remounts',()=>{
 const seen:(string|null)[]=[],next:(string|null)[]=[];
 requestPanelLine('r2-host-a','room','L4');const stop=observePanelLine('r2-host-a','room',line=>seen.push(line));
 assert.deepEqual(seen,['L4']);stop();const stopNext=observePanelLine('r2-host-a','room',line=>next.push(line));assert.deepEqual(next,[]);
 stopNext();clearPanelLine('r2-host-a','room');
});

test('T733 live delivery leaves no pending replay and clearing resets all mounted copies',()=>{
 const one:(string|null)[]=[],two:(string|null)[]=[],third:(string|null)[]=[];
 const off1=observePanelLine('r2-host-b','room',line=>one.push(line)),off2=observePanelLine('r2-host-b','room',line=>two.push(line));
 requestPanelLine('r2-host-b','room','L4');assert.deepEqual(one,['L4']);assert.deepEqual(two,['L4']);
 clearPanelLine('r2-host-b','room');assert.deepEqual(one,['L4',null]);assert.deepEqual(two,['L4',null]);off1();off2();
 const off3=observePanelLine('r2-host-b','room',line=>third.push(line));assert.deepEqual(third,[]);off3();
});
