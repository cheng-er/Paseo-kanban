// WP4a: room.md is a merged write — appends only mark it dirty, the last change writes it about five
// seconds later (at most thirty seconds after the first dirty mark), and close / room_closed force it.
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

/** A deterministic scheduler: no sleeping, and the test can look at exactly when the write is due. */
class FakeTimers {
  clock = 1_000_000;
  fired = 0;
  unrefCalls = 0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; run: () => void }>();
  readonly now = (): number => this.clock;
  readonly setTimeout = (run: () => void, delayMs: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++, handle = { id, unref: () => { this.unrefCalls++; } };
    this.pending.set(id, { at: this.clock + delayMs, run });
    return handle as unknown as ReturnType<typeof setTimeout>;
  };
  readonly clearTimeout = (handle: ReturnType<typeof setTimeout>): void => {
    this.pending.delete((handle as unknown as { id: number }).id);
  };
  get pendingCount(): number { return this.pending.size; }
  dueAt(): number | null { return this.pending.size ? Math.min(...[...this.pending.values()].map(t => t.at)) : null; }
  advance(ms: number): void {
    const target = this.clock + ms;
    for (;;) {
      const due = [...this.pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.clock = due[1].at;
      this.fired++;
      due[1].run();
    }
    this.clock = target;
  }
}

async function fixture() {
  const timers = new FakeTimers(), warnings: string[] = [];
  const f = await controllerFixture({ hooks: { warn: line => warnings.push(line), timing: timers } });
  return { f, timers, warnings };
}
const tmpCount = (dir: string, prefix: string) => fs.readdirSync(dir).filter(n => n.startsWith(prefix) && n.endsWith('.tmp')).length;

test('WP4a a burst of appends writes room.md once, about five seconds after the last change', async () => {
  const { f, timers } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    const before = fs.readFileSync(md, 'utf8');
    room.append(activity(room)); room.append(activity(room)); room.append(activity(room));
    assert.equal(fs.readFileSync(md, 'utf8'), before, 'no rewrite on every append');
    assert.equal(timers.pendingCount, 1, 'the burst keeps one timer');
    assert.ok(timers.unrefCalls >= 1, 'the timer is unref-ed and cannot hold the process');
    assert.equal(JSON.parse(fs.readFileSync(path.join(roomsDir(), `${room.id}.json`), 'utf8')).last_seq, room.state.lastSeq, 'the snapshot still follows every append');
    timers.advance(4_999);
    assert.equal(fs.readFileSync(md, 'utf8'), before, 'still waiting before five seconds');
    assert.equal(timers.fired, 0);
    timers.advance(1);
    assert.equal(timers.fired, 1, 'exactly one merged write');
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
    assert.equal(timers.pendingCount, 0);
  } finally { f.cleanup(); }
});

test('WP4a flushDerived writes a dirty room.md immediately', async () => {
  const { f, timers } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    room.append(activity(room));
    assert.notEqual(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
    room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
    assert.equal(timers.pendingCount, 0, 'flush cancels the pending timer');
  } finally { f.cleanup(); }
});

test('WP4a room_closed and close() write the latest room.md at once', async () => {
  const first = await fixture();
  try {
    const room = await first.f.service.create(first.f.spec), md = path.join(room.recordDir, 'room.md');
    room.append(activity(room));
    room.append({ event: 'room_closed', outcome: 'abandoned' });
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events), 'room_closed flushes');
    assert.equal(first.timers.pendingCount, 0);
  } finally { first.f.cleanup(); }
  const second = await fixture();
  try {
    const room = await second.f.service.create(second.f.spec), md = path.join(room.recordDir, 'room.md');
    room.append(activity(room));
    room.close();
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events), 'close() flushes');
    assert.equal(second.timers.pendingCount, 0);
  } finally { second.f.cleanup(); }
});

