import test from 'node:test';import assert from 'node:assert/strict';
import {requestPanelLine,observePanelLine,clearPanelLine} from '../client/panel-target.ts';
test('T707 a dismissed participant navigation intent does not reopen details after a theme remount',()=>{
 requestPanelLine('host','room','L2');const seen:(string|null)[]=[];
 const stop=observePanelLine('host','room',line=>seen.push(line));assert.deepEqual(seen,['L2']);
 clearPanelLine('host','room');stop();const next:(string|null)[]=[];
 const stopNext=observePanelLine('host','room',line=>next.push(line));assert.deepEqual(next,[]);
 requestPanelLine('host','room','L3');assert.deepEqual(next,['L3']);clearPanelLine('host','room');stopNext();
});
