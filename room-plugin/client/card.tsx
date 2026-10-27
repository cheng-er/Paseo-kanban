import { Fragment, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Icon } from '@getpaseo/plugin/client/react-native';
import { usePalette } from './ui.tsx';
import { CardIcon, type Tone } from './dispatch-steps.tsx';

/** v4.1 .card: flat bordered surface card; `attn` paints the warn border (and footer's top hair). */
export function Card({ attn, children, testID, compact, statusColor }: { statusColor?: string; attn?: boolean; children: ReactNode; testID?: string; compact?: boolean }) {
  const p = usePalette();
  return (
    <View testID={testID} style={{ borderWidth: 1, borderColor: attn ? p.t.warnLine : p.t.border, borderRadius: statusColor?10:12, backgroundColor: p.t.bg, overflow: 'hidden', alignSelf: 'stretch' }}>
      {children}
    </View>
  );
}

export function CardBody({ children, compact }: { children: ReactNode; compact?: boolean }) {
  return <View style={{ paddingHorizontal: compact ? 14 : 16, paddingTop: compact ? 12 : 14, paddingBottom: compact ? 10 : 12, gap: 10 }}>{children}</View>;
}

/** v4.1 .hd: icon square + title/subtitle + right-side slot (badge, provider tile, wait text). */
export function CardHead({ icon, tone, title, sub, right }: { icon: string; tone: Tone; title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
      <CardIcon icon={icon} tone={tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={p.strong} numberOfLines={2}>{title}</Text>
        {sub ? <Text style={p.faint} numberOfLines={2}>{sub}</Text> : null}
      </View>
      {right}
    </View>
  );
}

/** v4.1 .ft: hairline-separated action row; children are Buttons/spacers. */
export function CardFoot({ children, attn }: { children: ReactNode; attn?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: attn ? p.t.warnLine : p.t.hairline, paddingVertical: 10, paddingRight: 12, paddingLeft: 16, flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {children}
    </View>
  );
}

/** 0.14.1: a settled card folded to one line: small icon, one-line text, muted facts, one action. */
export function CardLine({ icon, tone, text, meta, action, children, testID, statusColor }: { statusColor?: string; icon: string; tone: Tone; text: string; meta?: ReactNode; action?: ReactNode; children?: ReactNode; testID?: string }) {
  const p = usePalette();
  return (
    <Card testID={testID} statusColor={statusColor}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 6, paddingLeft: 12, paddingRight: 8 }}>
        <CardIcon icon={icon} tone={tone} size={22} />
        <Text style={[p.small, { flex: 1, minWidth: 0, color: p.t.fg2 }]} numberOfLines={1}>{text}</Text>
        {meta}
        {action}
      </View>
      {children}
    </Card>
  );
}

/** v4.1 .meta: a row of muted facts separated by faint dots. */
export function MetaRow({ items }: { items: ReactNode[] }) {
  const p = usePalette();
  const out: ReactNode[] = [];
  items.filter(Boolean).forEach((item, i) => {
    if (i) out.push(<Text key={`sep-${i}`} style={{ color: p.t.faint, fontSize: 13, lineHeight: 18 }}>·</Text>);
    out.push(<Fragment key={`item-${i}`}>{item}</Fragment>);
  });
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{out}</View>;
}

/** v4.1 .det: two-column key/value fact table (dispatch detail). */
export function DetailGrid({ rows }: { rows: { k: string; v: ReactNode; mono?: boolean }[] }) {
  const p = usePalette();
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.hairline, borderRadius: 10, backgroundColor: p.t.surface, paddingVertical: 10, paddingHorizontal: 12, gap: 6 }}>
      {rows.map(row => (
        <View key={row.k} style={{ flexDirection: 'row', gap: 12 }}>
          <Text style={[p.faint, { width: 64, flexShrink: 0 }]}>{row.k}</Text>
          <Text style={[row.mono ? p.mono : p.small, { flex: 1, color: p.t.fg2 }]} selectable>{row.v}</Text>
        </View>
      ))}
    </View>
  );
}

/** v4.1 .dev: the pale-yellow deviation note inside the detail. */
export function DeviationNote({ text }: { text: string }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: p.t.warnSoft, borderRadius: 8, paddingVertical: 7, paddingHorizontal: 9 }}>
      <View style={{ paddingTop: 1.5 }}><Icon name="Info" size={15} color={p.t.warn} /></View>
      <Text style={[p.faint, { color: p.t.warn, flex: 1 }]}>{text}</Text>
    </View>
  );
}