test('WP4a continuous changes still write by thirty seconds after the first dirty mark', async () => {
  const { f, timers } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md'), start = timers.clock;
    for (let i = 0; i < 7; i++) {
      room.append(activity(room));
      assert.equal(timers.pendingCount, 1);
      timers.advance(4_000);
    }
    assert.equal(timers.clock, start + 28_000);
    assert.equal(timers.fired, 0, 'no write while every change postpones it');
    assert.equal(timers.dueAt(), start + 29_000);
    room.append(activity(room));
    assert.equal(timers.dueAt(), start + 30_000, 'the cap wins over the last change plus five seconds');
    timers.advance(2_000);
    assert.equal(timers.fired, 1);
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
  } finally { f.cleanup(); }
});

test('R02 persistent derived failures leave no temp files and recover to the latest content', async () => {
  const { f, warnings } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    fs.rmSync(md, { recursive: true, force: true }); fs.mkdirSync(md);
    for (let i = 0; i < 20; i++) { room.append(activity(room)); room.flushDerived(); }
    assert.equal(tmpCount(room.recordDir, 'room.md.'), 0, 'room.md failures clean their own tmp');
    assert.equal(room.readOnlyReason, null);
    assert.ok(warnings.length >= 1);
    fs.rmSync(md, { recursive: true, force: true });
    room.append(activity(room)); room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
    const snapshot = path.join(roomsDir(), `${room.id}.json`);
    fs.rmSync(snapshot, { recursive: true, force: true }); fs.mkdirSync(snapshot);
    for (let i = 0; i < 20; i++) room.append(activity(room));
    assert.equal(tmpCount(roomsDir(), `${room.id}.json.`), 0, 'snapshot failures clean their own tmp');
    assert.equal(room.readOnlyReason, null);
    fs.rmSync(snapshot, { recursive: true, force: true });
    room.append(activity(room));
    assert.equal(JSON.parse(fs.readFileSync(snapshot, 'utf8')).last_seq, room.state.lastSeq);
    assert.equal(tmpCount(roomsDir(), `${room.id}.json.`), 0);
  } finally { f.cleanup(); }
});

test('R02 a failed timed flush keeps a fresh five-second merge window instead of collapsing to zero', async () => {
  const { f, timers } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    fs.rmSync(md, { recursive: true, force: true }); fs.mkdirSync(md);
    room.append(activity(room));
    timers.advance(5_000); // the timed write fails and leaves room.md dirty
    timers.advance(40_000);
    const before = timers.fired, delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      room.append(activity(room));
      delays.push(timers.dueAt()! - timers.clock);
      timers.advance(0);
    }
    assert.deepEqual(delays, [5_000, 5_000, 5_000, 5_000, 5_000]);
    assert.equal(timers.fired, before, 'no immediate full re-render while merging');
    assert.equal(tmpCount(room.recordDir, 'room.md.'), 0);
    timers.advance(5_000);
    assert.equal(timers.fired, before + 1);
    fs.rmSync(md, { recursive: true, force: true });
    room.append(activity(room)); room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
  } finally { f.cleanup(); }
});

test('R10 flushDerived skips a room whose writer is gone or stale', async () => {
  const { f, warnings } = await fixture();
  try {
    const room = await f.service.create(f.spec), md = path.join(room.recordDir, 'room.md');
    room.append(activity(room));
    const before = fs.readFileSync(md, 'utf8'), writer = (room as any).writer.writer;
    (room as any).writer.writer = null;
    room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), before, 'no write without the lock');
    (room as any).writer.writer = writer;
    writer.seq = room.state.lastSeq - 1;
    room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), before, 'no write from a stale seq');
    assert.equal(warnings.length, 0, 'skipping is silent');
    writer.seq = room.state.lastSeq;
    room.flushDerived();
    assert.equal(fs.readFileSync(md, 'utf8'), renderRoomMarkdown(room.events));
  } finally { f.cleanup(); }
});
