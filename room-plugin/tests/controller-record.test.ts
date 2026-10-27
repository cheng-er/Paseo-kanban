import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent, type EventDraft, type RoomEvent } from '../shared/core/record.ts';
import { foldEvents } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { defaultControllerRules } from '../shared/core/controller.ts';

function fixture() {
  const events: RoomEvent[] = [];
  const push = (draft: EventDraft) => {
    const e = finalizeEvent(draft, '11111111-2222-4333-8444-555555555555', events.length + 1, '2026-10-03T00:00:00.000Z');
    events.push(e); return e;
  };
  push({ event: 'room_created', kind: 'controller', template: 'room', protocol: 'controller-1', template_version: 1, prompt_version: 1, short_name: '总控测试', project_dir: 'D:/main', record_dir: 'D:/records', participants: [], settings: { guards: { discussion_turn_ms: 1, sheet_turn_ms: 1, implement_turn_ms: 1, verify_turn_ms: 1, rework_limit: 2, token_budget: 1 }, rebuild_max_chars: 1, required_sheet_sections: [] }, plugin_version: '0.11.0' });
  push({ event: 'controller_bound', agent_id: 'host', provider: 'claude', source: 'existing', workspace_id: 'main', system_prompt: false });
  push({ event: 'rules_changed', rules: defaultControllerRules(), changes: ['初始规则表'] });
  const line = () => push({ event: 'line_created', line_id: 'L1', n: 1, title: '实现', workdir: 'D:/copy', tier: '标准' });
  const round = (n = 1) => push({ event: 'round_planned', line_id: 'L1', round: n, role: 'implementation', config: defaultControllerRules().tiers[1], brief: 'D:/brief.md', text: '任务', create_key: `create-${n}`, message_id: `message-${n}`, main_digest: null, new_session: true });
  return { events, push, line, round };
}

test('T511: controller records fold, validate and regenerate without a discussion recorder', () => {
  const f = fixture(); f.line(); f.round();
  f.push({ event: 'round_workspace', line_id: 'L1', round: 1, workspace_id: 'owned', owned: true });
  f.push({ event: 'round_started', line_id: 'L1', round: 1, agent_id: 'worker', epoch: 'boot-1' });
  f.push({ event: 'notice_queued', notice_id: 'L1-1', message_id: 'notice-1', line_id: 'L1', round: 1, kind: 'result', text: '核对事实' });
  f.push({ event: 'notice_delivered', notice_id: 'L1-1', agent_id: 'host' });
  f.push({ event: 'processes_found', line_id: 'L1', round: 1, processes: [{ pid: 42, created_at: '2026-10-03T00:00:00Z', command_hash: 'hash', summary: 'node task', elapsed_ms: 1000 }] });
  f.push({ event: 'processes_killed', line_id: 'L1', round: 1, pids: [42], failed: [] });
  assert.deepEqual(validateEvents(f.events), []);
  const c = foldEvents(f.events).controller!;
  assert.equal(c.agentId, 'host'); assert.equal(c.lines[0].rounds[0].agentId, 'worker');
  assert.equal(c.notices[0].status, 'delivered'); assert.equal(c.lines[0].rounds[0].processes.length, 0);
  assert.match(renderRoomMarkdown(f.events), /总控测试/);
  assert.match(renderRoomMarkdown(f.events), /核对事实/);
});

test('T511: duplicate lines and non-increasing rounds are rejected', () => {
  const f = fixture(); f.line(); f.line(); f.round(); f.round();
  const errors = validateEvents(f.events).map(e => e.message).join('\n');
  assert.match(errors, /线号.*重复/); assert.match(errors, /轮次.*递增/);
});

test('T511: unqueued delivery and killing an unlisted or changed PID are rejected', () => {
  const f = fixture(); f.line(); f.round();
  f.push({ event: 'notice_delivered', notice_id: 'missing', agent_id: 'host' });
  f.push({ event: 'processes_killed', line_id: 'L1', round: 1, pids: [99], failed: [] });
  const errors = validateEvents(f.events).map(e => e.message).join('\n');
  assert.match(errors, /通知.*排队/); assert.match(errors, /PID.*列出/);
});
