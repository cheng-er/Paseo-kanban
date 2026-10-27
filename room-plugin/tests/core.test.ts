import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parseYaml, splitFrontMatter } from '../shared/core/yaml.ts';
import { capabilityFor, defaultParticipantEntries, defaultRecorderEntry, loadCapabilities, loadSheetSections, loadTemplate, WRITE_LABEL } from '../shared/core/templates.ts';
import { declaredSheetVersion, extractBlock, missingSections } from '../shared/core/parse.ts';
import { renderPrompt } from '../shared/core/pack.ts';
import { finalizeEvent, messageIdFor, type EventDraft, type RoomEvent } from '../shared/core/record.ts';
import { foldEvents, clocks, currentDispatch } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { diffCodeStates } from '../shared/core/codestate.ts';
import { participantStatus } from '../shared/core/flow.ts';
import { REBUILD_HEAD, REBUILD_TAIL, SUMMARY_FAILURE_LABEL } from '../shared/core/context.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const roles = fs.readdirSync(path.join(ROOT, 'templates/roles')).map(f => f.replace(/\.md$/, ''));

test('the shipped templates, capability table and sheet sections load', () => {
  const r = loadTemplate('room', read('templates/room.md'), roles);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  const caps = loadCapabilities(read('data/capabilities.json'));
  assert.equal(caps.ok, true);
  assert.deepEqual(loadSheetSections(read('templates/sheet.md')), ['目标', '约束', '已选方案', '关键选择理由', '被排除的方案及原因', '验收标准', '需要重新请示的条件']);
});

test('R1 capability labels come from the table; R15 the recorder default is the flagged entry, else the first unused provider', () => {
  const caps = loadCapabilities(read('data/capabilities.json'));
  assert.ok(caps.ok);
  const labels = [['claude', 'plan'], ['codex', 'auto'], ['kimi', 'plan'], ['grok', null]].map(([p, m]) => WRITE_LABEL[capabilityFor(caps.table, p!, m).write]);
  assert.deepEqual(labels, ['只读', '可直接写工作区', '只读', '可直接写工作区']);
  assert.equal(capabilityFor(caps.table, 'kimi', 'plan').resume, 'rebuild');
  assert.equal(caps.table.userConfig.claude.nativeResumeKeepsEnv, false);
  assert.equal(capabilityFor(caps.table, 'gemini', null).write, 'unknown');
  const three = [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'kimi' }];
  assert.deepEqual(defaultRecorderEntry(caps.table, three), { provider: 'claude', mode: 'plan' });
  for (const e of caps.table.entries) e.defaultFor = e.defaultFor.filter(d => d !== 'recorder');
  assert.deepEqual(defaultRecorderEntry(caps.table, three), { provider: 'grok', mode: null });
  assert.equal(defaultRecorderEntry(caps.table, [...three, { provider: 'grok' }]).provider, 'claude');
  const fresh = loadCapabilities(read('data/capabilities.json'));
  assert.ok(fresh.ok);
  // E2: the recorder sentence is its own field, so the recorder row shows only that one sentence.
  assert.match(capabilityFor(fresh.table, 'codex', 'auto').recorderNote ?? '', /不建议作记录员/);
  assert.match(capabilityFor(fresh.table, 'grok', null).recorderNote ?? '', /不建议作记录员/);
  assert.match(capabilityFor(fresh.table, 'claude', 'plan').recorderNote ?? '', /偶有隐含推断/);
  assert.ok(fresh.table.entries.every(e => !/记录员/.test(e.note ?? '')), 'note 里不再写记录员');
});

test('T309 R205 the default participants only take non-ACP entries', () => {
  const caps = loadCapabilities(read('data/capabilities.json'));
  assert.ok(caps.ok);
  const dflt = defaultParticipantEntries(caps.table).map(e => `${e.provider}/${e.mode ?? ''}`);
  assert.deepEqual(dflt, ['claude/plan', 'codex/auto'], 'kimi/plan 是 ACP，不再进默认选中');
  assert.ok(caps.table.entries.some(e => e.defaultFor.includes('discussion') && caps.table.providers[e.provider]?.acp === true), 'ACP 条目仍可手动勾选');
});

