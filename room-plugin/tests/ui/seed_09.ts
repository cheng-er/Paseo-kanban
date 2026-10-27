// 0.9 checkpoint two seeds (T360–T369): rooms written straight into the plugin data home, one per
// state of 讨论室0.9原型.html, so the real-shell harness can draw them without live sessions.
// Participants are never created (a made-up session id would be marked removed by the worker), and
// the recorder is Claude so nothing here can ever create a session of another provider.
//   room-test-09-a  原型 2–3   the opening to 全部, both answered side by side; target 全部
//   room-test-09-b  原型 4–8   Claude is the target; 13 more rounds with it, Codex 落后 13 轮
//   room-test-09-c  原型 9     b + 问问 Codex (补齐背景) answered: the next message to Claude attaches it
//   room-test-09-d  原型 10–11 b + 问问 Codex (只问这一句) answered: 独立意见
//   room-test-09-e  原型 12–17 c + the next message to Claude with the Q&A attached, a constraint, a
//                              turn in Claude's own session; context use for 资料 · 参与者
//   room-test-09-f  原型 16    e with Claude at 60% of its window: the swap reminder is open (先继续聊)
//   room-test-09-g  原型 16    the same, for 换新会话 (its progress line; no session, so it stays at 正在写摘要)
// Run after install-room-plugin.ps1:  node tests\ui\seed_09.ts   (then reload the plugin)
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { foldEvents } from '../../shared/core/state.ts';
import { roomsDir, writeAtomic } from '../../server/store.ts';
import { dataHome } from '../../server/config.ts';
import { validateEvents } from '../../shared/core/validate.ts';

const ROOT = process.env.ROOM_TEST_WORK ? path.join(process.env.ROOM_TEST_WORK,'09-ui') : 'D:\\work\\_room-test\\09-ui';
const Q1 = 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？各说理由。';
const Q2 = '那 SFTP 断线了怎么重传？';
const Q3 = '你觉得 Claude 这套断点续传方案，最大的漏洞在哪？';
const Q4 = 'Codex 说改名那步会被占用卡住，你怎么看？';
const PIN = '只改 tools\\relay 目录，不动别处。';
const MORE = ['重试几次合适？', '超时设多长？', '日志放哪里？', 'A 端怎么轮询？', '校验值用哪种？', '临时文件放哪？', '断点记在哪？', '并发传几个？', '失败了怎么告警？', '结果文件怎么命名？', '旧文件多久清理？', '要不要压缩？'];

/** A long, plain answer (~1,700 characters) so 13 rounds are about 2.3 万字, as in the prototype. */
function longAnswer(topic: string, n: number): string {
  const lines = [
    `关于「${topic}」，我的建议分三步。`,
    '第一，先把传输和确认分开：发送方只负责把数据写成临时文件，写完核对大小和校验值，再改成正式名字；接收方只认改过名的文件，没改名的一律当作没传完，下次从断点接着传。',
    '第二，所有等待都要有上限：重试之间留出递增的间隔，超过次数就停下并写一个失败标记，让另一端看到后报错，而不是一直空等。',
    '第三，把每一步写进日志，按天分文件，文件名带日期，方便对账和回查；日志里只记路径、大小、校验值和耗时，不记文件内容。',
  ];
  let out = '';
  let i = 0;
  while (out.length < 1650) { out += `${lines[i % lines.length]}${i % lines.length === 3 ? `（第 ${n} 轮补充 ${i}）` : ''}\n`; i++; }
  return out.trim();
}

let clockBase = Date.now() - 90 * 60_000;
function fixture(shortName: string, n: number) {
  const dir = path.join(ROOT, shortName.replace(/^room-test-09-/, ''));
  const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', label: 'Claude' }, { provider: 'codex', mode: 'auto', label: 'Codex' }], shortName, projectDir: dir });
  (f as { roomId: string }).roomId = `88888888-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`;
  (f as unknown as { clock: number }).clock = clockBase;
  const created = f.events[0] as unknown as { record_dir: string; room_id: string; recorder: Record<string, unknown>; plugin_version: string };
  created.record_dir = path.join(dir, '输出');
  created.room_id = f.roomId;
  created.plugin_version = '0.9.0';
  created.recorder = { provider: 'claude', model: null, mode: 'plan', label: 'Claude', write: 'readonly', resume: 'native', env: {} };
  (f.events[1] as { room_id?: string }).room_id = f.roomId;
  return { f, dir };
}

/** The accepted dispatch answered, with the context use a real turn reports. */
function answerWithUsage(f: RoomFixture, pid: string, text: string, used?: number, max?: number) {
  const s = f.state;
  const p = s.participants.find(x => x.participant_id === pid)!;
  const d = p.dispatches.map(seq => s.dispatches[seq]).find(x => x.phase === 'accepted')!;
  return f.push({ event: 'turn_completed', participant_id: pid, messageId: d.messageId, text, tools: { count: 0, files: [] }, parse: { ok: true, fields: {} },
    usage: { tokens: 4000, source: 'reported', ...(used !== undefined ? { context_window_used_tokens: used } : {}), ...(max !== undefined ? { context_window_max_tokens: max } : {}) }, run_ms: 52_000, wait_ms: 0 }).seq;
}

