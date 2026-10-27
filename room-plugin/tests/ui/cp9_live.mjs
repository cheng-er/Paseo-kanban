// 0.9 checkpoint two on live rooms (real Claude and Codex sessions, one-sentence prompts):
//   node tests/ui/cp9_live.mjs main   T361 (问问 Codex, then back to Claude), T365 (preview = sent),
//                                      附带 on the next message, T372 (two windows), T367 with sessions
//   node tests/ui/cp9_live.mjs swap   T366/T373 (换新会话: 正在写摘要 → 正在给新会话补上下文 → idle)
// Rooms are made here with tools/room.mjs (room-test-09-live, room-test-09-swap) under
// D:\work\_room-test\09-live / 09-swap. The harness must be running.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect, rpc } from '../../tools/lib.mjs';
import { attr, check, click, fill, js, openRoom, resetScreen, shot, sleep, summary, textOf, tid, ui, waitGone, waitText, waitVis } from './h09.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mode = process.argv[2] ?? 'main';
const raw = await connect(`room-test-ui-cp9-${mode}`);
const roomIdOf = async name => (await rpc(raw, 'room.list', {})).rooms.find(r => r.shortName === name)?.roomId ?? null;
const viewOf = async id => (await rpc(raw, 'room.get', { roomId: id })).view;
const records = v => fs.readFileSync(path.join(v.recordDir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const BUSY = ['running', 'permission', 'queued', 'unknown_delivery'];
async function idle(id, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await viewOf(id);
    const busy = v.participants.some(p => BUSY.includes(p.status)) || (v.recorder && BUSY.includes(v.recorder.status)) || v.summary.compacting || v.composer.waitingBatch || v.swapProgress.length;
    if (!busy) return v;
    if (Date.now() > end) throw new Error('waiting for the room timed out');
    await sleep(2000);
  }
}
function newRoom(name, dir, extra) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'room.mjs'), 'new', '--project', dir, '--name', name, '--participant', 'claude:plan', '--participant', 'codex:auto', ...extra], { encoding: 'utf8', timeout: 900_000 });
  if (r.status !== 0) throw new Error(`room.mjs new: ${(r.stderr || r.stdout).slice(-400)}`);
}
const lastHost = v => records(v).filter(e => e.event === 'host_message').at(-1);
/** The send is an RPC the page makes — wait until the message itself is in the record, then for the room to settle. */
async function sentHost(id, text, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await viewOf(id);
    const host = records(v).filter(e => e.event === 'host_message' && e.text === text).at(-1);
    if (host) return { host, v: await idle(id) };
    if (Date.now() > end) throw new Error(`message never reached the record: ${text}`);
    await sleep(700);
  }
}
const pkgOf = (v, batchId, pid) => records(v).filter(e => e.event === 'dispatch_queued' && e.batch_id === batchId && e.participant_id === pid && e.kind === 'say').at(-1);

