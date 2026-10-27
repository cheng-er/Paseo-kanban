// One-off host decision for a live test: approve (or reject) a single pending permission
// by permission id, after printing exactly what it asks for. The plugin never answers a
// permission; in a live test the host does, and every decision is logged (like host-answer.mjs).
//
//   node tests/live/approve-one.mjs --id <permissionId> [--action approve_once] [--log file]
import fs from 'node:fs';
import { connect } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

const args = process.argv.slice(2);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const id = value('--id', null);
const action = value('--action', 'approve_once');
const logFile = value('--log', null);
if (!id) throw new Error('需要 --id <permissionId>');

const raw = await connect();
const api = createPaseoApi(raw);
const page = await api.agents.list({ page: { limit: 200 } });
for (const row of page.entries ?? []) {
  const entry = row.agent ?? row;
  const title = String(entry.title ?? '');
  for (const p of entry.pendingPermissions ?? []) {
    if (p.id !== id) continue;
    if (!title.includes('room-test')) throw new Error(`拒绝操作非测试会话：${title}`);
    const line = `${new Date().toISOString()} ${action} ${title} · ${p.title ?? p.name} · ${String(p.detail?.output ?? '').slice(0, 200)}`;
    const allow = action !== 'reject';
    await api.agents.ref(entry.id).respondToPermission({ requestId: p.id, response: { behavior: allow ? 'allow' : 'deny', selectedActionId: action, ...(allow ? {} : { message: 'room-test host: declined' }) } });
    console.log(line);
    if (logFile) fs.appendFileSync(logFile, line + '\n');
    process.exit(0);
  }
}
throw new Error(`没有找到待回答的权限 ${id}`);
