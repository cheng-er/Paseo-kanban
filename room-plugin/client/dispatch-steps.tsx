import React from 'react';
import { Text, View } from 'react-native';
import { Icon } from '@getpaseo/plugin/client/react-native';
import { usePalette } from './ui.tsx';
import type { DispatchProgressView } from '../shared/core/dispatch-progress.ts';
import { dispatchStepRows } from '../shared/core/dispatch-ui.ts';

export type Tone = 'accent' | 'info' | 'ok' | 'warn' | 'danger' | 'muted';

/** The 28px rounded icon square every card header starts with (v4.1 .ico). */
export function CardIcon({ icon, tone, size = 28 }: { icon: string; tone: Tone; size?: number }) {
  const p = usePalette();
  const colors: Record<Tone, { bg: string; fg: string }> = {
    accent: { bg: p.t.accentSoft, fg: p.t.accent },
    info: { bg: p.t.infoSoft, fg: p.t.info },
    ok: { bg: p.t.okSoft, fg: p.t.ok },
    warn: { bg: p.t.warnSoft, fg: p.t.warn },
    danger: { bg: p.t.warnSoft, fg: p.t.danger },
    muted: { bg: p.t.surface2, fg: p.t.muted },
  };
  const c = colors[tone];
  return (
    <View style={{ width: size, height: size, borderRadius: size === 28 ? 8 : 7, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <Icon name={icon} size={Math.round(size * 0.56)} color={c.fg} />
    </View>
  );
}

/** v4.1 .stepper: the four dispatch steps joined by a vertical rail. */
export function DispatchSteps({ dispatch, now, indent = 0 }: { dispatch: DispatchProgressView; now: number; indent?: number }) {
  const p = usePalette();
  const rows = dispatchStepRows(dispatch, now);
  const knot = (state: string) => {
    if (state === 'done')
      return <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.t.accent, alignItems: 'center', justifyContent: 'center' }}><Icon name="Check" size={11} color={p.t.accentFg} /></View>;
    if (state === 'current')
      return <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: p.t.accent }} />;
    if (state === 'failed')
      return <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.t.warnSoft, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 11, fontWeight: '700', color: p.t.danger, lineHeight: 14 }}>!</Text></View>;
    return <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: p.t.dark ? p.t.faint : p.t.borderStrong }} />;
  };
  return (
    <View style={{ paddingLeft: indent }}>
      {rows.map((row, i) => {
        const last = i === rows.length - 1;
        // v4.1 .stp: done rows read in fg2, the current row in fg (name bold), todo/skipped faint.
        const nameColor = row.state === 'current' ? p.t.fg : row.state === 'failed' ? p.t.danger : row.state === 'todo' || row.state === 'skipped' ? p.t.faint : p.t.fg2;
        return (
          <View key={row.key} style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ width: 18, alignItems: 'center' }}>
              {knot(row.state)}
              {!last && <View style={{ flex: 1, width: 2, backgroundColor: row.state === 'done' ? p.t.accentLine : p.t.hairline, marginVertical: 2 }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, paddingBottom: last ? 0 : 12, flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
              <Text style={{ fontSize: 13, lineHeight: 18, color: nameColor, flexShrink: 1 }} numberOfLines={1}>
                <Text style={{ fontWeight: row.state === 'current' ? '600' : '400' }}>{row.name}</Text>
                {row.detail ? <Text style={{ color: row.state === 'current' ? p.t.fg2 : nameColor }}> · {row.detail}</Text> : null}
              </Text>
              {row.aside ? <Text style={{ fontSize: 13, lineHeight: 18, color: row.state === 'failed' ? p.t.danger : p.t.faint, flexShrink: 0, maxWidth: '45%', textAlign: 'right', fontVariant: ['tabular-nums'] }} numberOfLines={2}>{row.aside}</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function gitFactsShortText(f: { status: string; head: string | null; dirty: boolean | null; reason: string } | undefined): string {
  if (!f) return '未采集';
  if (f.status === 'not-applicable') return '不适用';
  if (f.status === 'unverified') return `未核对：${f.reason}`;
  return `${f.head ? f.head.slice(0, 7) : '—'} · ${f.dirty ? '有未提交改动' : '干净'}`;
}
