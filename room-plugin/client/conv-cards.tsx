import {lineColor} from './task-colors.ts';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Markdownish, Tile, fmtDuration, fmtTime, usePalette } from './ui.tsx';
import { Card, CardBody, CardFoot, CardHead, CardLine, MetaRow } from './card.tsx';
import { DispatchSteps } from './dispatch-steps.tsx';
import { DispatchDetail } from './dispatch-detail.tsx';
import { ChecksBadge } from './check-badge.tsx';
import { useLiveElapsed, useSecondTick } from './tick.ts';
import { actionText, dispatchOutcomeWord, dispatchSettled, fmtWait } from '../shared/core/dispatch-ui.ts';
import type { ControllerLineView, ControllerRoundView } from '../shared/core/controller-view.ts';

/**
 * v4.1 s7: the standalone room page's 对话 tab uses the same card anatomy as the host timeline
 * (room-card.tsx): a dispatch card per line while it is sent out, a delivery card per checked round.
 * They are read-mostly; decisions that need the room's sheets are passed in as callbacks.
 */

const tierSub = (round: ControllerRoundView): string => {
  const eff = round.config.alias ?? round.requestedTier ?? round.config.name, asked = round.requestedTier;
  return asked && asked !== eff ? `${eff}档（${asked}档改派）` : `${eff}档`;
};

export function ConvDispatchCard({ roomId, line, round, compact, onSheet }: { roomId: string; line: ControllerLineView; round: ControllerRoundView; compact?: boolean; onSheet: () => void }) {
  const p = usePalette();
  const d = round.dispatch;
  const live = d?.outcome === 'in_progress';
  const now = useSecondTick(live);
  const running = round.phase === 'running' || round.phase === 'permission';
  const elapsed = useLiveElapsed(round.elapsedMs, running && d?.outcome === 'sent', `${roomId}|${line.id}|${round.n}`);
  const anchor = d?.acceptedAt ? Date.parse(d.acceptedAt) : null;
  const failed = d?.steps.find(s => s.state === 'failed');
  const tone = !d ? 'muted' : d.outcome === 'failed' ? 'danger' : d.outcome === 'unknown' ? 'warn' : d.outcome === 'aborted' || d.outcome === 'rejected' ? 'muted' : 'accent';
  const word = d ? dispatchOutcomeWord(d.outcome) : round.sent ? '已送出' : '计划中';
  if (d?.outcome === 'sent' && dispatchSettled(round)) return (
    <CardLine testID={`conv-dispatch-${line.id}`} statusColor={lineColor(p.t,line,round)} icon="Send" tone="muted" text={p.narrow ? `${line.id} · ${line.title}` : `${line.id} 已送出 · ${line.title}`}
      meta={<Text style={[p.faint, { fontVariant: ['tabular-nums'] }]}>{line.done ? '完成' : round.label}{p.narrow ? '' : ` · 用时 ${fmtDuration(elapsed)}`}</Text>}
      action={<Button business={false} label="派活单" kind="ghost" size="sm" iconRight="ChevronRight" onPress={onSheet} testID={`dispatch-sheet-${line.id}`} />} />
  );
  const statusColor = lineColor(p.t,line,round);
  return (
    <Card statusColor={statusColor} testID={`conv-dispatch-${line.id}`} attn={d?.outcome === 'unknown'}>
      <CardBody compact={compact}>
        <CardHead icon={d?.outcome === 'failed' ? 'CircleAlert' : d?.outcome === 'aborted' ? 'X' : 'Send'} tone={tone} title={line.title}
          sub={<Text testID={`dispatch-word-${line.id}`}>{`${line.id} ${word} · ${tierSub(round)}`}</Text>}
          right={<View style={[p.row, { gap: 8 }]}>{live && anchor !== null && Number.isFinite(anchor) ? <Text style={[p.faint, { fontVariant: ['tabular-nums'] }]}>已等 {fmtWait(anchor, now)}</Text> : null}<Tile taskBoard provider={round.config.provider} size="sm" /></View>} />
        {live && d ? <DispatchSteps dispatch={d} now={now} /> : null}
        {d?.outcome === 'failed' && failed?.detail ? <Text style={[p.small, { color: p.t.danger }]}>{failed.detail}</Text> : null}
        {d?.outcome === 'unknown' ? <Text style={[p.small, { color: p.t.warn }]}>回执没到；不能按已送达看，核对后可按原编号重试。</Text> : null}
        {d?.outcome === 'sent' ? <>
          {round.action ? <Text style={[p.small, { color: p.t.fg2 }]} numberOfLines={2}>{running ? '在做：' : ''}{actionText(round.action)}</Text> : null}
          <MetaRow items={[<Text key="s" style={[p.faint, { color: statusColor, fontWeight: '600' }]}>{round.label}</Text>,
            round.elapsedMs > 0 || running ? <Text key="t" style={[p.faint, { fontVariant: ['tabular-nums'] }]}>{running ? '已运行' : '用时'} {fmtDuration(elapsed)}</Text> : null]} />
        </> : null}
      </CardBody>
      <CardFoot>
        {live ? <Text style={[p.faint, { flex: 1 }]}>通常 10 秒左右。关掉页面不影响派出。</Text> : <View style={{ flex: 1 }} />}
        <Button business={false} label="派活单" kind="ghost" iconRight="ChevronRight" onPress={onSheet} testID={`dispatch-sheet-${line.id}`} />
      </CardFoot>
    </Card>
  );
}

