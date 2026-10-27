#!/usr/bin/env node
// Remove only room-test rooms made by the live/UI suites. Files go to the Windows Recycle Bin;
// non-test rooms, sessions and projects are never touched.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { connect, PASEO_HOME, rpc, sleep } from '../../tools/lib.mjs';
import { act, paseo, paseoJson, TEST_MARK, TEST_ROOT, view } from './live-lib.mjs';

const dataHome = path.join(PASEO_HOME, 'discussion-room');
const recordsRoot = path.resolve(dataHome, 'records');
const roomDataRoot = path.resolve(dataHome);

function inside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function recycle(target) {
  if (!fs.existsSync(target)) return false;
  const env = { ...process.env, ROOM_TEST_RECYCLE_TARGET: path.resolve(target) };
  const script = [
    '$target=$env:ROOM_TEST_RECYCLE_TARGET',
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    "if (Test-Path -LiteralPath $target -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($target, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($target, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
  ].join('; ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { env, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || fs.existsSync(target)) throw new Error(`移到回收站失败：${target}（exit ${r.status}）`);
  return true;
}

const raw = await connect('room-test-cleanup');
const selected = [];
try {
  const listed = await rpc(raw, 'room.list', {});
  for (const item of listed.rooms ?? []) {
    if (!String(item.shortName ?? '').includes(TEST_MARK)) continue;
    let v = await view(raw, item.roomId);
    if (!v.closed) {
      await act(raw, item.roomId, 'abandon').catch(() => null);
      for (let n = 0; n < 30 && !v.closed; n++) { await sleep(1000); v = await view(raw, item.roomId); }
    }
    selected.push({ roomId: item.roomId, shortName: item.shortName, recordDir: v.recordDir });
  }
  const newRoomDraft = await rpc(raw, 'room.draft.get', { name: 'new-room' });
  await rpc(raw, 'room.draft.put', { name: 'new-room', data: {}, baseVersion: newRoomDraft.version });
  await rpc(raw, 'room.draft.put', { name: 'screen', data: { kind: 'list' } });
} finally {
  await raw.close();
}

const testAgents = paseoJson(['ls', '-a', '-g']).filter(a => String(a.name ?? '').includes(TEST_MARK));
const projects = paseoJson(['project', 'ls']).filter(p => inside(TEST_ROOT, p.path));
const fileTargets = [];
for (const room of selected) {
  const recordDir = path.resolve(room.recordDir);
  if (!inside(TEST_ROOT, recordDir)) fileTargets.push(recordDir);
  fileTargets.push(path.join(dataHome, 'rooms', `${room.roomId}.json`), path.join(dataHome, 'drafts', `${room.roomId}.json`), path.join(dataHome, 'drafts', `${room.roomId}.json.ver`));
}
if (fs.existsSync(TEST_ROOT)) fileTargets.push(TEST_ROOT);
console.log(`清理清单：会话 ${testAgents.length} 个，项目登记 ${projects.length} 个，房间 ${selected.length} 个，文件/目录 ${fileTargets.filter(x => fs.existsSync(x)).length} 个`);
console.log(JSON.stringify({
  sessions: testAgents.map(a => ({ id: a.id, name: a.name })),
  projects: projects.map(p => ({ id: p.projectId, path: p.path })),
  rooms: selected.map(r => ({ id: r.roomId, name: r.shortName })),
  files: fileTargets.filter(x => fs.existsSync(x)),
}, null, 2));
for (const agent of testAgents) paseo(['delete', agent.id]);

for (const project of projects) paseo(['project', 'delete', project.projectId]);

const archive = path.join(dataHome, 'archive.json');
if (fs.existsSync(archive)) {
  const current = JSON.parse(fs.readFileSync(archive, 'utf8'));
  for (const room of selected) delete current[room.roomId];
  const tmp = `${archive}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
  fs.renameSync(tmp, archive);
}

let recycled = 0;
for (const room of selected) {
  const recordDir = path.resolve(room.recordDir);
  const allowedRecord = inside(TEST_ROOT, recordDir) || (inside(recordsRoot, recordDir) && path.basename(recordDir).includes(TEST_MARK));
  if (!allowedRecord) throw new Error(`拒绝清理测试范围外的记录：${recordDir}`);
  if (!inside(TEST_ROOT, recordDir) && recycle(recordDir)) recycled++;
  for (const file of [path.join(dataHome, 'rooms', `${room.roomId}.json`), path.join(dataHome, 'drafts', `${room.roomId}.json`), path.join(dataHome, 'drafts', `${room.roomId}.json.ver`)]) {
    if (!inside(roomDataRoot, file)) throw new Error(`拒绝清理插件数据目录外的文件：${file}`);
    if (recycle(file)) recycled++;
  }
}
if (fs.existsSync(TEST_ROOT) && recycle(TEST_ROOT)) recycled++;

const reload = paseo(['plugin', 'reload', 'discussion-room']);
if (reload.code !== 0) throw new Error(`插件 reload 失败（exit ${reload.code}）`);
const leftAgents = paseoJson(['ls', '-a', '-g']).filter(a => String(a.name ?? '').includes(TEST_MARK));
const leftProjects = paseoJson(['project', 'ls']).filter(p => inside(TEST_ROOT, p.path));
const healthRaw = await connect('room-test-cleanup-check');
let health;
try { health = await rpc(healthRaw, 'room.health', {}); } finally { await healthRaw.close(); }
console.log(JSON.stringify({ rooms: selected.length, sessionsDeleted: testAgents.length, projectsDeleted: projects.length, recycled, leftAgents: leftAgents.length, leftProjects: leftProjects.length, roomsAfterReload: health.rooms, loadErrors: health.roomLoadErrors.length }));
if (leftAgents.length || leftProjects.length || health.roomLoadErrors.length) process.exitCode = 1;
