// room.md is generated from room.jsonl and nothing else, byte for byte the same
// whether the plugin writes it or tools/render-record.mjs does. A relay is listed up front with the step it
// reached and its documents, then each of its lines in order.
import type { RoomEvent } from './record.ts';
import { foldEvents } from './state.ts';
import { checkDisplayName } from './check-names.ts';
import { linePhase } from './controller.ts';
import { parseVerdict, docText, relayStepIndex, RELAY_OUTCOME_LABEL, RELAY_STEP_LABELS } from './relay.ts';

const TEMPLATE_NAME: Record<string, string> = { room: '讨论室', discussion: '讨论（旧版）', implementation: '实施（旧版）' };
const MODE_LABEL: Record<string, string> = { auto: '自动', quote: '只引用', none: '不附带', rebuild: '重建' };
const WITHDRAW_REASON: Record<string, string> = { host: '主持人撤回', package_over_budget: '必需部分超过整包上限', summary_over_budget: '带上摘要后超过整包上限' };
const ROOM_KIND_LABEL: Record<string, string> = { sheet: '写指令单', execute: '执行', verify: '验收', resubmit: '补交' };
const PHASE_LABEL: Record<string, string> = { execute_before: '执行前', verify_before: '验收前', verify_after: '验收后' };
const ARTIFACT_LABEL: Record<string, string> = { sheet: '指令单', delivery: '交付说明', verify_report: '验收报告', conclusion: '结论' };
const KIND_LABEL: Record<string, string> = {
  say: '提问', compact: '写摘要（记录员）', task: '派活', critique: '交叉质疑', summary: '分歧摘要（额外派活）', followup: '追问', rebuild: '重建包', sheet: '任务单', execute: '实施', verify: '验收', resubmit: '补交',
};

