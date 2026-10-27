import type { DispatchStep } from './controller.ts';
import type { DispatchProgressView } from './dispatch-progress.ts';
import type { DispatchReceipt } from './dispatch-receipt.ts';
import { thinkingLabel } from './models.ts';
import { providerDisplayName } from './provider-policy.ts';
import { callerLabel } from './caller-fact.ts';
import type { ModelNameOf } from './dispatch-receipt.ts';

/** v4.1 s1: the four dispatch steps, in ledger order, with their display names. */
export const DISPATCH_STEP_LABELS: Record<DispatchStep, string> = {
  config: '核对模型与档位',
  workspace: '建立独立工作区',
  session: '启动会话',
  send: '发送任务单',
};

export interface DispatchStepRow {
  key: DispatchStep;
  state: 'todo' | 'current' | 'done' | 'failed' | 'skipped';
  /** Label plus any ledger detail (actual model name, workspace dir), joined by ' · '. */
  label: string;
  /** The step name alone, and the ledger detail shown after it in a lighter weight (paths shortened). */
  name: string;
  detail: string | null;
  /** Right-aligned text: duration for done, 已等 for current, detail for failed/skipped. */
  aside: string | null;
}

const parse = (value: string | null): number | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/** m:ss, used by the card header wait and running lines. Negative input clamps to 0:00. */
export function fmtWait(sinceMs: number | null, nowMs: number): string {
  const total = sinceMs === null ? 0 : Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** One decimal like「4.1 秒」; sub-second values say「不到 1 秒」so zero-looking times stay honest. */
export function fmtStepMs(ms: number | null): string | null {
  if (ms === null) return null;
  if (ms < 1000) return '不到 1 秒';
  return `${(ms / 1000).toFixed(1)} 秒`;
}

/**
 * The stepper rows for a dispatch card. `now` feeds the「已等」counts for the current step and
 * for the header wait; steps without ledger times (old ledgers) simply show no duration.
 */
export function dispatchStepRows(dispatch: DispatchProgressView, nowMs: number): DispatchStepRow[] {
  return dispatch.steps.map(step => {
    const name = DISPATCH_STEP_LABELS[step.key];
    const detail = step.detail && step.state !== 'failed' && step.state !== 'skipped'
      ? (step.key === 'workspace' ? shortPath(step.detail) : step.detail) : null;
    const label = detail ? `${name} · ${detail}` : name;
    const started = parse(step.startedAt), ended = parse(step.endedAt);
    let aside: string | null = null;
    if (step.state === 'done') aside = started !== null && ended !== null ? fmtStepMs(ended - started) : null;
    else if (step.state === 'current') aside = started !== null ? `已等 ${Math.max(0, Math.floor((nowMs - started) / 1000))} 秒` : null;
    else if (step.state === 'failed') aside = step.detail;
    else if (step.state === 'skipped') aside = step.detail ?? '复用会话，跳过';
    return { key: step.key, state: step.state, label, name, detail, aside };
  });
}

/** A long directory keeps its last two segments, e.g. `…\work\r8-l2`, so the step row stays on one line. */
export function shortPath(dir: string, max = 28): string {
  if (dir.length <= max) return dir;
  const sep = dir.includes('\\') ? '\\' : '/';
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  return parts.length > 2 ? `…${sep}${parts.slice(-2).join(sep)}` : dir;
}

/** Header word for each dispatch outcome; unknown is never allowed to read as sent. */
export function dispatchOutcomeWord(outcome: DispatchProgressView['outcome']): string {
  switch (outcome) {
    case 'in_progress': return '派出中';
    case 'sent': return '已送出';
    case 'pending_approval': return '等你批准';
    case 'rejected': return '未派出';
    case 'aborted': return '已中止';
    case 'unknown': return '送达未知';
    case 'failed': return '派出失败';
  }
}

export interface ReceiptDeviation { label: string; asked: string; actual: string; reason: string | null; text: string; }

/** v4.1 .dev wording:「思考强度要求「高」，实际「默认」：<reason>。」— the reason only when the facts give one. */
const dev = (label: string, asked: string, actual: string, reason: string | null = null): ReceiptDeviation =>
  ({ label, asked, actual, reason, text: `${label}要求「${asked}」，实际「${actual}」${reason ? `：${reason}。` : ''}` });

const boolLabel = (v: boolean | null | undefined): string => v === true ? '开' : v === false ? '关' : '默认';

/**
 * Differences between what the dispatch asked for (requested tier + its rules-table resolution)
 * and the verified session facts. Empty when the receipt has no actual facts yet or everything
 * matched. remapChain is a planned substitution, shown separately as「生效」context, not a deviation.
 */
export function receiptDeviations(receipt: DispatchReceipt | null | undefined, modelName: ModelNameOf = () => null): ReceiptDeviation[] {
  const actual = receipt?.actual;
  if (!receipt || !actual) return [];
  const named = (provider: string, model: string | null) => (model && modelName(provider, model)) || model;
  const out: ReceiptDeviation[] = [];
  const effective = receipt.effective;
  if (actual.provider !== effective.provider) out.push(dev('厂家', providerDisplayName(effective.provider), providerDisplayName(actual.provider)));
  if (effective.model !== null && actual.model !== null && effective.model !== actual.model)
    out.push(dev('模型', named(effective.provider, effective.model) ?? effective.model, named(actual.provider, actual.model) ?? actual.model));
  else if (effective.model !== null && actual.model === null)
    out.push(dev('模型', named(effective.provider, effective.model) ?? effective.model, '默认'));
  else if (effective.model === null && actual.model !== null)
    out.push(dev('模型', '默认', named(actual.provider, actual.model) ?? actual.model));
  if ((effective.thinking ?? null) !== (actual.thinking ?? null))
    out.push(dev('思考强度', effective.thinking ? thinkingLabel(effective.thinking) : '默认', actual.thinking ? thinkingLabel(actual.thinking) : '默认',
      effective.thinking && !actual.thinking ? '会话没有报告思考强度，按默认派出' : null));
  if ((effective.mode ?? null) !== (actual.mode ?? null))
    out.push(dev('权限', effective.mode ?? '默认', actual.mode ?? '默认'));
  if ((effective.fast ?? null) !== (actual.fast ?? null))
    out.push(dev('极速', boolLabel(effective.fast), boolLabel(actual.fast),
      actual.fast === null || actual.fast === undefined ? '会话没有报告极速设置，按默认派出' : null));
  return out;
}

/**「档位」row value: what was asked plus the rules-table resolution it landed on. */
export function receiptAskedLabel(receipt: DispatchReceipt, modelName: ModelNameOf = () => null): string {
  const requested = receipt.requested, named = (provider: string | undefined, model: string | null | undefined) =>
    (model && provider && modelName(provider, model)) || model;
  const tier = requested.model && requested.config?.alias && requested.tier !== requested.config.alias && requested.tier.endsWith(' · ' + requested.config.alias)
    ? requested.config.alias : requested.tier;
  const model = named(requested.config?.provider ?? receipt.effective.provider, requested.model ?? requested.config?.model) ?? '档位默认';
  return `${tier} · ${model}`;
}

/**
 * v4.1「档位」row: the tier the dispatch ran under and what the rules table resolved it to,
 * e.g.「照做 · 规则表：Haiku 4.5 · 思考 高」. A planned remap is context, not a deviation, so it is
 * named here:「照做（复杂改派）· …」.
 */
/** Display form of a round's live action: drops the「工具：」prefix the adapter adds to tool calls. */
/**
 * 0.14.1: once a sent round has been checked, its delivery card carries the facts, so the
 * dispatch card folds to one line (a running or permission-waiting round never folds).
 */
export function dispatchSettled(round: { phase: string; checks?: readonly unknown[] | null }): boolean {
  return round.phase !== 'running' && round.phase !== 'permission' && !!round.checks?.length;
}

export function actionText(action: string): string {
  return action.replace(/^工具[:：]\s*/, '');
}

export function receiptTierLabel(receipt: DispatchReceipt, modelName: ModelNameOf = () => null): string {
  const e = receipt.effective, requested = receipt.requested;
  const tier = e.alias ?? e.name;
  const model = (requested.model && (modelName(e.provider, requested.model) || requested.model))
    ?? (e.model && (modelName(e.provider, e.model) || e.model)) ?? '默认模型';
  const chain = receipt.remapChain;
  const remap = chain?.length ? `（${chain[0].from}改派）` : '';
  return `${tier}${remap} · ${requested.model ? '手选' : '规则表'}：${model} · 思考 ${e.thinking ? thinkingLabel(e.thinking) : '默认'}`;
}

/**「生效」row value: the resolved tier the dispatch actually ran under. */
export function receiptEffectiveLabel(receipt: DispatchReceipt, modelName: ModelNameOf = () => null): string {
  const named = (provider: string, model: string | null) => (model && modelName(provider, model)) || model;
  const remap = receipt.remapChain?.length ? ` · 临时替换 ${receipt.remapChain.map(h => `${h.from} → ${h.to}`).join(' → ')}` : '';
  return `${receipt.effective.name} · ${providerDisplayName(receipt.effective.provider)} · ${named(receipt.effective.provider, receipt.effective.model) ?? '默认模型'} · 思考 ${receipt.effective.thinking ? thinkingLabel(receipt.effective.thinking) : '默认'}${remap}`;
}

/**「实际派给」row value: verified model display name + session reuse + caller check. */
export function receiptActualLabel(receipt: DispatchReceipt): string {
  const actual = receipt.actual;
  return `${actual?.displayName ?? '实际模型未知'} · ${receipt.session} · ${callerLabel(receipt.callerChecked)}`;
}