test('T53 R59/R60 the four providers expose the ruled user-config capability and one shared notice', () => {
  const loaded = loadCapabilities(read('data/capabilities.json'));
  assert.ok(loaded.ok);
  const c = loaded.table.userConfig;
  assert.deepEqual(c.claude, {
    env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' }, defaultSkip: true, canSkip: true, nativeResumeKeepsEnv: false,
    notice: '新会话已关闭用户级说明；守护进程重启后由讨论室重建新会话保持关闭',
  });
  assert.deepEqual(c.grok, {
    // 0.9 (R243): Paseo 0.9.1 retrieves every provider without env — Grok is marked false too.
    env: { GROK_CLAUDE_AGENTS_ENABLED: '0' }, defaultSkip: true, canSkip: false, nativeResumeKeepsEnv: false,
    note: '关闭 Claude 兼容说明；原生 ~/.grok/AGENTS.md 若存在仍会加载',
    notice: '会加载 ~/.grok/AGENTS.md（若存在）；Claude 兼容说明已关闭',
  });
  assert.deepEqual(c.codex, {
    env: {}, defaultSkip: false, canSkip: false, nativeResumeKeepsEnv: true,
    notice: '会加载你的用户级说明（~/.codex/AGENTS.md）',
  });
  assert.deepEqual(c.kimi, {
    env: {}, defaultSkip: false, canSkip: false, nativeResumeKeepsEnv: true,
    notice: '会加载你的用户级说明（若 ~/.kimi-code/AGENTS.md 或 ~/.agents/AGENTS.md 存在）',
  });
});

test('template validation refuses configuration errors with a reason; the discussion template is gone', () => {
  const good = read('templates/room.md');
  const r1 = loadTemplate('room', good.replace('action: converse', 'action: vote'), roles);
  assert.equal(r1.ok, false);
  assert.match(r1.ok ? '' : r1.error, /动作「vote」未知/);
  assert.match((loadTemplate('room', good.replace('prompt: talker', 'prompt: nobody'), roles) as { error: string }).error, /nobody/);
  assert.equal(loadTemplate('room', 'no front matter', roles).ok, false);
  assert.match((loadTemplate('discussion', good.replace('id: room', 'id: discussion'), roles) as { error: string }).error, /未知模板「discussion」/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'templates', 'discussion.md')));
  for (const gone of ['discussant', 'critic', 'summarizer', 'followup']) assert.ok(!roles.includes(gone), gone);
});

test('yaml subset: nested lists of maps, inline lists, comments', () => {
  const parts = splitFrontMatter('---\na: 1\nlist:\n  - id: x\n    n: [1, 2]\n  - id: y # comment\nflag: true\n---\nbody');
  assert.ok(parts);
  assert.deepEqual(parseYaml(parts.head), { a: 1, list: [{ id: 'x', n: [1, 2] }, { id: 'y' }], flag: true });
  assert.equal(parts.body, 'body');
});

test('R10 blocks, required sections and declared sheet version', () => {
  const reply = '前言\n<<<任务单>>>\n## 目标\nx\n## 约束\ny\n<<<任务单结束>>>\n后记';
  const block = extractBlock(reply, '任务单');
  assert.equal(block, '## 目标\nx\n## 约束\ny\n');
  assert.equal(extractBlock('<<<任务单>>>\n没有结束', '任务单'), null);
  assert.deepEqual(missingSections(block!, ['目标', '约束', '被排除的方案及原因']), ['被排除的方案及原因']);
  assert.equal(declaredSheetVersion('任务单版本：v3\n## 改动'), 3);
  assert.equal(declaredSheetVersion('没写'), null);
  assert.equal(renderPrompt('A {{x}} {{y}}', { x: '1' }), 'A 1 {{y}}');
});

function events(drafts: EventDraft[]): RoomEvent[] {
  const t0 = Date.parse('2026-09-13T00:00:00Z');
  return drafts.map((d, i) => finalizeEvent(d, '11111111-2222-3333-4444-555555555555', i + 1, new Date(t0 + i * 1000).toISOString()));
}

