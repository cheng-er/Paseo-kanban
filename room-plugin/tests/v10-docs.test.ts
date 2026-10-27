// T405 (R405): the project's instruction files go to the executor and the verifier — listed only when
// they exist, minus what the provider's CLI reads by itself (Codex: AGENTS.md; Claude with the
// skip-user-instructions switch reads none), given again to a reused session only when the set
// changed; the inline fallback puts their text in the package up to its limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, eventsOf, open, ROOT, service, spec, taskResponder } from './helpers/task.ts';
import { loadCapabilities } from '../shared/core/templates.ts';
import { docMatches, projectDocsFor, projectDocsPart } from '../shared/core/projectdocs.ts';
import { findProjectDocs } from '../server/project-docs.ts';
import { validateEvents } from '../shared/core/validate.ts';

const caps = (() => { const t = loadCapabilities(fs.readFileSync(path.join(ROOT, 'data', 'capabilities.json'), 'utf8')); if (!t.ok) throw new Error(t.error); return t.table; })();
const SWITCH = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
const ALL = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude\\rules\\style.md'];

test('T405 which files a session is pointed at', () => {
  assert.deepEqual(projectDocsFor(caps, { provider: 'codex', env: {} }, ALL), ['CLAUDE.md', 'CLAUDE.local.md', '.claude\\rules\\style.md'], 'Codex 自己读 AGENTS.md');
  assert.deepEqual(projectDocsFor(caps, { provider: 'claude', env: SWITCH }, ALL), ALL, 'Claude 带开关什么都不读，全列');
  assert.deepEqual(projectDocsFor(caps, { provider: 'claude', env: {} }, ALL), ['AGENTS.md'], 'Claude 不带开关自己读 CLAUDE.md 与规则');
  assert.deepEqual(projectDocsFor(caps, { provider: 'kimi', env: {} }, ALL), ALL);
  assert.ok(docMatches('.claude/rules/*.md', '.claude\\rules\\a.md') && !docMatches('.claude/rules/*.md', '.claude\\rules\\x\\a.md') && docMatches('AGENTS.md', 'agents.md'));
  assert.equal(projectDocsPart({ mode: 'paths', inlineChars: 8000, files: [] }), null, '没有就不给');
  assert.equal(projectDocsPart({ mode: 'paths', inlineChars: 8000, files: ['CLAUDE.md', 'AGENTS.md'] }), '【项目说明】开工前先读这些文件：CLAUDE.md、AGENTS.md');
  const inline = projectDocsPart({ mode: 'inline', inlineChars: 10, files: ['a.md', 'b.md', 'c.md'], contents: { 'a.md': '0123456789', 'b.md': 'x' } })!;
  assert.match(inline, /—— a\.md ——\n0123456789/);
  assert.match(inline, /—— b\.md（全文 1 字，附上会超过 10 字的上限，请自己读这个文件）——/, '超出上限的只给路径并注明');
  assert.match(inline, /—— c\.md（没能读取/);
});

test('T405 packages: only existing files, per provider, again only when the set changed; the inline fallback', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    fs.writeFileSync(path.join(env.project, 'CLAUDE.md'), '新建的文件第一行必须是 // room-test');
    fs.writeFileSync(path.join(env.project, 'AGENTS.md'), 'agents');
    fs.mkdirSync(path.join(env.project, '.claude', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(env.project, '.claude', 'rules', 'style.md'), 'style');
    assert.deepEqual(findProjectDocs(env.project), ['CLAUDE.md', 'AGENTS.md', '.claude\\rules\\style.md'], '存在才列');

    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const exec = () => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'execute');
    const verify = () => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'verify');
    assert.ok(exec()[0].text.includes('【项目说明】开工前先读这些文件：CLAUDE.md、.claude\\rules\\style.md'), 'Codex 执行方：不列 AGENTS.md');
    assert.deepEqual(exec()[0].context?.project_docs, ['CLAUDE.md', '.claude\\rules\\style.md']);
    assert.ok(verify()[0].text.includes('【项目说明】开工前先读这些文件：CLAUDE.md、AGENTS.md、.claude\\rules\\style.md'), 'Claude 验收方（带开关）：全列');

    act(svc, room, 'task_start', { text: '第二次', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    assert.ok(!exec()[1].text.includes('【项目说明】') && !exec()[1].context?.project_docs, '沿用会话、集合没变：不再给');

    fs.writeFileSync(path.join(env.project, 'CLAUDE.local.md'), 'local');
    act(svc, room, 'task_start', { text: '第三次', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    assert.ok(exec()[2].text.includes('【项目说明】开工前先读这些文件：CLAUDE.md、CLAUDE.local.md、.claude\\rules\\style.md'), '集合有增减：再给');

    // The inline fallback: the text goes in, up to the limit.
    svc.catalog.defaults.projectDocs = { mode: 'inline', inlineChars: 40 };
    fs.writeFileSync(path.join(env.project, 'CLAUDE.local.md'), 'L'.repeat(100));
    act(svc, room, 'task_start', { text: '第四次', executor: { provider: 'codex', mode: 'auto' }, new_session: true });
    await closedRelay(svc, room);
    const inline = exec()[3].text;
    assert.match(inline, /—— CLAUDE\.md ——\n新建的文件第一行必须是 \/\/ room-test/, '内容直接放包里');
    assert.match(inline, /—— CLAUDE\.local\.md（全文 100 字，附上会超过 40 字的上限，请自己读这个文件）——/);
    assert.deepEqual(exec()[3].context?.project_docs, ['CLAUDE.md', 'CLAUDE.local.md', '.claude\\rules\\style.md'], '记的仍是路径');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T405 a project without instruction files gives no 【项目说明】', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改', executor: { provider: 'claude', mode: 'acceptEdits' } });
    await closedRelay(svc, room);
    for (const e of eventsOf(room, 'dispatch_queued').filter(x => x.relay_step)) assert.ok(!e.text.includes('【项目说明】') && !e.context?.project_docs);
  } finally { await svc.stop(); env.cleanup(); }
});
