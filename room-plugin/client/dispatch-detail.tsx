import React from 'react';
import { Text, View } from 'react-native';
import { usePalette } from './ui.tsx';
import { DeviationNote } from './card.tsx';
import { gitFactsShortText } from './dispatch-steps.tsx';
import { useModels } from './api.ts';
import type { DispatchReceipt } from '../shared/core/dispatch-receipt.ts';
import type { ModelNameOf } from '../shared/core/dispatch-receipt.ts';
import { receiptActualLabel, receiptDeviations, receiptTierLabel } from '../shared/core/dispatch-ui.ts';
import type { GitFacts } from '../shared/core/git-facts.ts';

/**
 * v4.1 s4: the folded dispatch detail — 档位 / 实际派给, then any deviation bars, then the short Git
 * heads at start and end. Plain body text throughout (no mono, no bold). Only mounted on demand.
 */
export function DispatchDetail({ receipt, gitPlanned, gitEnded }: {
  receipt: DispatchReceipt | null | undefined;
  workdir?: string | null;
  gitPlanned?: GitFacts | null;
  gitEnded?: GitFacts | null;
}) {
  const p = usePalette();
  const effective = receipt?.effective.provider ?? null, requested = receipt?.requested.config?.provider ?? effective;
  const lists = [useModels(effective).data, useModels(requested).data];
  const name: ModelNameOf = (provider, model) => provider === effective || provider === requested ? lists[provider === effective ? 0 : 1]?.models.find(m => m.id === model)?.name ?? null : null;
  const deviations = receiptDeviations(receipt, name);
  const head: { k: string; v: string }[] = [], git: { k: string; v: string }[] = [];
  if (receipt) {
    head.push({ k: '档位', v: receiptTierLabel(receipt, name) });
    head.push({ k: '实际派给', v: receiptActualLabel(receipt) });
  }
  if (gitPlanned) git.push({ k: '开工 Git', v: gitFactsShortText(gitPlanned) });
  if (gitEnded) git.push({ k: '结束 Git', v: gitFactsShortText(gitEnded) });
  if (!head.length && !git.length && !deviations.length) return null;
  const row = (r: { k: string; v: string }) => (
    <View key={r.k} style={{ flexDirection: 'row', gap: 12 }}>
      <Text style={[p.faint, { width: 64, flexShrink: 0 }]}>{r.k}</Text>
      <Text style={[p.faint, { flex: 1, color: p.t.fg2, fontVariant: ['tabular-nums'] }]} selectable>{r.v}</Text>
    </View>
  );
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.hairline, borderRadius: 10, backgroundColor: p.t.surface, paddingVertical: 10, paddingHorizontal: 12, gap: 6 }} testID="dispatch-detail">
      {head.map(row)}
      {deviations.map(d => <DeviationNote key={d.label} text={d.text} />)}
      {git.map(row)}
    </View>
  );
}
