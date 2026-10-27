#!/usr/bin/env node
// 0.2 checkpoint one, live cases in D:\work\_room-test\ (任务单 §7). Every room is named room-test-…,
// every prompt asks for one word or one sentence, and the sessions are deleted at the end.
//
//   node tests/live/cp1-live.mjs l1     T20 T21 T22 T24 T27 T29 — driven through tools/room.mjs
//   node tests/live/cp1-live.mjs l2     T23 guards and raising them
//   node tests/live/cp1-live.mjs l3     T25 T26 — plugin reload and daemon restart around the recorder, Kimi Plan rebuild
//
// Output carries counts and states, never session text.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  act, blocked, check, cleanupRoom, cliAsync, connect, createPaseoApi, events, hostStandIn, lastHost, mustAct, note, paseoAsync, reconnect, requestId,
  ROOT, roomIdle, roomSessions, rpc, runningOthers, says, sleep, summary, TEST_ROOT, view, waitFor,
} from './live-lib.mjs';

const which = process.argv[2];
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);

function validate(file) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'validate-record.mjs'), file], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

const stripAlias = text => text.replace(/你是参与者[甲乙丙丁戊己]/g, '你是参与者X');

// ------------------------------------------------------------------ L1

async function l1() {
  const name = `room-test-l1-${stamp.slice(4)}`;
  const dir = path.join(TEST_ROOT, `l1-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const raw = await connect('room-test-live-l1');
  const api = createPaseoApi(raw);
  let roomId = null;
  let sessions = [];
  const stopHost = hostStandIn(api, () => sessions);
  const track = async () => { if (roomId) sessions = roomSessions(await view(raw, roomId)); };
  const ok = (label, r) => check(`命令行 ${label}`, r.code === 0, r.code === 0 ? '' : r.out.split('\n').slice(-2).join(' '));
  try {
    // T20 / R5: the topic to three participants, the same package apart from the alias line.
    let r = await cliAsync('new', '--project', dir, '--name', name, '--participants', 'claude:plan,codex:auto,kimi:default', '--context', 'window_chars=500',
      '--text', '请只用一句话回答：测试日志文件应该放在哪个目录？', '--to', 'all');
    if (!ok('new', r)) return;
    roomId = r.out.match(/已建房：([0-9a-f-]{36})/)[1];
    let v = await waitFor(raw, roomId, '出题收齐', x => roomIdle(x) || blocked(x));
    await track();
    let ev = events(v.recordDir);
    const topic = lastHost(v);
    const topicPackages = says(ev, topic.batch.id);
    check('T20 出题：三个包除称呼外相同', topicPackages.length === 3 && new Set(topicPackages.map(e => stripAlias(e.text))).size === 1, `${topicPackages.length} 个包`);
    check('T20 出题：自动钉住并冻结', ev.some(e => e.event === 'pin_changed' && e.source_seq === topic.seq && e.action === 'pin') && ev.some(e => e.event === 'batch_frozen' && e.batch_id === topic.batch.id));
    const [p1, p2, p3] = v.participants.map(p => p.id);
    const replySeq = pid => topic.batch.recipients.find(x => x.participantId === pid).reply.seq;

    // T20 / R6: the three attach modes, read from the manifests.
    r = await cliAsync('say', roomId, '--to', p1, '--text', '请只用一句话回答：你同意其他人的目录吗？');
    ok('say 自动', r);
    v = await view(raw, roomId);
    let host = lastHost(v);
    let pkg = says(events(v.recordDir), host.batch.id)[0];
    check('T20 自动：清单带其他两家的回复，不带自己的', pkg?.context.mode === 'auto' && [replySeq(p2), replySeq(p3)].every(s => pkg.context.raw.some(x => x.seq === s)) && !pkg.context.raw.some(x => x.seq === replySeq(p1)), `原文 ${pkg?.context.raw.map(x => x.seq).join('、')}`);
    r = await cliAsync('say', roomId, '--to', p2, '--quote', String(replySeq(p1)), '--text', '请只用一句话评价这条意见。');
    ok('say 只引用', r);
    v = await view(raw, roomId);
    host = lastHost(v);
    pkg = says(events(v.recordDir), host.batch.id)[0];
    check('T20 只引用：清单只有引用，无原文无摘要', pkg?.context.mode === 'quote' && pkg.context.quote.map(x => x.seq).join() === String(replySeq(p1)) && pkg.context.raw.length === 0 && pkg.context.summary === null);
    r = await cliAsync('say', roomId, '--to', p3, '--none', '--text', '请只用一个词回答：同意吗？');
    ok('say 不附带', r);
    v = await view(raw, roomId);
    host = lastHost(v);
    pkg = says(events(v.recordDir), host.batch.id)[0];
    check('T20 不附带：清单为空，包里写明', pkg?.context.mode === 'none' && pkg.context.raw.length === 0 && pkg.context.quote.length === 0 && pkg.text.includes('主持人这次没有附带其他人的发言'));

    // T20: a participant still answering cannot be asked; a replayed request writes nothing.
    r = await cliAsync('say', roomId, '--to', p1, '--no-wait', '--text', '请只用一句话回答：日志要保留几天？');
    ok('say 不等待', r);
    const refused = await act(raw, roomId, 'say', { to: [p1], text: '请只用一个词回答：好吗？', mode: 'auto' });
    check('T20 不可 @：还在回答的参与者被拒并说明原因', !refused.ok && /还在回答上一个问题/.test(refused.error ?? ''), refused.error ?? '');
    await waitFor(raw, roomId, '回答完', x => roomIdle(x) || blocked(x));
    const replayId = requestId();
    const before = events(v.recordDir).length;
    const first = await act(raw, roomId, 'focus', { text: '只比较目录位置' }, replayId);
    const again = await act(raw, roomId, 'focus', { text: '只比较目录位置' }, replayId);
    check('T20 重放：同一 requestId 不重复写', first.ok && again.duplicate === true && events(v.recordDir).length === before + 1, `写入 ${events(v.recordDir).length - before} 行`);

    // T21 / R16: ask 甲 until 丙 is more than the window behind, then ask 丙 without waiting and withdraw.
    let withdrawn = null;
    for (let i = 0; i < 6 && !withdrawn; i++) {
      const probe = await rpc(raw, 'room.preview', { roomId, to: [p3], text: '请只用一句话回答：还有补充吗？', mode: 'auto' });
      if (probe.packages?.[0]?.kind !== 'needs_summary') {
        ok(`say 推进 ${i + 1}`, await cliAsync('say', roomId, '--to', p1, '--text', '请只用一句话再补充一个理由。'));
        continue;
      }
      ok('say 触发等摘要', await cliAsync('say', roomId, '--to', p3, '--no-wait', '--text', '请只用一句话回答：还有补充吗？'));
      v = await view(raw, roomId);
      host = lastHost(v);
      note(`第 ${v.usage.asks.used} 次提问进入等摘要（${host.batch.status}）`);
      check('T21 等摘要：批次在等，消息区有记录员更新中的提示', host.batch.status === 'waiting_summary' && v.timeline.some(x => x.type === 'event' && /记录员正在更新摘要/.test(x.text)), host.batch.status);
      ok('withdraw', await cliAsync('withdraw', roomId, host.batch.id));
      withdrawn = host.batch.id;
    }
    if (!check('T21 触发了等摘要', withdrawn)) return;
    v = await waitFor(raw, roomId, '摘要入库', x => (roomIdle(x) && x.summary.current) || blocked(x));
    ev = events(v.recordDir);
    check('T21 撤回后不发送，摘要照常入库', ev.some(e => e.event === 'batch_withdrawn' && e.batch_id === withdrawn) && says(ev, withdrawn).length === 0 && v.summary.current?.author === 'recorder', `摘要第 ${v.summary.current?.revision} 版`);
    await track();

    // T22 / R17: a manual update extends to the latest boundary.
    ok('say 摘要后', await cliAsync('say', roomId, '--to', p2, '--text', '请只用一句话总结你的立场。'));
    ok('say 摘要后 2', await cliAsync('say', roomId, '--to', p1, '--text', '请只用一句话回应乙的总结。'));
    const rev1 = (await view(raw, roomId)).summary.current;
    ok('summary --update', await cliAsync('summary', roomId, '--update'));
    v = await waitFor(raw, roomId, '手动更新完成', x => roomIdle(x) || blocked(x));
    ev = events(v.recordDir);
    const rev2 = v.summary.current;
    const boundaries = ev.filter(e => e.event === 'batch_frozen').map(e => e.cutoff_seq);
    check('T22 手动更新：新版本，through_seq 在批次边界', rev2.revision === rev1.revision + 1 && rev2.throughSeq > rev1.throughSeq && validate(path.join(v.recordDir, 'room.jsonl')).code === 0, `第 ${rev1.revision} 版到 ${rev1.throughSeq} → 第 ${rev2.revision} 版到 ${rev2.throughSeq}；边界 ${boundaries.slice(-4).join('、')}`);
    await track();

    // T22 / R19: correct it; a holder of the old revision gets the new one with the note.
    const holder = v.participants.find(p => p.summaryRevisionHeld !== null && p.summaryRevisionHeld < rev2.revision) ?? null;
    const file = path.join(dir, 'corrected.txt');
    fs.writeFileSync(file, `${rev2.text.trim()}\n\n（主持人更正：目录以主持人确认的为准。）`);
    ok('summary --correct', await cliAsync('summary', roomId, '--correct', '--note', '目录以主持人确认的为准', '--file', file));
    v = await view(raw, roomId);
    const rev3 = v.summary.current;
    check('T22 更正：说明必填、范围不变、有历史与持有旧版的人', rev3.revision === rev2.revision + 1 && rev3.throughSeq === rev2.throughSeq && rev3.note === '目录以主持人确认的为准' && v.summary.revisions.length >= 3, `持有旧版：${v.summary.holdersOld.join('、') || '无'}`);
    const noNote = await act(raw, roomId, 'summary_correct', { text: 'x', note: '' });
    check('T22 更正没有说明被拒', !noNote.ok, noNote.error ?? '');
    const target = holder ?? v.participants.find(p => p.summaryRevisionHeld !== null) ?? v.participants[0];
    ok('say 给持有旧版的人', await cliAsync('say', roomId, '--to', target.id, '--text', '请只用一句话确认你看到了更正。'));
    v = await view(raw, roomId);
    host = lastHost(v);
    pkg = says(events(v.recordDir), host.batch.id)[0];
    check('T22 持有旧版的人收到新版和更正说明', pkg?.context.summary?.revision === rev3.revision && pkg.text.includes('主持人更正'), `${target.label} 持有第 ${target.summaryRevisionHeld ?? '无'} 版 · 收到第 ${pkg?.context.summary?.revision ?? '无'} 版${pkg?.context.summary_correction_from ? `（更正自第 ${pkg.context.summary_correction_from} 版）` : ''}`);

    // T24 pieces: pin, replace the pin, mark a final version.
    v = await view(raw, roomId);
    const hosts = v.timeline.filter(x => x.type === 'host' && x.batch?.status === 'ended');
    ok('pin', await cliAsync('pin', roomId, String(hosts.at(-2).seq)));
    ok('say 钉住后', await cliAsync('say', roomId, '--to', p1, '--text', '请只用一个词回答：看到新约束了吗？'));
    ok('replace-pin', await cliAsync('replace-pin', roomId, String(hosts.at(-1).seq), '--pin', String(hosts.at(-2).seq)));
    const finalSeq = v.timeline.filter(x => x.type === 'reply').at(-1).seq;
    ok('final', await cliAsync('final', roomId, String(finalSeq)));
    ok('say 约束变更后', await cliAsync('say', roomId, '--to', p1, '--text', '请只用一个词回答：收到吗？'));
    ok('say 约束变更后 2', await cliAsync('say', roomId, '--to', p1, '--text', '请只用一个词回答：还有吗？'));
    v = await view(raw, roomId);
    ev = events(v.recordDir);
    const sayBatches = v.timeline.filter(x => x.type === 'host' && x.batch?.status === 'ended').slice(-2).map(x => says(ev, x.batch.id)[0]);
    check('T24 钉住替代：收过旧约束的人收到一次变更，之后不再重复', ev.some(e => e.event === 'pin_changed' && e.action === 'replace') && sayBatches[0]?.context.pin_changes.length === 1 && sayBatches[0].context.pin_changes[0].change === 'replaced' && sayBatches[1]?.context.pin_changes.length === 0,
      `两次包的约束变更 ${sayBatches.map(x => x?.context.pin_changes.length).join('、')} 条 · 有效约束 ${v.pins.filter(x => x.status === 'active').length} 条`);

    // T24 / R28: finish and read the conclusion.
    ok('finish', await cliAsync('finish', roomId, '--note', '测试结束：日志放在项目的 logs 目录。'));
    v = await waitFor(raw, roomId, '房间结束', x => Boolean(x.closed), 180_000);
    const md = fs.readFileSync(path.join(v.recordDir, '结论.md'), 'utf8');
    const sections = ['## 题目', '## 结语', '## 参与者', '## 房间约束', '## 早先对话摘要', '## 最终版本', '## 对话原文', '## 用量', '## 记录文件'];
    const missing = sections.filter(s => !md.includes(s));
    check('T24 结论各节齐全', missing.length === 0, missing.length ? `缺 ${missing.join('、')}` : `${sections.length} 节`);
    check('T24 结论写了摘要版本、更正说明与已撤销约束', md.includes(`第 ${rev3.revision} 版`) && md.includes('目录以主持人确认的为准') && /已撤销|已被替代/.test(md));

    // T27 / R32 R33: the record validates, room.md regenerates, a broken through_seq is reported with its line.
    ok('export', await cliAsync('export', roomId));
    const jsonl = path.join(v.recordDir, 'room.jsonl');
    const valid = validate(jsonl);
    check('T27 新记录校验通过', valid.code === 0, valid.out.split('\n').at(-1));
    const roomMd = fs.readFileSync(path.join(v.recordDir, 'room.md'), 'utf8');
    check('T27 room.md 读得出每个人每次收到了什么', /附带/.test(roomMd) && /摘要/.test(roomMd) && /钉住|约束/.test(roomMd));
    const lines = fs.readFileSync(jsonl, 'utf8').split('\n').filter(Boolean);
    const at = lines.findIndex(l => JSON.parse(l).event === 'summary_revision' && JSON.parse(l).reason === 'extend' && JSON.parse(l).revision > 1);
    const broken = lines.map((l, i) => (i === at ? JSON.stringify({ ...JSON.parse(l), through_seq: JSON.parse(l).through_seq + 1 }) : l));
    const brokenFile = path.join(dir, 'broken.jsonl');
    fs.writeFileSync(brokenFile, `${broken.join('\n')}\n`);
    const bad = validate(brokenFile);
    check('T27 手工改坏 through_seq：校验报错并给出行号', bad.code !== 0 && bad.out.includes(`第 ${at + 1} 行`), bad.out.split('\n').slice(1, 3).join(' '));
  } catch (error) {
    check('L1 流程', false, error instanceof Error ? error.message : String(error));
  } finally {
    await stopHost();
    if (roomId) await cleanupRoom(raw, roomId);
    await raw.close();
  }
}

// ------------------------------------------------------------------ L2

async function l2() {
  const name = `room-test-l2-${stamp.slice(4)}`;
  const dir = path.join(TEST_ROOT, `l2-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const raw = await connect('room-test-live-l2');
  const api = createPaseoApi(raw);
  let roomId = null;
  let sessions = [];
  const stopHost = hostStandIn(api, () => sessions);
  try {
    const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
      template: 'room', shortName: name, projectDir: dir, guards: { ask_limit: 3, token_budget: 10000 },
      participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
    } });
    if (!check('建房间', created.ok, created.error ?? name)) return;
    roomId = created.roomId;
    await mustAct(raw, roomId, 'start', { text: '请只用一个词回答：蓝色还是绿色？', to: 'all' });
    let v = await waitFor(raw, roomId, '出题收齐', x => roomIdle(x) && x.timeline.some(i => i.type === 'host' && i.batch?.status === 'ended'));
    sessions = roomSessions(v);
    const [p1, p2] = v.participants.map(p => p.id);
    // Token budget: the first round from two providers is safely above 10000 even when their
    // reported input accounting changes slightly between CLI releases.
    v = await waitFor(raw, roomId, 'token 触顶', x => x.banners.some(b => b.title.includes('token')), 60_000).catch(() => view(raw, roomId));
    const tokenStop = v.banners.find(b => b.title.includes('token'));
    const refusedTokens = await act(raw, roomId, 'say', { to: [p1], text: '请只用一个词回答：为什么？', mode: 'auto' });
    check('T23 token 触顶：停下，提问被拒', Boolean(tokenStop) && !refusedTokens.ok, `${v.usage.tokens.total}/${v.usage.tokens.limit} · ${refusedTokens.error ?? ''}`);
    const raiseId = requestId();
    const raised = await act(raw, roomId, 'raise_limit', { guard: 'token_budget', to: 5_000_000, note: '测试：提高 token 预算' }, raiseId);
    const replay = await act(raw, roomId, 'raise_limit', { guard: 'token_budget', to: 5_000_000, note: '测试：提高 token 预算' }, raiseId);
    v = await view(raw, roomId);
    let ev = events(v.recordDir);
    check('T23 提高 token 预算：写 limit_raised，重放不重复，提问上限不变', raised.ok && replay.duplicate === true && ev.filter(e => e.event === 'limit_raised').length === 1 && v.limits.tokenBudget === 5_000_000 && v.limits.askLimit === 3);
    const noNote = await act(raw, roomId, 'raise_limit', { guard: 'ask_limit', to: 9, note: '' });
    check('T23 提高上限没有理由被拒', !noNote.ok, noNote.error ?? '');
    // Ask limit 3: the topic plus two questions, the fourth is refused.
    for (const [pid, text] of [[p1, '请只用一个词回答：为什么？'], [p2, '请只用一个词回答：同意吗？']]) {
      await mustAct(raw, roomId, 'say', { to: [pid], text, mode: 'auto' });
      v = await waitFor(raw, roomId, '回答完', x => roomIdle(x));
    }
    const fourth = await act(raw, roomId, 'say', { to: [p1], text: '请只用一个词回答：好吗？', mode: 'auto' });
    check('T23 ask_limit=3：第四个批次被拒', !fourth.ok && v.usage.asks.used === 3 && v.banners.some(b => b.title === '提问到了上限'), `${v.usage.asks.used}/${v.usage.asks.limit} · ${fourth.error ?? ''}`);
    const askRaise = await act(raw, roomId, 'raise_limit', { guard: 'ask_limit', to: 5, note: '测试：再问一次' });
    v = await view(raw, roomId);
    ev = events(v.recordDir);
    check('T23 提高提问上限：token 预算不变，可以再问', askRaise.ok && v.limits.askLimit === 5 && v.limits.tokenBudget === 5_000_000 && v.composer.enabled && ev.filter(e => e.event === 'limit_raised').length === 2);
    await mustAct(raw, roomId, 'say', { to: [p2], text: '请只用一个词回答：结束？', mode: 'auto' });
    v = await waitFor(raw, roomId, '回答完', x => roomIdle(x));
    check('T23 提高后提问得到回答', v.usage.asks.used === 4, `${v.usage.asks.used}/${v.usage.asks.limit}`);
    const valid = validate(path.join(v.recordDir, 'room.jsonl'));
    check('T23 记录校验通过', valid.code === 0, valid.out.split('\n').at(-1));
  } catch (error) {
    check('L2 流程', false, error instanceof Error ? error.message : String(error));
  } finally {
    await stopHost();
    if (roomId) await cleanupRoom(raw, roomId);
    await raw.close();
  }
}

