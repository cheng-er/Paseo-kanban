import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {archiveFile,readArchive,setArchived,archiveError} from '../server/store.ts';

test('archive changes preserve unreadable or invalid indexes and resume after repair',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'room-archive-integrity-')),previous=process.env.PASEO_HOME;
 process.env.PASEO_HOME=home;
 try {
  fs.mkdirSync(path.dirname(archiveFile()),{recursive:true});
  for(const damaged of ['{"prior":"2026-10-01",','null','[]','4','{"prior":42}']){
   fs.writeFileSync(archiveFile(),damaged);
   assert.deepEqual(readArchive(),{});
   assert.ok(archiveError,'invalid indexes must be reported');
   for(const archived of [true,false]){
    assert.throws(()=>setArchived('new-room',archived),/归档.*修复/);
    assert.equal(fs.readFileSync(archiveFile(),'utf8'),damaged,'keep original bytes for recovery');
   }
  }
  fs.writeFileSync(archiveFile(),JSON.stringify({prior:'2026-10-01'}));
  assert.equal(setArchived('new-room',true).prior,'2026-10-01');
  assert.equal(archiveError,null);
  assert.equal(setArchived('new-room',false).prior,'2026-10-01');
  assert.equal(readArchive()['new-room'],undefined);
 } finally {if(previous===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=previous;fs.rmSync(home,{recursive:true,force:true});}
});
