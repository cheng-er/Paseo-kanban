// 0.8 (R201): thinking-strength labels live in exactly one place; the model-list shaping and
// the plugin-side config checks (建房 / 改配置 / 派活, §8) are pure so tests run them offline.
// No @getpaseo imports — the wire shape is declared structurally.
import type { SessionConfig } from './record.ts';

/** Chinese names of thinking strengths; unknown ids show Paseo's label, else the raw id. */
export const THINKING_LABELS: Record<string, string> = {
  off: '关', low: '低', medium: '中', high: '高', xhigh: '更高', max: '最高', ultra: '极高',
};

export function thinkingLabel(id: string | null | undefined, paseoLabel?: string | null): string {
  if (id === null || id === undefined || id === '') return '跟随默认';
  return THINKING_LABELS[id] ?? paseoLabel ?? id;
}

/** One model entry as the RPC (and the UI) sees it. */
export interface ModelView {
  id: string;
  name: string;
  note: string | null;
  thinking: { id: string; label: string }[];
  defaultThinking: string | null;
}

export interface ModelListView {
  models: ModelView[];
  defaultModel: string | null;
  fetchedAt: string;
  /** Empty list reason — never thrown, never blocks room creation. */
  error: string | null;
}

/** The Paseo listModels payload, declared without importing @getpaseo. */
export interface RawModelList {
  provider?: string;
  models?: {
    id: string; label: string; description?: string; isDefault?: boolean; isSelectable?: boolean;
    thinkingOptions?: { id: string; label: string; description?: string; isDefault?: boolean }[];
    defaultThinkingOptionId?: string;
  }[] | null;
  error?: string | null;
  fetchedAt?: string;
}

export function shapeModelList(payload: RawModelList | null, failure?: string | null): ModelListView {
  const fetchedAt = payload?.fetchedAt ?? new Date().toISOString();
  if (failure) return { models: [], defaultModel: null, fetchedAt, error: failure };
  if (!payload || payload.error) return { models: [], defaultModel: null, fetchedAt, error: payload?.error ?? '清单为空' };
  const models = (payload.models ?? []).map(m => ({
    id: m.id, name: m.label, note: m.description ?? null,
    thinking: (m.thinkingOptions ?? []).map(t => ({ id: t.id, label: thinkingLabel(t.id, t.label) })),
    defaultThinking: m.defaultThinkingOptionId ?? m.thinkingOptions?.find(t => t.isDefault)?.id ?? null,
  }));
  return { models, defaultModel: payload.models?.find(m => m.isDefault)?.id ?? null, fetchedAt, error: null };
}

/** A model list that could not be fetched: the config is allowed, the event carries unchecked:true. */
export type ConfigCheck = { ok: true; unchecked: boolean; thinking: string | null } | { ok: false; reason: string };

/**
 * §8: when the list was fetched — a model not in it, a strength outside the model's options, or a
 * strength for a model that cannot take one — is refused with a reason. A model without strength
 * support stores thinking null. When the list is unavailable the config passes with unchecked.
 */
export function checkSessionConfig(list: ModelListView, providerLabel: string, cfg: Pick<SessionConfig, 'model' | 'thinking'>): ConfigCheck {
  if (list.error || !list.models.length) return { ok: true, unchecked: true, thinking: cfg.thinking };
  const entry = cfg.model === null
    ? list.models.find(m => m.id === list.defaultModel) ?? null
    : list.models.find(m => m.id === cfg.model) ?? null;
  if (cfg.model !== null && !entry) return { ok: false, reason: `模型 ${cfg.model} 不在 ${providerLabel} 的清单里` };
  if (cfg.thinking === null) return { ok: true, unchecked: false, thinking: null };
  if (!entry) return { ok: true, unchecked: false, thinking: cfg.thinking };
  if (!entry.thinking.length) return { ok: false, reason: `模型 ${entry.name} 不能调思考强度` };
  if (!entry.thinking.some(t => t.id === cfg.thinking)) {
    return { ok: false, reason: `思考强度 ${cfg.thinking} 不在模型 ${entry.name} 的可选项里（${entry.thinking.map(t => t.label).join('、')}）` };
  }
  return { ok: true, unchecked: false, thinking: cfg.thinking };
}