// Exactly what 0.1 wrote for a room (template set per test). Old records are read only in 0.2.
const created = (template: 'discussion' | 'implementation' = 'discussion'): EventDraft => ({
  event: 'room_created', template, template_version: 1, prompt_version: 1, short_name: 'room-test-core', project_dir: 'D:\\p', record_dir: 'D:\\p\\r', plugin_version: '0.1.0',
  participants: ['p1', 'p2'].map(id => ({ participant_id: id, provider: id === 'p1' ? 'claude' : 'kimi', model: null, mode: 'plan', role: null, label: id === 'p1' ? 'Claude' : 'Kimi', write: 'readonly' as const, resume: id === 'p1' ? 'native' as const : 'rebuild' as const, env: {} })),
  settings: { critique: true, guards: { discussion_turn_ms: 600000, sheet_turn_ms: 1, implement_turn_ms: 1, verify_turn_ms: 1, discussion_rounds: 3, rework_limit: 2, token_budget: 600000 }, rebuild_max_chars: 60000, required_sheet_sections: [] },
});

test('R3 implementation is no longer a template of its own: the file is gone and the id is refused', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'templates/implementation.md')), false);
  const old = ['---', 'id: implementation', 'version: 1', 'name: 实施', 'stages:', '  - id: brief', '    name: 需求', '    action: host_input', '    stop: host', '---', ''].join('\n');
  const r = loadTemplate('implementation', old, roles);
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.error, /未知模板「implementation」/);
  // The three relay prompts stay, with the placeholders the relay fills.
  for (const role of ['designer', 'executor', 'verifier']) assert.ok(roles.includes(role), role);
});

test('R4 run clock excludes permission waiting', () => {
  const ev = events([
    created(), { event: 'stage_entered', stage: 'blind', reason: 't', stage_run_id: 'blind-1' },
    { event: 'dispatch_queued', participant_id: 'p1', messageId: messageIdFor('11111111', 3), kind: 'task', delivery: 'default', round: 1, counts_round: true, text: 'x', cc_seqs: [], provider: 'claude', model: null, mode: 'plan', template_version: 1, prompt_version: 1 },
    { event: 'dispatch_accepted', participant_id: 'p1', messageId: 'dr-11111111-3', delivery_state: 'accepted' },
    { event: 'permission_waiting', participant_id: 'p1', permission_id: 'a', name: 'Write', kind: 'tool', title: null },
    { event: 'permission_resolved', participant_id: 'p1', permission_id: 'a' },
  ]);
  const state = foldEvents(ev);
  const d = currentDispatch(state, 'p1')!;
  const c = clocks(d, ev.at(-1)!.ts);
  assert.equal(c.runMs, 1000); // accepted -> waiting
  assert.equal(c.waitMs, 1000); // waiting -> resolved
  assert.equal(participantStatus(state, state.participants[0], 'running'), 'running');
});

test('T1/R4 a 0.1 record still folds as an old record: no protocol, nothing mapped to the new events', () => {
  const state = foldEvents(events([created(), { event: 'stage_entered', stage: 'blind', reason: 't', stage_run_id: 'blind-1' }]));
  assert.equal(state.pluginVersion, '0.1.0');
  assert.equal(state.protocol, null);
  assert.equal(state.recorder, null);
  assert.deepEqual([state.batches.length, state.pins.length, state.summaries.length], [0, 0, 0]);
  for (const p of state.participants) {
    assert.equal(p.reopenedNatively, false);
    assert.equal(p.userConfig, null);
  }
  assert.deepEqual(validateEvents(events([created()])), []);
});

test('R46 (old 0.2 R17) rebuild packages forbid tools at both ends and ask only for 「已读」', () => {
  for (const end of [REBUILD_HEAD, REBUILD_TAIL]) {
    assert.match(end, /不要调用任何工具，不要读写文件，不要执行命令/);
    assert.match(end, /只回复「已读」/);
  }
  assert.match(REBUILD_TAIL, /下一条消息是当前任务/);
});