function time(ts: string): string {
  return ts.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}text\n${text.replace(/\s+$/, '')}\n${f}`;
}

function quote(text: string): string {
  return text.replace(/\s+$/, '').split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');
}

export function renderRoomMarkdown(events: readonly RoomEvent[]): string {
  const created = events.find((e): e is Extract<RoomEvent, { event: 'room_created' }> => e.event === 'room_created');
  if (!created) return '# 讨论室记录\n\n（记录缺少 room_created）\n';
  if (created.kind === 'controller') return renderControllerMarkdown(events);
  const room = created.template === 'room';
  const names = new Map(created.participants.map(p => [p.participant_id, p.role ? `${p.label}（${roleName(p.role)}）` : room && p.alias ? `${p.label}（参与者${p.alias}）` : p.label]));
  if (created.recorder) names.set('recorder', `记录员（${created.recorder.label}）`);
  const relayN = new Map<string, { n: number; task: boolean }>();
  for (const e of events) {
    if (e.event !== 'relay_started') continue;
    relayN.set(e.relay_id, { n: e.n, task: e.flow === 'task' });
    names.set(e.executor.participant_id, `${e.executor.label}（${e.flow === 'task' ? '派活' : '接力'} ${e.n} 执行）`);
    if (e.verifier_session === 'fresh' && e.verifier_spec) names.set(e.verifier_spec.participant_id, `${e.verifier_spec.label}（派活 ${e.n} 验收 · 新会话）`);
  }
  const relayTag = (e: RoomEvent) => {
    const r = e.relay_id ? relayN.get(e.relay_id) : undefined;
    return r ? `${r.task ? '派活' : '接力'} ${r.n} · ` : '';
  };
  const who = (id: string | null | undefined) => (id ? names.get(id) ?? id : '—');
  const label = (id: string) => created.participants.find(p => p.participant_id === id)?.label;
  const mention = (text: string) => (room ? text.replace(/@\{(p\d+)\}/g, (whole, id: string) => (label(id) ? `@${label(id)}` : whole)) : text);
  const out: string[] = [];
  out.push(`# 讨论室 · ${created.short_name}`);
  out.push('');
  out.push('> 本文件由 room.jsonl 生成，可以用 `tools/render-record.mjs` 重新生成；以 room.jsonl 为准。');
  out.push('');
  out.push(`- 房间：${created.room_id}`);
  out.push(`- 模板：${TEMPLATE_NAME[created.template] ?? created.template} v${created.template_version} · 提示词 v${created.prompt_version} · 插件 ${created.plugin_version}`);
  out.push(`- 项目目录：${created.project_dir}`);
  out.push(`- 记录目录：${created.record_dir}`);
  out.push(`- 创建时间：${time(created.ts)}`);
  out.push('');
  out.push('| 参与者 | provider | 模型 | 模式 | 写权限 | 重启后 |');
  out.push('| --- | --- | --- | --- | --- | --- |');
  for (const p of created.participants) out.push(`| ${who(p.participant_id)} | ${p.provider} | ${p.model ?? '默认'} | ${p.mode ?? '无'} | ${p.write} | ${p.resume} |`);
  if (created.recorder) out.push(`| ${who('recorder')} | ${created.recorder.provider} | ${created.recorder.model ?? '默认'} | ${created.recorder.mode ?? '无'} | ${created.recorder.write} | ${created.recorder.resume} |`);
  out.push('');
  if (room && relayN.size) {
    const state = foldEvents(events);
    out.push('## 实施', '');
    out.push('| 派活 | 写说明 | 执行 | 验收 | 走到 | 说明文档 | 验收结论 |');
    out.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const r of state.relays) {
      const task = r.flow === 'task';
      const reached = r.closed ? RELAY_OUTCOME_LABEL[r.closed.outcome] ?? r.closed.outcome : task ? ({ sheet: '写说明', execute: '执行', verify: '验收' } as Record<string, string>)[r.step] ?? r.step : RELAY_STEP_LABELS[Math.min(relayStepIndex(r.step), 4)];
      const verdicts = r.reports.map(x => `${task ? '' : `第 ${x.round} 轮 `}${parseVerdict(docText(state, x.sourceSeq, 'verify', r)).headline}`).join('；') || '—';
      out.push(`| ${task ? '派活' : '接力'} ${r.n} | ${r.writer ? who(r.writer) : '—'} | ${who(r.executorId)} | ${who(r.verifier)} | ${reached} | ${r.sheets.map(s => `${task ? '' : `v${s.version}`}${!task && r.confirmed?.version === s.version ? '（确认）' : ''}`).filter(Boolean).join('、') || '—'} | ${verdicts} |`);
    }
    for (const r of state.relays) {
      const task = r.flow === 'task';
      const docs = [...r.sheets.map(s => `- ${task ? '任务说明' : `指令单 v${s.version}`}：${s.path}`), ...r.deliveries.map(d => `- 交付说明${task ? '' : ` 第 ${d.round} 轮`}：${d.path}`), ...r.reports.map(d => `- 验收报告${task ? '' : ` 第 ${d.round} 轮`}：${d.path}`)];
      if (docs.length) out.push('', `${task ? '派活' : '接力'} ${r.n} 的文档：`, '', ...docs);
    }
    out.push('');
  }
  out.push('## 过程');

  for (const e of events.slice(1)) {
    const head = `### ${e.seq} · ${time(e.ts)} · `;
    switch (e.event) {
      case 'stage_entered': out.push('', `${head}进入阶段「${e.stage}」`, '', `原因：${e.reason}`); break;
      case 'host_message': {
        const to = e.to.map(who).join('、');
        out.push('', `${head}主持人${e.kind === 'cc' ? '抄送' : e.kind === 'implement' ? '派活' : room ? '提问' : '派活'}${e.consult ? '（问问另一家，只这一条）' : ''} → ${to}`, '', quote(mention(e.text)));
        if (e.fill) out.push('', e.fill === 'fill' ? '补齐背景：把没看过的对话原文一起发' : '只问这一句：只发这句话');
        if (e.attachments.length) out.push('', `附件：${e.attachments.join('、')}`);
        break;
      }
      case 'participant_created': out.push('', `${head}创建会话 · ${who(e.participant_id)}`, '', `会话 ${e.agent_id} · ${e.provider}/${e.model ?? '默认'} · 模式 ${e.mode ?? '无'}${e.reason === 'keep_user_config' ? ' · 保持不加载用户级说明' : e.reason === 'context_swap' ? ' · 上下文换新' : ''}${e.system_prompt ? ` · 守则在系统提示词（版本 ${e.system_prompt.version}）` : ''}`); break;
      case 'target_changed': out.push('', `${head}当前对象改为 ${e.target === 'all' ? '全部' : who(e.target)}`); break;
      case 'entries_withheld': out.push('', `${head}扣下不发给 ${who(e.participant_id)}：seq ${e.seqs.join('、')}`); break;
      case 'native_turn': out.push('', `${head}收回原生会话里的一轮 · ${who(e.participant_id)}${e.turn_id ? ` · 回合 ${e.turn_id}` : ''}${typeof e.usage?.context_window_used_tokens === 'number' ? ` · 上下文 ${e.usage.context_window_used_tokens}${typeof e.usage.context_window_max_tokens === 'number' ? ` / ${e.usage.context_window_max_tokens}` : ''} token` : ''}`, '', '主持人：', '', quote(mention(e.host_text)), '', '回答：', '', quote(e.reply_text || '（空回复）')); break;
      case 'native_turn_missed': out.push('', `${head}原生会话里的一轮没能收进讨论室 · ${who(e.participant_id)}`, '', `原因：${e.reason}`); break;
      case 'context_compacted': out.push('', `${head}${who(e.participant_id)} 的会话自己压缩过上下文（${e.trigger === 'manual' ? '手动' : e.trigger === 'auto' ? '自动' : '方式不明'}）`, '', `${e.source === 'timeline' ? `时间线上的压缩条目${typeof e.timeline_seq === 'number' ? ` · 条目 ${e.timeline_seq}` : ''}` : '读不到时间线，按用量骤降判断'}${typeof e.pre_tokens === 'number' ? ` · 压缩前 ${e.pre_tokens} token` : ''} · 下一包重给开场信息`); break;
      case 'context_swap_suggested': out.push('', `${head}换会话提醒 · ${who(e.participant_id)}`, '', `上下文已用 ${e.used_tokens} token${e.estimated ? '（估算）' : ''}${e.max_tokens ? ` / 窗口 ${e.max_tokens}` : ''} · 门槛 ${e.threshold}`); break;
      case 'dispatch_queued': {
        if (room) {
          const c = e.context;
          const list = (items: { seq: number; excerpt: [number, number] | null }[]) => items.map(r => `${r.seq}${r.excerpt ? `〔节选 ${r.excerpt[1]} 字〕` : ''}`).join('、');
          const parts = c ? [
            `附带方式 ${MODE_LABEL[c.mode] ?? c.mode}`,
            c.intro ? `开场信息（${c.intro.rules ? '守则、' : ''}房间信息、约束 ${c.intro.pins.length} 条）` : '',
            c.pins.length ? `约束 ${c.pins.length} 条` : '',
            c.pin_changes.length ? `约束变更 ${c.pin_changes.length} 条` : '',
            c.summary ? `摘要第 ${c.summary.revision} 版（到 seq ${c.summary.through_seq}）` : '',
            c.summary_correction_from !== null ? `摘要更正（它持有第 ${c.summary_correction_from} 版）` : '',
            c.raw.length ? `原文 ${c.raw.length} 条（seq ${list(c.raw)}）` : '',
            c.quote.length ? `引用 ${c.quote.length} 条（seq ${list(c.quote)}）` : '',
            c.omitted.length ? `省略 ${c.omitted.length} 条（seq ${c.omitted.join('、')}）` : '',
            `共 ${c.chars} 字`,
          ].filter(Boolean).join(' · ') : '';
          const k = e.compact;
          const compact = k ? `范围 seq ${k.from_seq}–${k.to_seq} · 输入 ${k.input_seqs.length} 条 · ${k.batch_id ? `为批次 ${k.batch_id}` : k.purpose === 'finish' ? '结束前' : k.purpose === 'relay' ? '写指令单之前' : '主持人手动'}` : '';
          const relayLine = e.relay_id ? `${relayTag(e)}第 ${e.round ?? 1} 轮${e.snapshot ? ` · 快照截止 seq ${e.snapshot.cutoff_seq}${e.snapshot.summary_revision !== null ? `、摘要第 ${e.snapshot.summary_revision} 版` : ''}` : ''}` : '';
          out.push('', `${head}${relayTag(e)}${(e.relay_id ? ROOM_KIND_LABEL[e.kind] : null) ?? KIND_LABEL[e.kind] ?? e.kind} → ${who(e.participant_id)}`, '', [`编号 ${e.messageId}${e.batch_id ? ` · 批次 ${e.batch_id}` : ''}${e.cc_seqs.length ? ` · 带抄送 ${e.cc_seqs.join('、')}` : ''}`, relayLine, parts, compact].filter(Boolean).join('\n'));
          out.push('', '<details><summary>发出的消息包</summary>', '', fence(e.text), '', '</details>');
          break;
        }
        out.push('', `${head}${KIND_LABEL[e.kind] ?? e.kind} → ${who(e.participant_id)}`, '', `编号 ${e.messageId}${e.round !== null ? ` · 第 ${e.round} 轮` : ''}${e.counts_round ? '' : ' · 不计轮'}${e.cc_seqs.length ? ` · 带抄送 ${e.cc_seqs.join('、')}` : ''}`);
        out.push('', '<details><summary>发出的消息包</summary>', '', fence(e.text), '', '</details>');
        break;
      }
      case 'delivered': out.push('', `${head}抄送 ${e.cc_seq} 已随派活 ${e.messageId} 送达 ${who(e.participant_id)}`); break;
      case 'dispatch_accepted': out.push('', `${head}Paseo 已受理 ${e.messageId}（${who(e.participant_id)}）`); break;
      case 'dispatch_unknown': out.push('', `${head}派活待核对 ${e.messageId}（${who(e.participant_id)}）`, '', `错误：${e.error}`); break;
      case 'dispatch_resent': out.push('', `${head}按原编号重发 ${e.messageId}（${who(e.participant_id)}）`, '', `原因：${e.reason}`); break;
      case 'dispatch_confirmed': out.push('', `${head}主持人确认已收到 ${e.messageId}（${who(e.participant_id)}）`); break;
      case 'turn_started': out.push('', `${head}回合开始 · ${who(e.participant_id)}${e.messageId ? ` · ${e.messageId}` : ''}`); break;
      case 'permission_waiting': out.push('', `${head}等权限 · ${who(e.participant_id)} · ${e.title ?? e.name}`); break;
      case 'permission_resolved': out.push('', `${head}权限已处理 · ${who(e.participant_id)}`); break;
      case 'turn_completed': {
        const usage = e.usage.tokens === null ? '用量未知' : `${e.usage.tokens} token（${e.usage.source === 'reported' ? '报告值' : '估算'}）`;
        out.push('', `${head}回复 · ${who(e.participant_id)}`, '', `${e.messageId} · 运行 ${Math.round(e.run_ms / 1000)} 秒 · 等权限 ${Math.round(e.wait_ms / 1000)} 秒 · 工具 ${e.tools.count} 次 · ${usage}${e.parse.ok ? '' : ' · 未按结构回答'}`, '', quote(e.text || '（空回复）'));
        break;
      }
      case 'turn_failed': out.push('', `${head}回合失败 · ${who(e.participant_id)}`, '', `错误：${e.error}`); break;
      case 'turn_canceled': out.push('', `${head}回合取消 · ${who(e.participant_id)}`, '', `原因：${e.reason}`); break;
      case 'skipped': out.push('', `${head}跳过 · ${who(e.participant_id)}`, '', `原因：${e.reason}`); break;
      case 'participant_closed': out.push('', `${head}${who(e.participant_id)} 的会话已关闭（${e.observed}）`); break;
      case 'participant_rebuilt': out.push('', `${head}重建上下文 · ${who(e.participant_id)}`, '', `旧会话 ${e.old_agent_id ?? '—'} → 新会话 ${e.new_agent_id} · 补发 ${e.messages} 条${e.omitted ? `，省略更早 ${e.omitted} 条` : ''} · ${e.chars} 字${e.reason === 'keep_user_config' ? ' · 保持不加载用户级说明' : ''}`); break;
      case 'participant_rotated': out.push('', `${head}上下文换新 · ${who(e.participant_id)}`, '', `旧会话 ${e.old_agent_id} → 新会话 ${e.new_agent_id} · ${e.used_tokens} token${e.estimated ? '（估算）' : ''} · 摘要第 ${e.summary_version} 版`); break;
      case 'participant_removed': out.push('', `${head}移出 ${who(e.participant_id)}`, '', `原因：${e.reason}`); break;
      case 'interrupt_requested': out.push('', `${head}请求中断 · ${who(e.participant_id)}`, '', `原因：${e.reason}${e.error ? ` · 停止接口报错：${e.error}` : ''}`); break;
      case 'interrupt_confirmed': out.push('', `${head}主持人确认后台命令已结束，继续`); break;
      case 'gate_confirmed': if (room && e.relay_id) { out.push('', `${head}${relayTag(e)}${e.gate === 'sheet' ? `主持人确认发出指令单 v${e.version}` : '主持人决定：接受'}`, '', [e.ack_missing_sections.length ? `已知缺节仍确认：${e.ack_missing_sections.join('、')}` : '', e.note ? `附言：${e.note}` : '', ...e.artifacts.map(a => `- ${a.path} · sha256 ${a.sha256}`)].filter(Boolean).join('\n') || '（无附言）'); break; }
        out.push('', `${head}闸门通过 · ${e.gate}${e.version !== null ? ` · v${e.version}` : ''}`, '', [e.ack_missing_sections.length ? `已知缺节仍确认：${e.ack_missing_sections.join('、')}` : '', e.note ? `意见：${e.note}` : '', ...e.artifacts.map(a => `- ${a.path} · sha256 ${a.sha256}`)].filter(Boolean).join('\n') || '（无附言）'); break;
      case 'gate_rejected': if (room && e.relay_id) { out.push('', `${head}${relayTag(e)}${e.gate === 'sheet' ? `主持人退回指令单 v${e.version}` : `主持人决定：返工（第 ${e.version} 轮之后）`}`, '', e.note ? `意见：${e.note}` : '（无附言）'); break; }
        out.push('', `${head}闸门退回 · ${e.gate}${e.version !== null ? ` · v${e.version}` : ''}`, '', e.note ? `意见：${e.note}` : '（无附言）'); break;
      case 'handover_claimed': out.push('', `${head}检测到人工接管 · ${who(e.participant_id)}`); break;
      case 'auto_resumed': out.push('', `${head}恢复自动推进（${e.cause}）`); break;
      case 'stop': out.push('', `${head}${relayTag(e)}停住 · ${e.reason}`, '', e.message); break;
      case 'stop_cleared': {
        if (room && e.action === 'context_swap_continue') {
          const stop = events.find((x): x is Extract<RoomEvent, { event: 'stop' }> => x.event === 'stop' && x.seq === e.stop_seq);
          out.push('', `${head}${who(stop?.participant_id ?? (stop?.detail.participant_id as string | undefined))} 这回合先用旧会话，下回合结束后再试换新`);
        } else if (room && (e.action === 'context_swap_defer' || e.action === 'context_swap_now')) {
          const hint = events.find(x => x.event === 'context_swap_suggested' && x.seq === e.stop_seq);
          out.push('', `${head}${who(hint?.participant_id)} ${e.action === 'context_swap_defer' ? '先继续聊，用量再涨 10 个百分点再问' : '换新会话，用摘要接上'}`);
        } else out.push('', `${head}继续 · ${e.action}${e.stop_seq !== undefined ? `（回应 seq ${e.stop_seq}）` : ''}`);
        break;
      }
      case 'artifact_written': if (room) {
        const taskDoc = e.kind === 'sheet' && relayN.get(e.relay_id ?? '')?.task ? '任务说明' : ARTIFACT_LABEL[e.kind] ?? e.kind;
        out.push('', `${head}${relayTag(e)}${taskDoc}${e.version !== null && relayN.get(e.relay_id ?? '')?.task !== true ? (e.kind === 'sheet' ? ` v${e.version}` : e.kind === 'conclusion' ? ` 第 ${e.version} 次结束` : ` 第 ${e.version} 轮`) : ''} 写入记录目录`, '', [...e.artifacts.map(a => `- ${a.path} · sha256 ${a.sha256}`), e.missing_sections.length ? `缺少必填节：${e.missing_sections.join('、')}` : '', e.kind === 'delivery' && e.sheet_version !== null ? `声明的指令单版本：v${e.sheet_version}` : ''].filter(Boolean).join('\n')); break;
      }
        out.push('', `${head}产物落盘 · ${e.kind}${e.version !== null ? ` · ${e.kind === 'sheet' ? 'v' : 'r'}${e.version}` : ''}`, '', [...e.artifacts.map(a => `- ${a.path} · sha256 ${a.sha256}`), e.missing_sections.length ? `缺少必填节：${e.missing_sections.join('、')}` : '', e.sheet_version !== null ? `声明的任务单版本：v${e.sheet_version}` : ''].filter(Boolean).join('\n')); break;
      case 'code_state': {
        const s = e.state;
        const detail = s.kind === 'git' ? `git HEAD ${s.head ?? '（无提交）'} · 未提交改动 ${s.porcelain?.length ?? 0} 项 · status sha256 ${s.porcelain_sha256} · diff sha256 ${s.diff_sha256}`
          : s.kind === 'files' ? `文件 ${s.files?.length ?? 0} 个` : `无法读取：${s.error ?? ''}`;
        out.push('', room ? `${head}${relayTag(e)}项目状态 · ${PHASE_LABEL[e.phase] ?? e.phase} · 第 ${e.round} 轮` : `${head}项目状态 · ${e.phase} · r${e.round}`, '', detail);
        break;
      }
      case 'anonymized': out.push('', `${head}质疑编号（房间内固定）`, '', Object.entries(e.order).sort((a, b) => a[1].localeCompare(b[1])).map(([id, letter]) => `- 方案 ${letter}：${who(id)}`).join('\n')); break;
      case 'verdict': out.push('', `${head}裁决 · ${e.choice === 'proposal' ? `选方案 ${e.proposal}` : e.choice === 'merge' ? '写合并意见' : '只导出记录'}`, '', e.note ? quote(e.note) : '（无意见）'); break;
      case 'lock_waiting': out.push('', `${head}${relayTag(e)}等待项目空闲 · 当前占用：${e.holder_name}（${e.holder_room_id}）`); break;
      case 'lock_acquired': out.push('', `${head}${relayTag(e)}取得项目执行权`); break;
      case 'lock_released': out.push('', `${head}${relayTag(e)}释放项目执行权`); break;
      case 'relay_started': {
        const task = e.flow === 'task';
        out.push('', `${head}发起${task ? '派活' : '实施接力'} ${e.n}`, '', [
          `${e.writer ? `${task ? '写说明' : '写单'} ${who(e.writer)} · ` : ''}执行 ${e.executor.label}（${e.executor.provider}/${e.executor.model ?? '默认'} · 模式 ${e.executor.mode ?? '无'}${e.executor.joined ? ' · 临时加入' : ''}，${e.executor.reused_from ? `沿用${relayN.get(e.executor.reused_from)?.n ?? e.executor.reused_from} 的会话` : '新会话'}） · 验收 ${e.verifier_session === 'fresh' && e.verifier_spec ? `${e.verifier_spec.label}（新会话 · ${e.verifier_spec.provider}/${e.verifier_spec.model ?? '默认'} · 模式 ${e.verifier_spec.mode ?? '无'}）` : who(e.verifier)}`,
          e.basis ? `依据：最终版本 v${e.basis.final_version}（seq ${e.basis.reply_seq}）` : task ? '' : '依据：无',
          task ? '' : `必填节：${e.sheet_sections.join('、') || '无'}`,
          e.note ? `补充说明：${e.note}` : '',
        ].filter(Boolean).join('\n')); break;
      }
      case 'relay_node': out.push('', `${head}${relayTag(e)}${relayN.get(e.relay_id)?.task ? '派活' : '接力'}进展（写入对话，之后补送给参与者）`, '', quote(e.text)); break;
      case 'relay_closed': out.push('', `${head}${relayN.get(e.relay_id)?.task ? '派活' : '实施接力'} ${relayN.get(e.relay_id)?.n ?? e.relay_id} 结束 · ${RELAY_OUTCOME_LABEL[e.outcome] ?? e.outcome}`, '', [e.note ? `附言：${e.note}` : '', e.reason ? `原因：${e.reason}` : ''].filter(Boolean).join('\n') || '（无附言）'); break;
      case 'room_closed': out.push('', `${head}房间结束 · ${e.outcome}`); break;
      case 'room_reopened': out.push('', `${head}房间已续接${e.note ? ` · ${e.note}` : ''}`, '', `上次结束：${e.previous_outcome}`); break;
      case 'dispatch_superseded': out.push('', `${head}派活被取代 · ${e.messageId}（${who(e.participant_id)}）`, '', `原因：${e.reason}`); break;
      case 'batch_opened': out.push('', `${head}批次 ${e.batch_id} · 发给 ${e.to.map(who).join('、')} · 附带方式 ${MODE_LABEL[e.mode] ?? e.mode}${e.quote_seqs.length ? ` · 引用 seq ${e.quote_seqs.join('、')}` : ''}`); break;
      case 'batch_frozen': out.push('', `${head}批次 ${e.batch_id} 冻结`, '', `截止 seq ${e.cutoff_seq} · ${e.summary ? `摘要第 ${e.summary.revision} 版` : '没有摘要'} · 约束 ${e.pins.length ? e.pins.map(p => `${p.pin_id} v${p.version}`).join('、') : '无'}`); break;
      case 'batch_withdrawn': out.push('', `${head}批次 ${e.batch_id} 没有发出 · ${WITHDRAW_REASON[e.reason ?? 'host'] ?? e.reason}`); break;
      case 'pin_changed': {
        const text = e.action === 'pin' ? `钉住 seq ${e.source_seq}（${e.pin_id}）` : e.action === 'unpin' ? `撤销钉住 ${e.pin_id}（seq ${e.source_seq}）` : `用 seq ${e.source_seq} 替代 ${e.replaces}（新 ${e.pin_id}）`;
        out.push('', `${head}${text}`);
        break;
      }
      case 'summary_revision': {
        out.push('', `${head}摘要第 ${e.revision} 版 · 覆盖到 seq ${e.through_seq} · ${e.author === 'host' ? '主持人' : '记录员'}${e.reason === 'correct' ? `更正：${e.note}` : '扩展'}`, '', e.input_seqs.length ? `输入 seq ${e.input_seqs.join('、')}` : '（没有新的对话输入）', '', quote(e.text));
        if (e.doubt) out.push('', '记录员存疑：', '', quote(e.doubt));
        break;
      }
      case 'summary_failed': out.push('', `${head}摘要更新失败 · ${e.reason}`, '', `范围 seq ${e.from_seq}–${e.to_seq}${e.batch_id ? ` · 批次 ${e.batch_id}` : ''}${e.detail ? ` · ${e.detail}` : ''}`); break;
      case 'limit_raised': out.push('', `${head}提高上限 · ${e.guard === 'ask_limit' ? '提问' : 'token'} ${e.from} → ${e.to}`, '', `理由：${e.note}`); break;
      case 'focus_changed': out.push('', `${head}${e.text ? `当前焦点：${e.text}` : '清除当前焦点'}`); break;
      case 'final_marked': out.push('', `${head}标为最终版本 v${e.final_version} · seq ${e.reply_seq}`); break;
      case 'final_unmarked': out.push('', `${head}取消最终版本 v${e.final_version} · seq ${e.reply_seq}`); break;
      case 'finish_requested': out.push('', `${head}主持人结束房间${e.final_summary ? '（先更新摘要）' : ''}`, '', quote(e.note)); break;
      case 'conclusion_exported': out.push('', `${head}结论已导出到项目${e.replaced === true ? ' · 覆盖原文件' : e.replaced === false ? ' · 另存' : ''}`, '', e.path); break;
      case 'conclusion_export_failed': out.push('', `${head}结论没能导出到项目`, '', `${e.path} · ${e.error}`); break;
      case 'brief_written': out.push('', `${head}项目简报第 ${e.version} 版`, '', `${e.path} · sha256 ${e.sha256} · 约束 ${e.pins.length} 条 · ${e.summary_revision ? `摘要第 ${e.summary_revision} 版` : '没有摘要'}`); break;
      case 'intro_regive_requested': out.push('', `${head}主持人要求重给 ${who(e.participant_id)} 开场信息（下一包重新附上房间信息和约束）`); break;      default: out.push('', `${head}${(e as RoomEvent).event}`); break;
    }
  }
  return out.join('\n') + '\n';
}