function turn(f: RoomFixture, pid: string, text: string, answer: string, used?: number, max?: number) {
  const b = f.ask([pid], text);
  f.freeze(b.batchId);
  f.accept(pid);
  answerWithUsage(f, pid, answer, used, max);
  return b;
}

function opening(f: RoomFixture) {
  const q1 = f.ask(['p1', 'p2'], Q1);
  f.freeze(q1.batchId);
  f.accept('p1'); f.accept('p2');
  answerWithUsage(f, 'p1', '倾向 SFTP 回传。隧道已经通了，中文路径也验证过；只要补一个「完成标记」文件，A 端看到它再取结果。', 31_000, 1_000_000);
  answerWithUsage(f, 'p2', '倾向中继推送。结果都很小、又要及时；SFTP 靠轮询有延迟，断线时还容易留下半截文件。', 19_000, 243_200);
}

function mainLine(f: RoomFixture) {
  f.setTarget('p1');
  turn(f, 'p1', Q2, '先写成 .part 临时文件，传完核对大小和校验值再改成正式名字；A 端只认改过名的文件，没改名的就当没传完，下次接着传。', 60_000, 1_000_000);
  MORE.forEach((q, i) => turn(f, 'p1', q, longAnswer(q, i + 2), 80_000 + i * 18_000, 1_000_000));
}

function consultFill(f: RoomFixture) {
  const c = f.consult('p2', Q3, 'fill');
  f.freeze(c.batchId); f.accept('p2');
  answerWithUsage(f, 'p2', '最大的漏洞在改名那一步：Windows 上如果目标文件正被 A 端打开，改名会失败，A 端就一直等下去。建议加重试和超时，失败时写一个 .failed 标记。', 66_000, 243_200);
}

function seed(f: RoomFixture, dir: string) {
  const recordDir = path.join(dir, '输出');
  fs.mkdirSync(recordDir, { recursive: true });
  fs.writeFileSync(path.join(recordDir, 'room.jsonl'), f.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const issues = validateEvents(f.events);
  if (issues.length) throw new Error(`${f.roomId}: ${JSON.stringify(issues.slice(0, 3))}`);
  const state = foldEvents(f.events);
  const snapshot = { last_seq: state.lastSeq, room_id: f.roomId, record_dir: recordDir, short_name: state.shortName, template: state.template, updated_at: state.lastTs, state };
  writeAtomic(path.join(roomsDir(), `${f.roomId}.json`), JSON.stringify(snapshot));
  console.log(`seeded ${state.shortName} seq=${state.lastSeq} target=${state.target}`);
}

{ const { f, dir } = fixture('room-test-09-a', 1); opening(f); seed(f, dir); }
clockBase += 60_000;
{ const { f, dir } = fixture('room-test-09-b', 2); opening(f); mainLine(f); seed(f, dir); }
clockBase += 60_000;
{ const { f, dir } = fixture('room-test-09-c', 3); opening(f); mainLine(f); consultFill(f); seed(f, dir); }
clockBase += 60_000;
{
  const { f, dir } = fixture('room-test-09-d', 4);
  opening(f); mainLine(f);
  const c = f.consult('p2', Q3, 'blind');
  f.freeze(c.batchId); f.accept('p2');
  answerWithUsage(f, 'p2', '只看问题本身：断点续传最常见的漏洞是「两边对『传完了』的判断不一致」。建议传完后由接收方回写一个确认，而不是只靠发送方改名。', 22_000, 243_200);
  seed(f, dir);
}
function later(f: RoomFixture, claudeUsed: number) {
  opening(f); mainLine(f); consultFill(f);
  turn(f, 'p1', Q4, '这点成立。改成：改名失败就等 2 秒重试，最多 3 次；还不行就写 .failed，A 端看到它就报错，不再傻等。', 290_000, 1_000_000);
  const pinMsg = turn(f, 'p1', PIN, '收到，只动 tools\\relay。', 300_000, 1_000_000);
  f.pin(pinMsg.hostSeq);
  f.push({ event: 'native_turn', participant_id: 'p1', agent_id: null, turn_id: 'native-seed-1', host_text: '日志文件要不要按天切？', reply_text: '要，按天切，保留 14 天；文件名带日期，方便 A 端按天取。', usage: { context_window_used_tokens: claudeUsed, context_window_max_tokens: 1_000_000 } });
}
clockBase += 60_000;
{ const { f, dir } = fixture('room-test-09-e', 5); later(f, 310_000); seed(f, dir); }
clockBase += 60_000;
{
  const { f, dir } = fixture('room-test-09-f', 6);
  later(f, 600_000);
  f.push({ event: 'context_swap_suggested', participant_id: 'p1', agent_id: null, used_tokens: 600_000, max_tokens: 1_000_000, threshold: 600_000 });
  seed(f, dir);
}
clockBase += 60_000;
{
  const { f, dir } = fixture('room-test-09-g', 7);
  later(f, 600_000);
  f.push({ event: 'context_swap_suggested', participant_id: 'p1', agent_id: null, used_tokens: 600_000, max_tokens: 1_000_000, threshold: 600_000 });
  seed(f, dir);
}
console.log(`data home: ${dataHome()}`);
