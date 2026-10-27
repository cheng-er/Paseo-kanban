#!/usr/bin/env node
// 0.3 checkpoint one: T48 keeps skip-user-instructions across a daemon restart.
// Sessions and project files are confined to D:\work\_room-test; output contains counts only.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  act, check, cleanupRoom, connect, createPaseoApi, events, hostStandIn, mustAct, paseo, paseoAsync, PASEO_HOME, reconnect,
  requestId, roomIdle, roomSessions, rpc, runningOthers, summary, TEST_ROOT, view, waitFor,
} from './live-lib.mjs';

const which = process.argv[2];
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);

async function keepUserConfig() {
  const name = `room-test-k1-${stamp.slice(4)}`;
  const dir = path.join(TEST_ROOT, `k1-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  let raw = await connect('room-test-live-k1');
  let api = createPaseoApi(raw);
  let roomId = null;
  let sessions = [];
  let stopHost = hostStandIn(api, () => sessions);
  try {
    const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
      template: 'room', shortName: name, projectDir: dir,
      participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
    } });
    if (!check('T48 建房', created.ok, created.error ?? '')) return;
    roomId = created.roomId;
    await mustAct(raw, roomId, 'start', { text: '只回答好。', to: ['p1'] });
    let v = await waitFor(raw, roomId, '首轮回答', x => roomIdle(x), 600_000);
    sessions = roomSessions(v);
    const oldAgent = v.participants.find(p => p.id === 'p1')?.agentId;
    let ev = events(v.recordDir);
    const firstCreated = ev.find(e => e.event === 'participant_created' && e.participant_id === 'p1');
    check('T48 首个 Claude 会话带不加载开关', firstCreated?.user_config?.skip_user_instructions === true);

    const others = runningOthers();
    if (!check('T48 重启前没有非测试会话在运行', others.length === 0, `${others.length} 个`)) return;
    await stopHost();
    await raw.close();
    const restarted = await paseoAsync(['restart']);
    check('T48 paseo restart', restarted.code === 0, `exit ${restarted.code}`);
    raw = await reconnect('room-test-live-k1');
    api = createPaseoApi(raw);
    stopHost = hostStandIn(api, () => sessions);
    await waitFor(raw, roomId, 'Claude 会话关闭已被记录', x => ['closed', 'closed_rebuild'].includes(x.participants.find(p => p.id === 'p1')?.status), 180_000);

    await mustAct(raw, roomId, 'say', { to: ['p1'], text: '只回答好。', mode: 'none' });
    v = await waitFor(raw, roomId, '重启后回答', x => roomIdle(x), 600_000);
    sessions = roomSessions(v);
    ev = events(v.recordDir);
    const createdAgain = ev.filter(e => e.event === 'participant_created' && e.participant_id === 'p1').at(-1);
    const rebuilt = ev.filter(e => e.event === 'participant_rebuilt' && e.participant_id === 'p1').at(-1);
    const say = ev.filter(e => e.event === 'dispatch_queued' && e.participant_id === 'p1' && e.kind === 'say').at(-1);
    const answer = say ? ev.find(e => e.event === 'turn_completed' && e.messageId === say.messageId) : null;
    const aimemoryReads = answer?.tools?.files?.filter(file => /^D:[\\/]Obsidian[\\/]AIMemory(?:[\\/]|$)/i.test(file)).length ?? 0;
    check('T48 守护进程重启后换成新会话', Boolean(oldAgent) && createdAgain?.agent_id !== oldAgent && rebuilt?.new_agent_id === createdAgain?.agent_id);
    check('T48 新会话仍带开关并记 keep_user_config', createdAgain?.user_config?.skip_user_instructions === true && rebuilt?.reason === 'keep_user_config');
    check('T48 先重建前情再发本次问题', Boolean(rebuilt && say) && rebuilt.seq < say.seq && ev.some(e => e.event === 'dispatch_queued' && e.kind === 'rebuild' && e.seq > rebuilt.seq && e.seq < say.seq));
    check('T48 第二轮正常完成', Boolean(answer));
    check('T48 这一轮未读 AIMemory', aimemoryReads === 0, `${aimemoryReads} 次`);
  } catch (error) {
    check('T48 流程', false, error instanceof Error ? error.message : String(error));
  } finally {
    await stopHost();
    if (roomId) await cleanupRoom(raw, roomId);
    await raw.close();
  }
}

const userConfig = path.join(PASEO_HOME, 'discussion-room', 'config.json');

function recycleFile(file) {
  const env = { ...process.env, ROOM_TEST_RECYCLE_TARGET: file };
  const script = "$target=$env:ROOM_TEST_RECYCLE_TARGET; Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($target, 'OnlyErrorDialogs', 'SendToRecycleBin')";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { env, windowsHide: true, encoding: 'utf8' });
  if (r.status !== 0 || fs.existsSync(file)) throw new Error(`测试配置移到回收站失败（exit ${r.status}）`);
}

async function exportFault() {
  if (fs.existsSync(userConfig)) throw new Error(`不覆盖已有用户配置：${userConfig}`);
  fs.mkdirSync(path.dirname(userConfig), { recursive: true });
  const temp = `${userConfig}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ debug: { conclusionExportFault: 'unwritable' } }, null, 2));
  fs.renameSync(temp, userConfig);
  const reload = paseo(['plugin', 'reload', 'discussion-room']);
  if (!check('T51 故障开关配置后 reload', reload.code === 0, `exit ${reload.code}`)) return;

  const name = `room-test-e1-${stamp.slice(4)}`;
  const dir = path.join(TEST_ROOT, `e1-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const raw = await connect('room-test-live-e1');
  const api = createPaseoApi(raw);
  let roomId = null;
  let sessions = [];
  const stopHost = hostStandIn(api, () => sessions);
  try {
    const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
      template: 'room', shortName: name, projectDir: dir,
      participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
    } });
    if (!check('T51 建导出失败房间', created.ok, created.error ?? '')) return;
    roomId = created.roomId;
    await mustAct(raw, roomId, 'start', { text: '只回答好。', to: ['p1'] });
    let v = await waitFor(raw, roomId, '回答', x => roomIdle(x), 600_000);
    sessions = roomSessions(v);
    await mustAct(raw, roomId, 'finish', { note: '结束', final_summary: false });
    v = await waitFor(raw, roomId, '关闭', x => Boolean(x.closed), 120_000);
    const retry = v.actions?.find(a => a.id === 'export_conclusion');
    check('T51 导出失败不阻止房间关闭', Boolean(v.closed) && v.conclusionExport?.ok === false);
    check('T51 失败横幅和重试动作可用', v.banners.some(b => b.key === 'conclusion-export-failed') && retry?.enabled === true);
    console.log(`ROOM ${name}`);
  } finally {
    await stopHost();
    if (roomId) await cleanupRoom(raw, roomId);
    await raw.close();
  }
}

async function retryExport(name) {
  if (!fs.existsSync(userConfig)) throw new Error('没有 T51 故障开关配置');
  recycleFile(userConfig);
  const reload = paseo(['plugin', 'reload', 'discussion-room']);
  if (!check('T51 清除故障开关后 reload', reload.code === 0, `exit ${reload.code}`)) return;
  const raw = await connect('room-test-live-e1-retry');
  try {
    const listed = await rpc(raw, 'room.list', {});
    const room = listed.rooms.find(r => r.shortName === name);
    if (!check('T51 找到待重试的已结束房间', Boolean(room))) return;
    const done = await act(raw, room.roomId, 'export_conclusion');
    const v = await view(raw, room.roomId);
    const ev = events(v.recordDir);
    check('T51 重试后导出成功且按钮消失', done.ok && v.conclusionExport?.ok === true && !v.actions?.find(a => a.id === 'export_conclusion')?.enabled);
    check('T51 失败与成功事件依次追加', ev.some(e => e.event === 'conclusion_export_failed') && ev.at(-1)?.event === 'conclusion_exported');
  } finally { await raw.close(); }
}

if (which === 'k1') await keepUserConfig();
else if (which === 'e1') await exportFault();
else if (which === 'e1-retry' && process.argv[3]) await retryExport(process.argv[3]);
else { console.error('用法：node tests/live/cp3-live.mjs k1|e1|e1-retry <room>'); process.exit(2); }
process.exitCode = summary() ? 1 : 0;