function renderControllerMarkdown(events: readonly RoomEvent[]): string {
  const s = foldEvents(events), c = s.controller!;
  const out = [`# 总控 · ${s.shortName}`, '', '> 由 room.jsonl 生成；核对只陈述事实，任务结论由总控判断。', '', `- 主工作区：${s.projectDir}`, `- 总控会话：${c.agentId ?? '尚未绑定'}`, '', '| 任务线 | 标题 | 工作目录 | 轮次 | 状态 |', '| --- | --- | --- | --- | --- |'];
  const cell = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  for (const l of c.lines) out.push(`| ${l.id} | ${cell(l.title)} | ${cell(l.workdir)} | ${l.rounds.length} | ${linePhase(l)} |`);
  out.push('', '## 记录', '');
  for (const e of events.slice(1)) {
    out.push(`### ${e.seq} · ${time(e.ts)} · ${e.event}`, '');
    if (e.event === 'controller_turn') out.push('主持人：', '', quote(e.host_text), '', '总控：', '', e.reply_text, '');
    else if (e.event === 'notice_queued') out.push(e.text, '');
    else if (e.event === 'round_checked') out.push(...e.checks.map(c => `- ${checkDisplayName(c.name)}：${c.status} · ${c.detail}`), '', e.report, '');
    else if (e.event === 'rules_changed') out.push(...e.changes.map(c => `- ${c}`), '');
    else if (e.event === 'dispatch_rejected') out.push(e.reason, '');
    else out.push('line_id' in e && e.line_id ? `任务线：${e.line_id}${'round' in e ? ` · 第 ${e.round} 轮` : ''}` : '', '');
  }
  return out.join('\n').trimEnd() + '\n';
}

function roleName(role: string): string {
  return ({ designer: '设计方', executor: '执行方', verifier: '验收方' } as Record<string, string>)[role] ?? role;
}