// ------------------------------------------------------------------ L3

async function reloadPlugin() {
  const r = spawnSync('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-File', path.resolve(ROOT, '..', 'tools', 'install-room-plugin.ps1'), '-Source', ROOT], { encoding: 'utf8', timeout: 600_000 });
  return r.status === 0;
}

async function l3() {
  const name = `room-test-l3-${stamp.slice(4)}`;
  const dir = path.join(TEST_ROOT, `l3-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  let raw = await connect('room-test-live-l3');
  let api = createPaseoApi(raw);
  let roomId = null;
  let sessions = [];
  let stopHost = hostStandIn(api, () => sessions);
  // The host stand-in answers plan exits of these sessions, so a pending permission is not a stop here;
  // the session list is refreshed on every poll so a new session is known before it asks.
  const settled = x => { sessions = roomSessions(x); return roomIdle(x) || x.banners.some(b => b.tone === 'block' && !b.key.startsWith('perm-')); };
  const ask = async (pid, text, wait = true) => {
    await mustAct(raw, roomId, 'say', { to: [pid], text, mode: 'auto' });
    const v = wait ? await waitFor(raw, roomId, '回答完', settled) : await view(raw, roomId);
    sessions = roomSessions(v);
    return v;
  };
  const recorderRunning = x => x.recorder && ['running'].includes(x.recorder.status) && x.summary.compacting;
  try {
    const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
      template: 'room', shortName: name, projectDir: dir, context: { window_chars: 300 },
      participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'kimi', model: null, mode: 'plan' }],
    } });
    if (!check('建房间', created.ok, created.error ?? name)) return;
    roomId = created.roomId;
    await mustAct(raw, roomId, 'start', { text: '请只用一句话回答：备份脚本应该每天几点运行？', to: 'all' });
    let v = await waitFor(raw, roomId, '出题收齐', settled);
    sessions = roomSessions(v);
    const [claude, kimi] = v.participants.map(p => p.id);

    // T25 / T10.1: the plugin reloads while a batch waits for the recorder.
    for (let i = 0; i < 6; i++) {
      const probe = await rpc(raw, 'room.preview', { roomId, to: [kimi], text: '请只用一句话回答：有补充吗？', mode: 'auto' });
      if (probe.packages?.[0]?.kind === 'needs_summary') break;
      v = await ask(claude, '请只用一句话再给一个理由。');
    }
    v = await ask(kimi, '请只用一句话回答：有补充吗？', false);
    const waiting = lastHost(v).batch;
    await waitFor(raw, roomId, '记录员开始写', x => { sessions = roomSessions(x); return recorderRunning(x); }, 300_000);
    check('T25 插件重载（等摘要时）', await reloadPlugin());
    v = await waitFor(raw, roomId, '重载后摘要与批次完成', x => settled(x) && (lastHost(x).batch.status === 'ended' || blocked(x)), 900_000);
    let ev = events(v.recordDir);
    check('T25 等摘要时插件重启：批次不丢不重复', ev.filter(e => e.event === 'batch_frozen' && e.batch_id === waiting.id).length === 1 && says(ev, waiting.id).filter(e => e.participant_id === kimi).length === 1 && Boolean(v.summary.current), `批次 ${waiting.id} ${lastHost(v).batch.status} · 摘要第 ${v.summary.current?.revision} 版`);

    // T25 / T10.2: the daemon restarts while the recorder writes; a canceled turn is a summary failure.
    v = await ask(claude, '请只用一句话再补充一点。');
    v = await ask(claude, '请只用一句话说说风险。');
    const upd = await act(raw, roomId, 'summary_update', {});
    check('T25 手动更新摘要', upd.ok, upd.error ?? '');
    await waitFor(raw, roomId, '记录员开始写', recorderRunning, 300_000);
    sessions = roomSessions(await view(raw, roomId));
    const others = runningOthers();
    if (!check('重启前没有非测试会话在运行', others.length === 0, others.map(o => o.name).join('、'))) return;
    await stopHost();
    await raw.close();
    const restart = await paseoAsync(['restart']);
    check('paseo restart（记录员回合中）', restart.code === 0, `exit ${restart.code}`);
    raw = await reconnect('room-test-live-l3');
    api = createPaseoApi(raw);
    stopHost = hostStandIn(api, () => sessions);
    v = await waitFor(raw, roomId, '重启后记录员回合有结论', x => !x.summary.compacting && (x.banners.some(b => b.title === '摘要更新失败') || roomIdle(x)), 600_000);
    ev = events(v.recordDir);
    const canceled = ev.some(e => e.event === 'turn_canceled' && e.participant_id === 'recorder');
    const failed = ev.some(e => e.event === 'summary_failed' && e.reason === 'canceled') || v.banners.some(b => b.title === '摘要更新失败');
    check('T25 记录员回合被重启取消则按摘要失败处理', canceled ? failed : true, canceled ? `取消 · ${failed ? '摘要失败停点' : '没有停点'}` : '回合没有被取消（重启后照常完成）');
    if (v.banners.some(b => b.title === '摘要更新失败')) {
      const stop = v.banners.find(b => b.title === '摘要更新失败');
      await mustAct(raw, roomId, 'summary_skip', { stop_seq: stop.seq });
    }

    // T26 / T11.1: Kimi Plan cannot resume after the restart; asking it rebuilds from the batch snapshot.
    v = await waitFor(raw, roomId, '空闲', x => settled(x) && !blocked(x), 300_000);
    const kimiBefore = v.participants.find(p => p.id === kimi);
    note(`Kimi 重启后状态：${kimiBefore.statusLabel}`);
    v = await ask(kimi, '请只用一句话回答：你还记得题目吗？');
    ev = events(v.recordDir);
    const rebuilt = ev.filter(e => e.event === 'participant_rebuilt' && e.participant_id === kimi).at(-1);
    const rebuildPkg = ev.filter(e => e.event === 'dispatch_queued' && e.kind === 'rebuild' && e.participant_id === kimi).at(-1);
    const rebuildTurn = ev.find(e => e.event === 'turn_completed' && e.messageId === rebuildPkg?.messageId);
    const ownReplies = ev.filter(e => e.event === 'turn_completed' && e.participant_id === kimi).length;
    check('T26 Kimi Plan 重建：新会话，按批次快照生成，含自己的条目', Boolean(rebuilt) && Boolean(rebuildPkg) && rebuildPkg.text.includes('以下是重建的上下文') && ownReplies > 0, rebuilt ? `${rebuilt.messages} 条 · 省略 ${rebuilt.omitted} · ${rebuilt.chars} 字` : '没有重建');
    check('T26 重建包不调用工具', rebuildTurn ? (rebuildTurn.tools?.count ?? 0) === 0 : false, rebuildTurn ? `工具 ${rebuildTurn.tools?.count ?? 0} 次` : '没有回合');
    const afterRebuild = lastHost(v).batch;
    const firstSay = says(ev, afterRebuild.id).filter(e => e.participant_id === kimi && e.phase !== 'superseded').at(-1);
    v = await ask(kimi, '请只用一个词回答：好吗？');
    ev = events(v.recordDir);
    const next = says(ev, lastHost(v).batch.id).find(e => e.participant_id === kimi);
    const rebuildSeqs = new Set((rebuildPkg?.context?.raw ?? []).map(x => x.seq));
    check('T26 随后派活不重复重建包内容', next && !(next.context.raw ?? []).some(x => rebuildSeqs.has(x.seq)), `下一包原文 ${next?.context.raw.map(x => x.seq).join('、') || '无'} · 重建包 ${[...rebuildSeqs].join('、') || '无'}${firstSay ? '' : ''}`);
    const valid = validate(path.join(v.recordDir, 'room.jsonl'));
    check('T25/T26 记录校验通过', valid.code === 0, valid.out.split('\n').at(-1));
  } catch (error) {
    check('L3 流程', false, error instanceof Error ? error.message : String(error));
  } finally {
    await stopHost();
    if (roomId) await cleanupRoom(raw, roomId);
    await raw.close();
  }
}

try {
  if (which === 'l1') await l1();
  else if (which === 'l2') await l2();
  else if (which === 'l3') await l3();
  else { console.error('用法：node tests/live/cp1-live.mjs l1|l2|l3'); process.exit(2); }
} catch (error) {
  check(which, false, error instanceof Error ? error.message : String(error));
}
process.exit(summary() ? 1 : 0);
