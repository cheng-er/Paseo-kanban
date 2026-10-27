import fs from 'node:fs';
import path from 'node:path';
import { acquireWriter, ownsWriter } from '../../server/writer-lock.ts';
import { Room, readJsonl } from '../../server/store.ts';

// Lease-race worker for tests/room-0143-r1.test.ts (ported from the review probe). Only its own
// test process and files are involved; the parent choreographs pauses through <role>-<stage>.gate
// files. r3: back to the single `.reclaim` lease — B pauses just before trying to create it, so A
// can hold it while B is refused on the live-holder hint. No daemon or socket.
const [dir, role] = process.argv.slice(2);
const lock = path.join(dir, '.room-writer.lock'), lease = lock + '.reclaim';
const unlink = fs.unlinkSync, open = fs.openSync;
function pause(stage) {
  process.send({ stage, role });
  const gate = path.join(dir, role + '-' + stage + '.gate');
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(gate)) {
    if (Date.now() > deadline) throw Error('test barrier timeout: ' + role + ':' + stage);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
let leasePaused = false, lockPaused = false;
// B pauses just before attempting its own `.reclaim` creation — A gets there first, so B hits
// EEXIST and is refused on the live-holder hint.
fs.openSync = function (p, flags, ...args) {
  if (role === 'B' && String(p) === lease && flags === 'wx' && !leasePaused) { leasePaused = true; pause('stale-checked'); }
  return open.call(this, p, flags, ...args);
};
// Either role pauses after the lock recheck passed, just before deleting the dead lock.
fs.unlinkSync = function (p) {
  if (String(p) === lock && !lockPaused) { lockPaused = true; pause('lock-checked'); }
  return unlink.apply(this, arguments);
};
const result = acquireWriter(dir, 0);
fs.openSync = open; fs.unlinkSync = unlink;
const room = result.writer ? new Room(dir, readJsonl(path.join(dir, 'room.jsonl')).events, () => {}, result) : null;
process.send({ stage: 'acquired', role, pid: process.pid, writer: !!result.writer, reason: result.reason, owns: ownsWriter(result.writer) });
process.on('message', message => {
  if (message === 'inspect') process.send({ stage: 'inspected', role, owns: ownsWriter(result.writer) });
  if (message === 'append') {
    const real = fs.openSync;
    fs.openSync = function (p, flags, ...args) {
      if (role === 'A' && String(p) === path.join(dir, 'room.jsonl') && flags === 'a') pause('append-checked');
      return real.call(this, p, flags, ...args);
    };
    let error = null;
    try { room.append({ event: 'controller_intro_reset', reason: 'writer ' + role }); } catch (e) { error = String(e); }
    finally { fs.openSync = real; }
    process.send({ stage: 'appended', role, error });
  }
  if (message === 'close') { result.close(); process.disconnect(); }
});
