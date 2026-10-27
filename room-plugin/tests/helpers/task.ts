// Shared scaffolding for the 0.7 派活 tests (T126–T145): a RoomService on FakeDaemon whose kick
// is stubbed, so nothing is sent unless tick() is driven by hand. A room spec is two participants
// (Claude Plan + Codex Default); the responder plays the writer, the executor and the verifier by
// the package header 「派活 N · 写任务说明/执行/验收】.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, type Responder } from './fake.ts';
import { loadCatalog } from '../../server/config.ts';
import { RoomService, type CreateSpec } from '../../server/engine.ts';
import { readJsonl, type Room } from '../../server/store.ts';
import { stageByAction } from '../../shared/core/flow.ts';
import type { RoomEvent, EventName } from '../../shared/core/record.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let n = 0;
export const rid = () => `req-task-${Date.now()}-${++n}`;
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Manual drive: kick() is a no-op, the loop calls tick() by hand so queued packages stay put. */
export function service(daemon: FakeDaemon, stubKick = true): RoomService {
  const catalog = loadCatalog(ROOT);
  const svc = new RoomService({ adapter: daemon, log: () => {}, catalog });
  if (stubKick) svc.kick = () => {};
  return svc;
}

export const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-task', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
  ...extra,
});

export const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
export const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));
export const events = (room: Room) => readJsonl(room.jsonlPath).events;
export const seqOf = (all: RoomEvent[], pick: (e: RoomEvent) => boolean) => all.find(pick)?.seq ?? -1;
/** Narrowed lookups: `eventsOf(room, 'relay_started')` types as the relay_started variant. */
export const eventsOf = <N extends EventName>(room: Room, name: N) => events(room).filter((e): e is Extract<RoomEvent, { event: N }> => e.event === name);
export const eventOf = <N extends EventName>(room: Room, name: N) => eventsOf(room, name)[0];

export async function drive(svc: RoomService, room: Room, condition: () => boolean, limit = 5000) {
  const end = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > end) throw new Error('drive timeout');
    await svc.tick();
    await sleep(10);
  }
}

const SUMMARY_REPLY = '<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n无\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>';

export interface TaskReply {
  /** The writer's 任务说明 body (default: a minimal one). */
  spec?: string;
  /** The executor's 交付说明 body. */
  delivery?: string;
  /** The verifier's 验收报告 body (default: 结论：通过). */
  report?: string;
  /** The executor writes this file into the project when its turn finishes. */
  writeFile?: string;
  delayMs?: number;
  /** The execute turn finishes only after this promise resolves — deterministic "still running". */
  gate?: Promise<void>;
  /** Extra turns keyed by a substring of the package text. */
  extra?: (agent: { title: string }, text: string) => ReturnType<Responder> | null;
}

/** Writer → 任务说明 block, executor → 交付说明 (+writeFile), verifier → 验收报告. */
export function taskResponder(over: TaskReply = {}): Responder {
  return (agent, text) => {
    const custom = over.extra?.(agent, text);
    if (custom) return custom;
    if (text.includes('· 记录员 · 写第')) return { reply: SUMMARY_REPLY };
    if (/派活 \d+ · 写任务说明】/.test(text)) return { reply: `<<<任务说明>>>\n${over.spec ?? '## 目标\n把测试文件改一个字符\n\n## 验收标准\n改动可见'}\n<<<任务说明结束>>>`, delayMs: over.delayMs };
    if (/派活 \d+ · 执行】/.test(text)) return { reply: `<<<交付说明>>>\n${over.delivery ?? '把测试文件改了一个字符'}\n<<<交付说明结束>>>`, writeFile: over.writeFile, delayMs: over.delayMs, gate: over.gate };
    if (/派活 \d+ · 验收】/.test(text)) return { reply: `<<<验收报告>>>\n${over.report ?? '结论：通过'}\n<<<验收报告结束>>>`, delayMs: over.delayMs };
    return { reply: `${agent.title} 的回答` };
  };
}

/** First question answered by everyone, so the room has a stage and a usable verifier. */
export async function open(svc: RoomService, room: Room, text = '题目：只改一个字符') {
  act(svc, room, 'start', { text });
  await drive(svc, room, () => idle(room));
}

/**
 * A room started the way 0.7–0.8 started it (R237 removed this): the first host message is pinned
 * right after it (pin_changed at host seq + 1), then its batch opens. The engine freezes and sends
 * the batch on the next pass, as it would for a 0.8 record loaded by 0.9.
 */
export async function openAs08(svc: RoomService, room: Room, text = '题目：只改一个字符') {
  const template = svc.templateFor(room);
  svc.enterStage(room, stageByAction(template, 'host_input').id, '主持人写第一句话', rid());
  svc.enterStage(room, stageByAction(template, 'converse').id, '第一句话发出后进入讨论', rid());
  const to = room.state.participants.map(p => p.participant_id);
  const host = room.append({ event: 'host_message', kind: 'task', to, text, attachments: [], request_id: rid() });
  room.append({ event: 'pin_changed', pin_id: `pin-${room.state.pins.length + 1}`, action: 'pin', source_seq: host.seq, replaces: null, request_id: rid() });
  room.append({ event: 'batch_opened', batch_id: `b${host.seq}`, host_message_seq: host.seq, to, mode: 'auto', quote_seqs: [], request_id: rid() });
  await drive(svc, room, () => Boolean(room.state.batches[0]?.frozen) && idle(room));
}

/** Drive until the newest relay is closed and return it. */
export async function closedRelay(svc: RoomService, room: Room) {
  await drive(svc, room, () => Boolean(room.state.relays.at(-1)?.closed), 15000);
  return room.state.relays.at(-1)!;
}
