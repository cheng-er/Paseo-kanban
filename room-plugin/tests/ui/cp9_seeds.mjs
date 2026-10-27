// 0.9 checkpoint two on the seed rooms (tests/ui/seed_09.ts, then deploy): T360–T364, T366, T367.
// The harness must be running. Screenshots go to verify/0.9/cp2/, named after the prototype step
// they show. Nothing here sends a message: seed participants have no sessions and none is created.
//   node tests/ui/cp9_seeds.mjs
import { connect, rpc } from '../../tools/lib.mjs';
import { attr, check, click, fill, js, openRoom, resetScreen, shot, sleep, summary, textOf, tid, ui, waitGone, waitText, waitVis } from './h09.mjs';

const raw = await connect('room-test-ui-cp9');
const views = new Map();
async function viewOf(name) {
  if (!views.has(name)) { const { rooms } = await rpc(raw, 'room.list', {}); views.set(name, rooms.find(r => r.shortName === name).roomId); }
  return (await rpc(raw, 'room.get', { roomId: views.get(name) })).view;
}
const records = async name => {
  const v = await viewOf(name);
  const fs = await import('node:fs');
  return fs.readFileSync(`${v.recordDir}\\room.jsonl`, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
};
const menuItems = () => js(`return [...document.querySelectorAll('[data-testid^="menu-"]')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.innerText.split('\\n')[0]);`);
const top = id => js(`const e = vis('[data-testid="${id}"]'); return e ? e.getBoundingClientRect().top : null;`);
const bottom = id => js(`const e = vis('[data-testid="${id}"]'); return e ? e.getBoundingClientRect().bottom : null;`);
const escape = async () => { await ui('key', { key: 'Escape' }); await sleep(500); };

try {
  await resetScreen();

  // ---------------- T360 (R250, R251; 原型 3, 4, 12)
  await openRoom('room-test-09-a');
  let v = await viewOf('room-test-09-a');
  const fan = v.timeline.find(i => i.type === 'host');
  const claudeReply = fan.batch.recipients.find(r => r.participantId === 'p1').reply.seq;
  check('T360 并排回答下各有「接着和 X 聊」', await tid(`follow-p1-${claudeReply}`) && (await textOf(`follow-p1-${claudeReply}`))?.includes('接着和 Claude 聊'));
  check('T360 发给「全部」时顶栏没有「当前」', !(await tid('who-now-p1')) && !(await tid('who-now-p2')));
  await shot('t360-1_原型03_并排回答接着聊');
  await click(`follow-p1-${claudeReply}`);
  check('T360 点「接着和 Claude 聊」后顶栏 Claude 标「当前」', await waitVis('who-now-p1', 8000));
  check('T360 输入框随之「不点名就发给 Claude」', /不点名就发给 Claude/.test(await waitText('composer-say', /Claude/, 8000)));
  check('T360 已读虚线：Codex 看到这里（在并排回答之后）', await waitVis('readline-p2', 8000) && (await top('readline-p2')) > (await bottom(`fan-${fan.seq}`)));
  await shot('t360-2_原型04_当前对象与已读虚线');
  await click('who-p2');
  await sleep(700);
  const items = await menuItems();
  check('T360 小菜单四项：和它继续聊 / 只问它一句 / 更改配置 / 打开原生会话', ['和 Codex 继续聊', '只问它一句', '更改配置', '打开原生会话'].every((x, i) => items[i] === x), items.join(' · '));
  await shot('t360-3_原型12_顶栏小菜单');
  await escape();

  // ---------------- T361 / T362 (R252; 原型 5, 6, 10)
  await openRoom('room-test-09-b');
  v = await viewOf('room-test-09-b');
  check('T361 状态一：发给 Claude，「不点名就发给 Claude」', (await textOf('composer-target'))?.includes('Claude') && (await textOf('composer-say')) === '不点名就发给 Claude');
  check('T364 顶栏 Codex「落后 13 轮」', (await textOf('who-lag-p2')) === `落后 ${v.participants.find(x => x.id === 'p2').thread.lagRounds} 轮` && v.participants.find(x => x.id === 'p2').thread.lagRounds === 13);
  await shot('t361-1_原型05_落后13轮');
  await click('composer-target');
  await sleep(600);
  const targets = await js(`return [...document.querySelectorAll('[data-testid^="target-"]')].filter(e => e.getBoundingClientRect().width > 0 && e.getAttribute('data-testid') !== 'target-menu').map(e => e.innerText.trim());`);
  check('T361 发给选择器：全部 / Claude / Codex', targets.join('/') === '全部/Claude/Codex', targets.join('/'));
  await shot('t361-2_发给选择器');
  await click('target-all');
  check('T361 状态二：发给全部，「两家各自回答」', (await waitText('composer-say', /两家各自回答/, 8000)) === '两家各自回答');
  await shot('t361-3_发给全部');
  await click('composer-target'); await sleep(500); await click('target-p1');
  await waitText('composer-say', /不点名就发给 Claude/, 8000);
  await click('ask-p2');
  check('T361 状态三：问问 Codex —— 只这一条，下一条自动回到 Claude', (await waitText('composer-say', /只这一条/, 5000)) === '只这一条，下一条自动回到 Claude' && (await textOf('composer-target'))?.includes('Codex'));
  v = await viewOf('room-test-09-b');
  const bar = v.sendBars.consult.p2;
  const stripText = await textOf('fill-strip-text');
  const approx = n => (n >= 10000 ? `约 ${(Math.round(n / 1000) / 10).toFixed(1)} 万字` : `约 ${(Math.round(n / 100) * 100).toLocaleString('en-US')} 字`);
  check('T362 补齐条：Codex 还没看过 13 轮，字数与视图一致', stripText === `Codex 还没看过 ${bar.rounds} 轮（${approx(bar.chars)}）`, `${stripText} · 视图 ${bar.rounds} 轮 ${bar.chars} 字`);
  check('T362 默认「补齐背景」', (await attr('fill-seg-fill', 'aria-checked')) === 'true' && (await textOf('fill-strip-ex')) === `把这 ${bar.rounds} 轮原文一次补给它，它就能接着讨论。`);
  await fill('composer-input', '你觉得 Claude 这套断点续传方案，最大的漏洞在哪？');
  await sleep(400);
  await shot('t362-1_原型06_问问Codex补齐背景');
  await click('composer-preview');
  check('T365 预览按 R231 分组：它没看过的对话 + 你的问题', await waitVis('preview-group-fill', 8000) && await tid('preview-group-host'));
  const p = await rpc(raw, 'room.preview', { kind: 'ask', roomId: views.get('room-test-09-b'), to: ['p2'], text: '你觉得 Claude 这套断点续传方案，最大的漏洞在哪？', mode: 'auto', fill: 'fill', consult: true, quote_seqs: [], mentions: [] });
  const g = p.packages[0].groups.find(x => x.key === 'fill');
  check('T365 预览分组的轮数与字数与构造的包一致', (await textOf('preview-group-fill-size'))?.startsWith(`${g.rounds} 轮 · ${g.chars.toLocaleString('en-US')} 字`) && p.packages[0].groups.reduce((n, x) => n + x.chars, 0) + (p.packages[0].groups.length - 1) * 2 + '【主持人】'.length === p.packages[0].chars, `${await textOf('preview-group-fill-size')} · 包 ${p.packages[0].chars} 字`);
  await shot('t365-1_原型07_预览Codex会收到什么');
  await click('preview-close'); await sleep(500);
  await click('fill-seg-blind');
  check('T362 切到「只问这一句」后说明文字变', (await waitText('fill-strip-ex', /独立意见/, 5000)) === '它只看到你这句话，给的是没受 Claude 影响的独立意见。');
  await shot('t362-2_原型10_只问这一句');
  await fill('composer-input', '');
  await click('composer-target'); await sleep(500); await click('target-p1');
  check('T361 选择器选回 Claude，「问问」这一条取消', (await waitText('composer-say', /不点名就发给 Claude/, 5000)) === '不点名就发给 Claude' && !(await tid('fill-strip')));

  // ---------------- T363 (R252, R234; 原型 9)
  await openRoom('room-test-09-c');
  check('T363 附带条：附带什么、多少字、×', /^附带：你问 Codex 的问题和它的回答 · \d+ 字$/.test((await textOf('attach-strip-text')) ?? '') && await tid('attach-drop'), await textOf('attach-strip-text'));
  check('T364 请教之后：Codex 已读虚线在最后，顶栏不再落后', await tid('readline-p2') && !(await tid('who-lag-p2')));
  await shot('t363-1_原型09_附带条与已读虚线');
  const before = (await records('room-test-09-c')).filter(e => e.event === 'entries_withheld').length;
  await click('attach-drop');
  check('T363 点 × 后附带条消失', await waitGone('attach-strip', 8000));
  const withheld = (await records('room-test-09-c')).filter(e => e.event === 'entries_withheld');
  check('T363 记录里有 entries_withheld（Claude，请教的问答两条）', withheld.length === before + 1 && withheld.at(-1).participant_id === 'p1' && withheld.at(-1).seqs.length === 2, JSON.stringify(withheld.at(-1)?.seqs));
  await ui('reload'); await sleep(2500);
  await openRoom('room-test-09-c');
  check('T363 重新打开后附带条不再出现', !(await tid('attach-strip')));
  await shot('t363-2_点x之后');

  // ---------------- 原型 11: 独立意见
  await openRoom('room-test-09-d');
  check('R251 标签：请教 · 只问这一句 / 独立意见 · 没看过讨论', (await js(`return [...document.querySelectorAll('[data-testid^="host-tag-"],[data-testid^="reply-tag-"]')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.innerText.trim()).join('|');`)).includes('请教 · 只问这一句|独立意见 · 没看过讨论'));
  check('原型 11：附带条写「和它的独立意见」', /和它的独立意见/.test((await textOf('attach-strip-text')) ?? ''));
  await shot('t360-4_原型11_独立意见');

  // ---------------- T364 换主线 (原型 13) + 原生回合 (原型 15) + T367 资料 (原型 17)
  await openRoom('room-test-09-e');
  v = await viewOf('room-test-09-e');
  check('R251 原生回合：主持人的话与回答都标「在原生会话里」', (await js(`return [...document.querySelectorAll('[data-testid^="native-"]')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.innerText).join('');`)).split('在原生会话里').length - 1 >= 2);
  check('R251 请教消息浅蓝底、下一条写「附带了你问 Codex 的问答」', await js(`return [...document.querySelectorAll('[data-testid^="host-attach-"]')].some(e => e.innerText.includes('附带了你问 Codex 的问答'));`));
  await shot('t364-1_原型15_原生会话回合');
  await click('room-drawer'); await sleep(600); await click('drawer-tab-participants');
  const p1lines = [await textOf('drawer-seen-p1'), await textOf('drawer-intro-p1'), await textOf('drawer-ctx-p1')];
  const p2lines = [await textOf('drawer-seen-p2'), await textOf('drawer-intro-p2'), await textOf('drawer-ctx-p2')];
  check('T367 Claude：看到了最新 / 开场信息已给 / 上下文已用 31%（31 万 / 100 万）', p1lines[0] === '看到了最新' && p1lines[1]?.startsWith('开场信息已给') && p1lines[2] === '上下文已用 31%（31 万 / 100 万）', p1lines.join(' | '));
  const lag2 = v.participants.find(x => x.id === 'p2').thread;
  check('T367 Codex：落后 N 轮（其中原生会话的轮数）与视图一致', p2lines[0] === `落后 ${lag2.lagRounds} 轮（有 ${lag2.nativeLagRounds} 轮是原生会话里的）` && /^上下文已用 \d+%（/.test(p2lines[2] ?? ''), p2lines.join(' | '));
  check('T367 记录员没用上时写「记录员这次还没用上」（原型 17）', (await textOf('drawer-recorder-idle'))?.startsWith('记录员这次还没用上：'), await textOf('drawer-recorder-idle'));
  await shot('t367-1_原型17_资料参与者');
  await click('drawer-close'); await sleep(500);
  await click('who-p2'); await sleep(600); await click('menu-main');
  check('T364 换主线：顶栏「当前」到 Codex', await waitVis('who-now-p2', 8000));
  check('T364 换主线后：Claude 的已读虚线出现在最后，Codex 的消失', await waitVis('readline-p1', 8000) && !(await tid('readline-p2')));
  v = await viewOf('room-test-09-e');
  check('T362 换主线后 Codex 落后，发第一条时出补齐条（原型 13）', await waitVis('fill-strip', 5000) && (await textOf('fill-strip-text'))?.startsWith(`Codex 还没看过 ${v.sendBars.main.rounds} 轮`), await textOf('fill-strip-text'));
  await shot('t364-2_原型13_换主线到Codex');

  // ---------------- T366 (R253; 原型 16)
  await openRoom('room-test-09-f');
  const f = await viewOf('room-test-09-f');
  const banner = f.banners.find(b => b.actions.some(a => a.id === 'context_swap_now'));
  check('T366 提醒条：Claude 的上下文已用 60%（60 万 / 100 万）', banner && await tid(`banner-${banner.key}`) && (await textOf(`banner-${banner.key}`))?.includes('Claude 的上下文已用 60%（60 万 / 100 万）'));
  check('T366 两个按钮：先继续聊 / 换新会话，用摘要接上', (await textOf('banner-action-context_swap_defer')) === '先继续聊' && (await textOf('banner-action-context_swap_now')) === '换新会话，用摘要接上');
  await shot('t366-1_原型16_换会话提醒');
  await click('banner-action-context_swap_defer');
  check('T366 先继续聊：提醒条消失，时间线写一行', await waitGone(`banner-${banner.key}`, 8000) && await waitText('timeline', /你让 Claude 先继续聊/, 8000).then(t => /你让 Claude 先继续聊/.test(t)));
  check('T366 先继续聊：记录里 stop_cleared(context_swap_defer)', (await records('room-test-09-f')).some(e => e.event === 'stop_cleared' && e.action === 'context_swap_defer'));
  await shot('t366-2_先继续聊之后');
  await openRoom('room-test-09-g');
  const g2 = await viewOf('room-test-09-g');
  const banner2 = g2.banners.find(b => b.actions.some(a => a.id === 'context_swap_now'));
  await click('banner-action-context_swap_now');
  check('T366 换新会话：提醒条换成进行中「Claude 正在换新会话 · 正在写摘要」', await waitVis('swap-progress-p1', 8000) && /正在写摘要/.test((await textOf('swap-progress-p1')) ?? '') && !(await tid(`banner-${banner2.key}`)));
  check('T373 进行中：输入框对 Claude 不能发送并写原因', /正在换新会话/.test((await textOf('composer-hint')) ?? '') && (await attr('composer-send', 'aria-disabled')) === 'true', await textOf('composer-hint'));
  await shot('t366-3_换新会话进行中_正在写摘要');
} finally {
  await raw.close();
}
process.exit(summary() ? 1 : 0);
