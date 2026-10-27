import {useScrollAnchor} from './cached-ui.ts';
import {BusinessGate} from './ui.tsx';
// Old discussion and implementation records (R4, R43): shown read only with the record, 重新生成
// room.md and 归档. Nothing here dispatches; old events keep their old meaning.
import { ScrollView, useToast } from '@getpaseo/plugin/client/react-native';
import { Text, View } from 'react-native';
import type { LegacyView } from '../shared/core/view.ts';
import { useArchiveRoom, useExport } from './api.ts';
import { NoticeBanner } from './composer.tsx';
import { Button, DaySeparator, EventPill, fmtDay, fmtTime, Markdownish, Pill, Tile, usePalette } from './ui.tsx';

export function LegacyRoom({verified,view, onBack, narrow, worker }: {verified:()=>boolean;view: LegacyView; onBack: () => void; narrow: boolean; worker: string | null }) {
  const p=usePalette(),anchor=useScrollAnchor(view.roomId,'legacy','conversation');
  const toast = useToast();
  const exportRoom = useExport();
  const archiveRoom = useArchiveRoom();
  const who = (id: string | null) => view.participants.find(x => x.id === id) ?? null;
  let lastDay = '';
  let lastTs = view.createdAt;
  return (
    <BusinessGate disabled={!verified()}><View style={{ flex: 1 }} testID="legacy-room">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, flexShrink: 0, paddingLeft: narrow ? 8 : 12, paddingRight: narrow ? 8 : 14, paddingVertical: 6, borderBottomWidth: 1, borderColor: p.t.border, flexWrap: 'wrap' }}>
        <Button business={false} icon="ArrowLeft" kind="ghost" size="sm" onPress={onBack} a11yLabel="返回房间列表" testID="room-back" />
        <Text style={p.strong} numberOfLines={1} accessibilityRole="header">{view.shortName}</Text>
        {!narrow ? <Text style={p.faint} numberOfLines={1}>{view.projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}</Text> : null}
        <Pill label={`${view.templateName} · 只读`} tone="plain" testID="legacy-pill" />
        <View style={{ flex: 1 }} />
        <Button label="重新生成 room.md" icon="FileText" kind="ghost" size="sm" testID="legacy-export"
          onPress={() => {if(verified())void exportRoom(view.roomId).then(r => (r.ok ? toast.show('已重新生成 room.md', { variant: 'success' }) : toast.error(r.error ?? '生成失败')));}} />
        <Button label={view.archivedAt ? '取消归档' : '归档'} icon="Archive" kind="ghost" size="sm" testID="legacy-archive"
           onPress={() => {if(verified())void archiveRoom(view.roomId, !view.archivedAt).then(r => (r.ok ? toast.show(view.archivedAt ? '已取消归档' : '已归档；记录没有删', { variant: 'success' }) : toast.error(r.error ?? '归档失败')));}} />
      </View>
      <ScrollView ref={anchor.ref} {...anchor.props} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: narrow ? 14 : 24, paddingVertical: 20 }}>
        <View style={{ maxWidth: 930, width: '100%', alignSelf: 'center', gap: 18 }}>
          <NoticeBanner text={view.notice} />
          {worker && worker !== 'connected' ? <NoticeBanner text="与守护进程断开，重连中。" /> : null}
          {view.loadError ? <NoticeBanner text={view.loadError} /> : null}
          {view.messages.map(m => {
            const ts = m.ts || lastTs;
            lastTs = ts;
            const day = fmtDay(ts);
            const sep = day !== lastDay ? <DaySeparator key={`day-${m.seq}`} label={day} /> : null;
            lastDay = day;
            if (m.type === 'system') return <View key={m.seq+':'+m.type} onLayout={e=>anchor.onItemLayout(m.seq+':'+m.type,e.nativeEvent.layout.y)} style={{ gap: 18 }}>{sep}<EventPill icon="Info" text={m.text} /></View>;
            if (m.type === 'host') {
              return (
                <View key={m.seq+':'+m.type} onLayout={e=>anchor.onItemLayout(m.seq+':'+m.type,e.nativeEvent.layout.y)} style={{ gap: 18 }}>
                  {sep}
                  <View style={{ alignSelf: 'flex-end', maxWidth: narrow ? '92%' : '72%', alignItems: 'flex-end', gap: 4 }}>
                    <Text style={p.faint}>{m.kind} {m.to.map(id => who(id)?.label ?? id).join('、')} · {fmtTime(m.ts)}</Text>
                    <View style={{ backgroundColor: p.t.me, borderWidth: 1, borderColor: p.t.meLine, borderRadius: 15, borderBottomRightRadius: 5, paddingHorizontal: 13, paddingVertical: 9 }}>
                      <Markdownish text={m.text} />
                    </View>
                  </View>
                </View>
              );
            }
            const x = who(m.participantId);
            return (
              <View key={m.seq+':'+m.type} onLayout={e=>anchor.onItemLayout(m.seq+':'+m.type,e.nativeEvent.layout.y)} style={{ gap: 18 }}>
                {sep}
                <View style={{ flexDirection: 'row', gap: 11, maxWidth: narrow ? '100%' : '86%' }}>
                  <Tile provider={x?.provider ?? ''} label={x?.label} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={[p.row, { alignItems: 'baseline' }]}><Text style={p.strong}>{x?.label ?? m.participantId}</Text><Text style={p.faint}>{m.kind} · {fmtTime(m.ts)}</Text></View>
                    <Markdownish text={m.text} />
                  </View>
                </View>
              </View>
            );
          })}
          {view.diff ? (
            <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 12, padding: 14, gap: 4 }} testID="legacy-diff">
              <Text style={p.strong}>第 {view.diff.round} 轮验收前后的项目差异</Text>
              {view.diff.lines.map(line => <Text key={line} style={p.small}>{line}</Text>)}
            </View>
          ) : null}
          <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 12, padding: 14, gap: 6 }}>
            <Text style={p.strong}>记录文件</Text>
            {view.artifacts.map(a => <View key={a.path}><Text style={p.body}>{a.label}</Text><Text style={p.mono} selectable>{a.path}</Text></View>)}
          </View>
        </View>
      </ScrollView>
    </View></BusinessGate>
  );
}
