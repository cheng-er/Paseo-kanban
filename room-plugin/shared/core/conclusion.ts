// 结论.md for the one room (R28), built from the state alone so it can be regenerated. Each relay gets its
// sheet versions, verification results and changed files.
import { participant, RECORDER_ID, type RoomState } from './state.ts';
import { activePins, askCount, contextSettings, conversationEntries, currentSummary, pinSourceText, renderMentions } from './context.ts';
import { roomGuards } from './flow.ts';
import { diffLines } from './codestate.ts';
import { docText, parseVerdict, relayDiff, relativeToProject, RELAY_OUTCOME_LABEL, verifyDuringNotice } from './relay.ts';

/** A participant's markdown placed under a heading of the conclusion: its own headings move below that level. */
export function nested(text: string, under: number): string {
  const body = text.trim();
  const levels = [...body.matchAll(/^(#{1,6})(?=\s)/gm)].map(m => m[1].length);
  if (!levels.length) return body;
  const shift = under + 1 - Math.min(...levels);
  return body.replace(/^#{1,6}(?=\s)/gm, h => '#'.repeat(Math.max(1, Math.min(6, h.length + shift))));
}

function quote(text: string): string {
  return text.trim().split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');
}

function who(state: RoomState, id: string): string {
  if (id === 'host') return '主持人';
  if (id === RECORDER_ID) return '记录员';
  const p = participant(state, id);
  if (!p) return id;
  return p.role === 'executor' ? `${p.label}（执行方）` : `${p.label}（参与者${p.alias ?? '?'}）`;
}

export function conclusionMarkdown(state: RoomState, options: { recordFiles: readonly string[] }): string {
  const out: string[] = [];
  const entries = conversationEntries(state);
  const topic = state.hostMessages.find(m => m.kind === 'task');
  const endCount = state.reopens.length + 1;
  const history = state.reopens.map((x, i) => `第 ${i + 1} 次续接于 ${x.reopenedAt}（${x.note}）`).join('；');
  out.push(`# 结论 · ${state.shortName}`, '', `本房间结束过 ${endCount} 次${history ? `；${history}` : ''}。`, '', `- 房间编号：${state.roomId}`, `- 项目目录：${state.projectDir}`, '');
  if (topic) out.push('## 题目', '', quote(renderMentions(state, topic.text, 'display')), '');
  out.push('## 结语', '', state.finish?.note.trim() || '（无）', '');

  out.push('## 参与者', '', '| 参与者 | 称呼 | provider | 模式 | 会话（依次） |', '| --- | --- | --- | --- | --- |');
  for (const p of state.participants) out.push(`| ${p.label}${p.removed ? '（已移出）' : ''} | 参与者${p.alias ?? '?'} | ${p.provider} | ${p.mode ?? '无'} | ${p.agentIds.join(' → ') || '—'} |`);
  if (state.recorder) out.push(`| 记录员 | — | ${state.recorder.provider} | ${state.recorder.mode ?? '无'} | ${state.recorder.agentIds.join(' → ') || '—'} |`);
  out.push('');

  out.push('## 房间约束', '');
  const active = activePins(state);
  if (active.length) for (const pin of active) out.push(`- （seq ${pin.sourceSeq}）${renderMentions(state, pinSourceText(state, pin), 'display').trim()}`);
  else out.push('- 有效：无');
  const revoked = state.pins.filter(p => p.status === 'revoked');
  if (revoked.length) {
    out.push('', '已撤销或被替代：');
    for (const pin of revoked) {
      const by = pin.replacedBy ? state.pins.find(x => x.id === pin.replacedBy) : null;
      out.push(`- （seq ${pin.sourceSeq}）${renderMentions(state, pinSourceText(state, pin), 'display').trim()}${by ? `——被 seq ${by.sourceSeq} 替代` : '——已撤销'}`);
    }
  }
  out.push('');

  const summary = currentSummary(state);
  out.push('## 早先对话摘要', '');
  if (summary) {
    out.push(`第 ${summary.revision} 版，覆盖到 seq ${summary.throughSeq}，${summary.author === 'host' ? '主持人写' : '记录员写'}。`);
    const corrections = state.summaries.filter(s => s.reason === 'correct');
    for (const c of corrections) out.push(`- 第 ${c.revision} 版是主持人更正：${c.note}`);
    out.push('', nested(summary.text, 2), '');
  } else out.push('（没有摘要）', '');

  const final = [...state.finals].filter(f => f.unmarkedSeq === null).sort((a, b) => b.version - a.version)[0];
  out.push('## 最终版本', '');
  if (final) {
    const reply = state.replies.find(r => r.seq === final.replySeq);
    out.push(`v${final.version} · ${reply ? who(state, reply.participantId) : ''} · seq ${final.replySeq}`, '', reply ? nested(reply.text, 2) : '（回复不存在）', '');
  } else out.push('（没有标记最终版本）', '');

  if (state.relays.length) {
    const rel = (file: string) => relativeToProject(state.recordDir, file);
    out.push('## 实施', '');
    for (const r of state.relays) {
      const task = r.flow === 'task';
      const noun = task ? '派活' : '实施接力';
      const x = participant(state, r.executorId);
      const result = r.closed ? RELAY_OUTCOME_LABEL[r.closed.outcome] ?? r.closed.outcome : '房间结束时仍在进行';
      out.push(`### ${noun} ${r.n} · ${result}`, '');
      const executorDesc = x ? `${x.label}（${x.provider} · ${x.mode ?? '无模式'}${x.joined ? '，临时加入' : ''}，${r.reusedFrom ? `沿用派活 ${state.relays.find(y => y.id === r.reusedFrom)?.n ?? r.reusedFrom} 的会话` : '新会话'}）` : r.executorId;
      out.push(`- ${r.writer ? `${task ? '写说明' : '写单'}：${who(state, r.writer)}；` : ''}执行：${executorDesc}；验收：${who(state, r.verifier)}`);
      if (r.basis) out.push(`- 依据：最终版本 v${r.basis.version}（seq ${r.basis.replySeq}）`);
      out.push(`- ${task ? '任务说明' : '指令单'}：${r.sheets.length ? r.sheets.map(s => `${task ? '' : `v${s.version} `}${!task && r.confirmed?.version === s.version ? '（确认发出）' : ''}${rel(s.path)}`).join('；') : '没有写出'}`);
      if (r.confirmed?.ack.length) out.push(`- 确认时已知缺节：${r.confirmed.ack.join('、')}`);
      if (!task) out.push(`- 返工：${r.rework} 次`);
      for (const d of r.deliveries) out.push(`- ${task ? '交付说明' : `第 ${d.round} 轮交付说明`}：${rel(d.path)}`);
      for (const report of r.reports) {
        const v = parseVerdict(docText(state, report.sourceSeq, 'verify', r));
        out.push(`- ${task ? '验收' : `第 ${report.round} 轮验收`}：${v.headline}${v.failures.length ? `（${v.failures.join('；')}）` : ''} · ${rel(report.path)}`);
      }
      const round = [...r.codeStates].reverse().find(c => c.phase === 'verify_before')?.round ?? null;
      out.push('', '改动文件（执行方开工前到最后一次验收前）：', '', ...(round === null ? ['- 没有执行到验收'] : diffLines(relayDiff(r, round)).map(l => `- ${l}`)));
      const rounds = [...new Set(r.codeStates.filter(c => c.phase === 'verify_after').map(c => c.round))].sort((a, b) => a - b);
      for (const k of rounds) {
        const notice = verifyDuringNotice(r, k);
        if (notice.kind !== 'changed') continue;
        out.push('', `### 验收期间的改动（第 ${k} 轮）`, '', ...notice.changes.map(c => `- ${c.change === 'added' ? '新增' : c.change === 'removed' ? '删除' : '修改'} ${c.path}`));
      }
      if (r.closed?.reason) out.push('', `原因：${r.closed.reason}`);
      if (r.closed?.note) out.push('', `主持人附言：${r.closed.note}`);
      out.push('');
    }
  }

  const after = entries.filter(e => e.seq > (summary?.throughSeq ?? 0));
  out.push(`## 对话原文（摘要覆盖之后，共 ${after.length} 条）`, '');
  for (const e of after) {
    const head = e.kind === 'reply' ? who(state, e.author) : e.kind === 'room' ? '房间' : e.kind === 'cc' ? `主持人抄送 → ${e.to.map(id => who(state, id)).join('、')}` : `主持人 → ${e.to.map(id => who(state, id)).join('、')}`;
    out.push(`### seq ${e.seq} · ${head}`, '', e.kind === 'reply' ? nested(e.text, 3) : quote(renderMentions(state, e.text, 'display')), '');
  }

  const guards = roomGuards(state, state.lastTs);
  out.push('## 用量', '', `- 提问：${askCount(state)} 次（上限 ${guards.asks.limit}）`, `- 实际调用：${guards.calls.total} 次（参与者 ${guards.calls.participants}，记录员 ${guards.calls.recorder}，派活 ${guards.calls.relay}）`,
    `- token：${guards.tokens.total}${guards.tokens.reliable ? '' : '（含估算）'}，预算 ${guards.tokens.limit}`, '');

  const excerpted = new Set<number>();
  const omitted = new Set<number>();
  for (const d of Object.values(state.dispatches)) {
    if (!d.context) continue;
    for (const item of [...d.context.raw, ...d.context.quote]) if (item.excerpt) excerpted.add(item.seq);
    for (const seq of d.context.omitted) omitted.add(seq);
  }
  // 0.9 (R232): discussion packages cut an entry only above quote_chars; rebuild packages still at message_chars.
  const limits = contextSettings(state);
  out.push('## 补送时被节选或省略过的条目', '', `- 节选（单条超过上限只送了开头：讨论包 ${limits.quote_chars} 字、重建包 ${limits.message_chars} 字）：${excerpted.size ? [...excerpted].sort((a, b) => a - b).map(n => `seq ${n}`).join('、') : '无'}`,
    `- 省略（整包放不下）：${omitted.size ? [...omitted].sort((a, b) => a - b).map(n => `seq ${n}`).join('、') : '无'}`, '');

  out.push('## 记录文件', '', ...(options.recordFiles.length ? options.recordFiles.map(f => `- ${f}`) : ['- room.jsonl', '- room.md']), '', '完整过程见 room.md（由 room.jsonl 生成）。', '');
  return out.join('\n');
}
