// WP4a: only the ledger itself may make a room read-only. Snapshot / room.md failures stay warnings
// and are retried by the next derived write, so an fsync-ed fact never costs the room its writability.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { roomsDir, type Room } from '../server/store.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';

function activity(room: Room) {
  return { event: 'controller_activity_observed' as const, agent_id: room.state.controller!.agentId!, at: new Date().toISOString() };
}

test('WP4a room.md write failure keeps the room writable, warns once, and recovers on the next append', async () => {
  const warnings: string[] = [];
  const f = await controllerFixture({ hooks: { warn: line => warnings.push(line) } });
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    fs.rmSync(md, { recursive: true, force: true });
    fs.mkdirSync(md);
    assert.doesNotThrow(() => { room.append(activity(room)); room.flushDerived(); });
    assert.equal(room.readOnlyReason, null);
    assert.doesNotThrow(() => { room.append(activity(room)); room.flushDerived(); });
    assert.equal(room.readOnlyReason, null);
    assert.equal(warnings.filter(line => line.includes('room.md')).length, 1, 'same room and reason warn once');
    assert.match(warnings[0], new RegExp(`room ${room.id}`));
    assert.match(warnings[0], /房间照常可写/);
    assert.equal(fs.readFileSync(room.jsonlPath, 'utf8').trim().split('\n').length, room.events.length, 'the ledger keeps every fact');
    // Repairing the path lets the next flush render again; a later failure is a new warning.
    fs.rmSync(md, { recursive: true, force: true });
    room.append(activity(room));
    room.flushDerived();
    assert.equal(room.readOnlyReason, null);
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
    fs.rmSync(md, { recursive: true, force: true });
    fs.mkdirSync(md);
    room.append(activity(room));
    room.flushDerived();
    assert.equal(room.readOnlyReason, null);
    assert.equal(warnings.filter(line => line.includes('room.md')).length, 2, 'a failure after recovery warns again');
  } finally { f.cleanup(); }
});

test('WP4a snapshot write failure keeps the room writable, warns once, and is retried on the next append', async () => {
  const warnings: string[] = [];
  const f = await controllerFixture({ hooks: { warn: line => warnings.push(line) } });
  try {
    const room = await f.service.create(f.spec), file = path.join(roomsDir(), `${room.id}.json`);
    fs.rmSync(file, { recursive: true, force: true });
    fs.mkdirSync(file);
    assert.doesNotThrow(() => room.append(activity(room)));
    assert.equal(room.readOnlyReason, null);
    assert.doesNotThrow(() => room.append(activity(room)));
    assert.equal(room.readOnlyReason, null);
    assert.equal(warnings.filter(line => line.includes('快照')).length, 1, 'same room and reason warn once');
    assert.match(warnings[0], /快照/);
    assert.equal(fs.readFileSync(room.jsonlPath, 'utf8').trim().split('\n').length, room.events.length);
    fs.rmSync(file, { recursive: true, force: true });
    room.append(activity(room));
    assert.equal(room.readOnlyReason, null);
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8')) as { last_seq: number };
    assert.equal(snapshot.last_seq, room.state.lastSeq);
  } finally { f.cleanup(); }
});

test('WP4a a ledger write failure still makes the room read-only', async () => {
  const f = await controllerFixture();
  const original = fs.fsyncSync;
  try {
    const room = await f.service.create(f.spec);
    fs.fsyncSync = () => { throw Error('injected ledger failure'); };
    assert.throws(() => room.append(activity(room)), /房间只读/);
    fs.fsyncSync = original;
    assert.match(room.readOnlyReason!, /账本或派生文件写失败（injected ledger failure）/);
    assert.match(room.readOnlyReason!, /paseo plugin reload discussion-room/);
  } finally { fs.fsyncSync = original; f.cleanup(); }
});
