import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import type {WorkerConnection} from '../server/adapter/connection.ts';
import {tempHome} from './helpers/fake.ts';

test('R507/G16: JSON daemon heartbeat preserves observation; actual startup change revokes it',()=>{
  const f=tempHome();
  try {
    const file=path.join(f.home,'paseo.pid');
    const identity={pid:123,startedAt:'2026-10-03T00:00:00Z',serverId:'server-one',heartbeat:true};
    fs.writeFileSync(file,JSON.stringify(identity));
    const a=new PaseoAdapter({status:'connected'} as WorkerConnection);
    const epoch=a.daemonEpoch();a.observeTurn('agent');
    fs.writeFileSync(file,JSON.stringify({...identity,heartbeat:false,extra:'heartbeat changed'}));
    assert.equal(a.daemonEpoch(),epoch);assert.equal(a.isLive('agent'),true);
    fs.writeFileSync(file,JSON.stringify({...identity,startedAt:'2026-10-03T01:00:00Z'}));
    assert.notEqual(a.daemonEpoch(),epoch);assert.equal(a.isLive('agent'),false);
    fs.writeFileSync(file,'invalid');assert.equal(a.daemonEpoch(),null);
  } finally {f.cleanup();}
});