export function ConvDeliveryCard({ line, round, ts, compact, onReview, onRework, onFull }: {
  line: ControllerLineView; round: ControllerRoundView; ts: string; compact?: boolean;
  onReview: (() => void) | null; onRework: (() => void) | null; onFull: () => void;
}) {
  const p = usePalette();
  const [detail, setDetail] = useState(false);
  const checks = round.checks ?? [];
  const passed = checks.filter(c => c.status === 'passed').length;
  const allPass = checks.length > 0 && passed === checks.length;
  const provider = round.receipt?.actual?.provider ?? round.config.provider;
  const summary = round.report ? round.report.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 3).join(' ') : round.action;
  return (
    <Card statusColor={lineColor(p.t,line,round)} testID={`conv-delivery-${line.id}-${round.n}`} attn={!allPass}>
      <CardBody compact={compact}>
        <CardHead icon={allPass ? 'FileText' : 'TriangleAlert'} tone={allPass ? 'info' : 'warn'} title={line.title} sub={`${line.id} 交付 · ${fmtTime(ts)}`}
          right={checks.length ? <ChecksBadge checks={checks} testID={`conv-checks-${line.id}`} /> : null} />
        {summary ? <Markdownish text={summary} lines={2} color={p.t.fg2} /> : null}
        <MetaRow items={[<View key="m" style={[p.row, { gap: 6 }]}><Tile taskBoard provider={provider} size="xs" /><Text style={p.small}>{round.receipt?.actual?.displayName ?? round.config.name}</Text></View>,
          <Text key="r" style={p.small}>第 {round.n} 轮</Text>,
          <Text key="e" style={[p.small, { fontVariant: ['tabular-nums'] }]}>用时 {fmtDuration(round.elapsedMs)}</Text>]} />
        {detail ? <DispatchDetail receipt={round.receipt} gitPlanned={round.gitPlanned} gitEnded={round.gitEnded} /> : null}
      </CardBody>
      <CardFoot attn={!allPass}>
        {onReview ? <Button label="开终验" kind="primary" onPress={onReview} testID={`conv-review-${line.id}`} /> : null}
        {onRework ? <Button label="返工" onPress={onRework} /> : null}
        <Button business={false} label="回报全文" kind="ghost" onPress={onFull} />
        <View style={{ flex: 1 }} />
        <Button business={false} label={detail ? '收起' : '详情'} kind="ghost" iconRight={detail ? 'ChevronDown' : 'ChevronRight'} onPress={() => setDetail(!detail)} />
      </CardFoot>
    </Card>
  );
}