test('R20 validation catches gaps and orphan events; rendering is deterministic', () => {
  const ev = events([created(), { event: 'stage_entered', stage: 'blind', reason: 't', stage_run_id: 'blind-1' }]);
  assert.deepEqual(validateEvents(ev), []);
  const broken = [...ev, { ...ev[1], seq: 5 }];
  assert.ok(validateEvents(broken).some(i => /seq 不连续/.test(i.message)));
  const orphan = events([created(), { event: 'stage_entered', stage: 'blind', reason: 't', stage_run_id: 'blind-1' }, { event: 'dispatch_accepted', participant_id: 'p1', messageId: 'dr-x-9', delivery_state: 'accepted' }]);
  assert.ok(validateEvents(orphan).some(i => /之前没有 dispatch_queued/.test(i.message)));
  assert.equal(renderRoomMarkdown(ev), renderRoomMarkdown(JSON.parse(JSON.stringify(ev))));
});

test('R13 code state diff lists untracked additions', () => {
  const before = { kind: 'git' as const, head: 'a', porcelain: [], files: [] };
  const after = { kind: 'git' as const, head: 'a', porcelain: ['?? new.txt'], files: [{ path: 'new.txt', sha256: 'h' }] };
  assert.deepEqual(diffCodeStates(before, after).changes, [{ path: 'new.txt', change: 'added' }]);
});

test('E1 no user-facing text says 「seq」: client, view, flow strings and the recorder failure labels', () => {
  // String literals, template text parts and JSX text, read with the TypeScript parser; identifiers and
  // interpolated expressions (item.seq) are not text.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = [...fs.readdirSync(path.join(root, 'client')).map(f => path.join('client', f)), 'shared/core/view.ts', 'shared/core/flow.ts'];
  const hits: string[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      const text = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node) ? node.text : null;
      if (text !== null && /seq/i.test(text) && !/^(stop_seq|quote_seqs|reply_seq)$/.test(text)) hits.push(`${file}: ${text.slice(0, 60)}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(hits, []);
  for (const label of Object.values(SUMMARY_FAILURE_LABEL)) assert.doesNotMatch(label, /seq/i);
  assert.equal(SUMMARY_FAILURE_LABEL.bad_boundary, '摘要的截止位置已经不在一次提问的结尾');
});

test('T45 a participant_rebuilt line without reason still folds', () => {
  const ev = events([
    created(),
    { event: 'stage_entered', stage: 'blind', reason: 't', stage_run_id: 'blind-1' },
    { event: 'participant_rebuilt', participant_id: 'p1', old_agent_id: 'a', new_agent_id: 'b', messages: 1, omitted: 0, chars: 10 },
  ]);
  const state = foldEvents(ev);
  assert.equal(state.participants[0].sessionChangeReason, null);
  assert.equal(state.participants[0].rebuilt.length, 1);
  assert.deepEqual(validateEvents(ev), []);
});

test('R61 a participant rebuild starts a fresh cumulative-dispatch estimate', () => {
  const ev = events([
    created(),
    { event: 'participant_created', participant_id: 'p1', agent_id: 'old', provider: 'claude', model: null, mode: 'plan', title: 'room-test old' },
    { event: 'dispatch_queued', participant_id: 'p1', messageId: 'dr-old-3', kind: 'task', delivery: 'default', round: 1, counts_round: true, text: '1234567890', cc_seqs: [], provider: 'claude', model: null, mode: 'plan', template_version: 1, prompt_version: 1 },
    { event: 'dispatch_accepted', participant_id: 'p1', messageId: 'dr-old-3', delivery_state: 'accepted' },
    { event: 'turn_completed', participant_id: 'p1', messageId: 'dr-old-3', text: 'ok', tools: { count: 0, files: [] }, parse: { ok: true, fields: {} }, usage: { tokens: 1, source: 'reported' }, run_ms: 1, wait_ms: 0 },
    { event: 'participant_rebuilt', participant_id: 'p1', old_agent_id: 'old', new_agent_id: 'new', messages: 1, omitted: 0, chars: 10 },
  ]);
  const p = foldEvents(ev).participants[0];
  assert.equal(p.contextUsedTokens, 0);
  assert.equal(p.dispatchedChars, 0);
  assert.equal(p.contextEstimated, false);
});