try {
  if (mode === 'main') {
    const name = 'room-test-09-live';
    if (!(await roomIdOf(name))) newRoom(name, 'D:\\work\\_room-test\\09-live', ['--text', '请只用一句话回答：A 端要拿 B 端的执行结果，SFTP 回传和中继推送你选哪个？']);
    const id = await roomIdOf(name);
    let v = await idle(id);
    await resetScreen();
    await openRoom(name);
    const fan = v.timeline.find(i => i.type === 'host');
    const claudeReply = fan.batch.recipients.find(r => r.participantId === 'p1').reply.seq;
    if (v.target.id === 'all') await click(`follow-p1-${claudeReply}`);
    else if (v.target.id !== 'p1') { await click('composer-target'); await sleep(500); await click('target-p1'); }
    check('T361 接着和 Claude 聊：Claude 成为当前对象', await waitVis('who-now-p1', 8000));
    await shot('t361-live-1_原型04_当前对象Claude');

    // 问问 Codex (补齐背景): preview, then send — the same package goes out (T365).
    await click('ask-p2');
    const Q = '请只用一句话回答：刚才 Claude 的选择最大的风险是什么？';
    await fill('composer-input', Q);
    await sleep(500);
    await click('composer-preview');
    await waitVis('preview-groups', 8000);
    const previewTotal = await js(`const s = vis('[data-testid="sheet-preview"]'); return s ? s.innerText.match(/共约 ([^。]+)。/)?.[1] ?? null : null;`);
    const p = await rpc(raw, 'room.preview', { kind: 'ask', roomId: id, to: ['p2'], text: Q, mode: 'auto', consult: true, quote_seqs: [], mentions: [], fill: 'fill' });
    await shot('t365-live-1_预览');
    await click('preview-close'); await sleep(400);
    await click('composer-send');
    check('T361 发出后输入框回到 Claude：「不点名就发给 Claude」，不再是一次性的蓝色', (await waitText('composer-say', /不点名就发给 Claude/, 15000)) === '不点名就发给 Claude' && !(await tid('fill-strip')));
    let sentOne = await sentHost(id, Q);
    v = sentOne.v;
    const consult = sentOne.host;
    check('T361 这一条只发给 Codex，记为请教', consult.consult === true && JSON.stringify(consult.to) === '["p2"]' && consult.text === Q);
    const sent = pkgOf(v, `b${consult.seq}`, 'p2');
    check('T365 发出的包与预览一致（字数、分组）', sent && sent.text.length === p.packages[0].chars && sent.context.chars === p.packages[0].chars, `预览 ${p.packages[0].chars} 字（界面「${previewTotal}」）· 发出 ${sent?.text.length} 字 · 原文 ${sent?.context.raw.length} 条`);
    await shot('t361-live-2_问问Codex之后回到Claude');

    // The next message to Claude attaches the consult Q&A (原型 9).
    check('附带条出现：你问 Codex 的问题和它的回答', await waitVis('attach-strip', 10000) && /你问 Codex 的问题和它的回答/.test((await textOf('attach-strip-text')) ?? ''));
    await fill('composer-input', '请只用一句话回答：你怎么看 Codex 的这个意见？');
    await sleep(400);
    await shot('t363-live-1_原型09_附带条');
    await click('composer-send');
    sentOne = await sentHost(id, '请只用一句话回答：你怎么看 Codex 的这个意见？');
    v = sentOne.v;
    const back = sentOne.host;
    const toClaude = pkgOf(v, `b${back.seq}`, 'p1');
    check('发给 Claude 的包附带了请教的问答，时间线写「附带了你问 Codex 的问答」', toClaude?.text.startsWith('（以下是主持人另外请教其他参与者的问答，你没看过）') && await waitVis(`host-attach-${back.seq}`, 10000));
    await shot('t363-live-2_附带后的时间线');

    // T372: two windows — window 1 shows 发给 Claude; window 2 switches the target to Codex; window 1 sends.
    await ui('spawn2');
    for (let i = 0; i < 6 && !(await waitVis('plugin-sidebar-discussion-room-rooms', 5000, 2)); i++) await ui('reload', { win: 2 });
    await openRoom(name, 2);
    const T = '请只用一句话回答：两个窗口测试，这条应该发给 Claude。';
    await fill('composer-input', T);
    check('T372 窗口一显示「发给 Claude」', (await textOf('composer-say')) === '不点名就发给 Claude');
    await click('composer-target', 2); await sleep(500); await click('target-p2', 2);
    await sleep(300);
    const shown = await textOf('composer-say');
    await click('composer-send');
    sentOne = await sentHost(id, T);
    v = sentOne.v;
    const two = sentOne.host;
    check('T372 窗口二已把当前对象切到 Codex', records(v).filter(e => e.event === 'target_changed').at(-1)?.target === 'p2');
    check('T372 窗口一发送时显示的是 Claude，这条发给了 Claude', shown === '不点名就发给 Claude' && JSON.stringify(two?.to) === '["p1"]', `发送时显示「${shown}」· 记录 to=${JSON.stringify(two?.to)}`);
    check('T372 窗口一随后刷新为 Codex', /不点名就发给 Codex/.test(await waitText('composer-say', /Codex/, 10000)));
    await shot('t372-1_窗口一', 1);
    await shot('t372-2_窗口二', 2);

    // T367 with real sessions.
    await click('room-drawer'); await sleep(600); await click('drawer-tab-participants');
    await sleep(600);
    check('T367 真会话：资料 · 参与者三行都在', await tid('drawer-seen-p1') && await tid('drawer-intro-p1') && /^上下文已用 \d+%（/.test((await textOf('drawer-ctx-p1')) ?? ''), `${await textOf('drawer-seen-p1')} | ${await textOf('drawer-intro-p1')} | ${await textOf('drawer-ctx-p1')}`);
    await shot('t367-live-1_资料参与者_真会话');
    await click('drawer-close');
  }

  if (mode === 'swap') {
    const name = process.argv[3] ?? 'room-test-09-swap';
    if (!(await roomIdOf(name))) newRoom(name, `D:\\work\\_room-test\\${name.replace('room-test-', '')}`, ['--guards', 'context_swap_tokens=22000', '--to', 'p1', '--text', '请只用一句话回答：结果文件用什么格式合适？']);
    const id = await roomIdOf(name);
    let v = await viewOf(id);
    const end = Date.now() + 600_000;
    while (!v.swapHints.length && Date.now() < end) { await sleep(3000); v = await viewOf(id); }
    check('T366 用量越过房间门槛后出现换会话提醒', v.swapHints.length > 0, JSON.stringify(v.swapHints));
    await resetScreen();
    await openRoom(name);
    // Only Claude is in this conversation: make it the target so nothing goes to Codex.
    if (v.target.id !== 'p1') { await click('composer-target'); await sleep(500); await click('target-p1'); await waitText('composer-say', /Claude/, 8000); }
    const banner = v.banners.find(b => b.actions.some(a => a.id === 'context_swap_now'));
    check('T366 提醒条在输入框上方', await waitVis(`banner-${banner.key}`, 8000));
    await fill('composer-input', '请只用一句话回答：这一条要等换完会话才能发。');
    await sleep(400);
    await shot('t366-live-1_换会话提醒');
    await click('banner-action-context_swap_now');
    const phases = [];
    const shotAt = new Set();
    const until = Date.now() + 600_000;
    for (;;) {
      const t = await textOf('swap-progress-p1');
      const hint = await textOf('composer-hint');
      const sendOff = (await attr('composer-send', 'aria-disabled')) === 'true';
      if (t) {
        const phase = /正在写摘要/.test(t) ? 'summary' : /正在给新会话补上下文/.test(t) ? 'rebuild' : 'other';
        if (phases.at(-1)?.phase !== phase) phases.push({ phase, hint, sendOff });
        if (!shotAt.has(phase)) { shotAt.add(phase); await shot(`t373-${shotAt.size}_换新会话进行中_${phase === 'summary' ? '正在写摘要' : '正在给新会话补上下文'}`); }
      } else if (phases.length) break;
      if (Date.now() > until) break;
      await sleep(700);
    }
    check('T373 提醒条依次显示「正在写摘要」→「正在给新会话补上下文」', phases.map(p => p.phase).join('>') === 'summary>rebuild', phases.map(p => p.phase).join(' > '));
    check('T373 进行中输入框对 Claude 不能发送并写原因', phases.every(p => p.sendOff && /正在换新会话/.test(p.hint ?? '')), phases.map(p => p.hint).join(' / '));
    v = await idle(id);
    const rotated = records(v).filter(e => e.event === 'participant_rotated');
    check('T373 空闲后恢复：换会话完成、提醒条消失', rotated.length === 1 && !(await tid('swap-progress-p1')) && !v.swapProgress.length);
    await fill('composer-input', '请只用一句话回答：换了新会话之后你还记得我们在讨论什么吗？');
    await sleep(1500);
    check('T373 空闲后输入框可以发给 Claude', (await attr('composer-send', 'aria-disabled')) !== 'true');
    await shot('t373-3_换新会话完成');
    await click('composer-send');
    const lastQ = await sentHost(id, '请只用一句话回答：换了新会话之后你还记得我们在讨论什么吗？');
    v = lastQ.v;
    check('T373 这一条只发给 Claude', JSON.stringify(lastQ.host.to) === '["p1"]');
    const after = pkgOf(v, `b${lastQ.host.seq}`, 'p1');
    check('W3 实机：换会话后第一包只有原话（不重复重建包的内容）', after?.text === '请只用一句话回答：换了新会话之后你还记得我们在讨论什么吗？', `${after?.text.length} 字`);
  }
} finally {
  await raw.close();
}
process.exit(summary() ? 1 : 0);
