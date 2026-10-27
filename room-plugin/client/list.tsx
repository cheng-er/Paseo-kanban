// Room list (审定稿 page 1, R35): one kind of room; each row says what the room waits for.
// Old discussion and implementation records sit in their own read-only card (R4). Tabs and the
// search keep the old 0.2 filtering and archive views (R46).
import { Icon, ScrollView, TextInput } from '@getpaseo/plugin/client/react-native';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { RoomSummary } from '../shared/core/view.ts';
import { useRoomList, type CatalogView } from './api.ts';
import { ago, Button, Pill, Seg, Stack, usePalette, type PressState } from './ui.tsx';

type Tab = 'active' | 'closed' | 'archived';

export function RoomList({ catalog, onOpen, onNew, pollMs }: { catalog: CatalogView | undefined; onOpen: (roomId: string) => void; onNew: () => void; pollMs: number }) {
  const p = usePalette();
  const list = useRoomList(pollMs);
  const all = list.data?.rooms ?? [];
  const [tab, setTab] = useState<Tab>('active');
  const [query, setQuery] = useState('');
  const matches = (r: RoomSummary) => {
    const q = query.trim().toLowerCase();
    return !q || `${r.shortName} ${r.projectDir}`.toLowerCase().includes(q);
  };
  const inTab = (r: RoomSummary, which: Tab) => which === 'archived' ? Boolean(r.archivedAt) : !r.archivedAt && (which === 'active' ? !r.closed : Boolean(r.closed));
  const rooms = useMemo(() => all.filter(r => !r.legacy && inTab(r, tab) && matches(r)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [all, tab, query]);
  const legacy = useMemo(() => all.filter(r => r.legacy && (tab === 'archived' ? Boolean(r.archivedAt) : !r.archivedAt) && matches(r)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [all, tab, query]);
  const activeCount = all.filter(r => !r.legacy && inTab(r, 'active')).length;
  const templateError = catalog && !catalog.templates.room?.ok ? catalog.templates.room?.error ?? '未加载' : null;
  const notices: { key: string; tone: 'danger' | 'warn'; text: string }[] = [];
  if (templateError) notices.push({ key: 'template', tone: 'danger', text: `房间模板配置错误，不能新建：${templateError}` });
  if (catalog?.capabilitiesError) notices.push({ key: 'caps', tone: 'danger', text: `能力表配置错误：${catalog.capabilitiesError}` });
  if (list.data?.archiveError) notices.push({ key: 'archive', tone: 'warn', text: '归档记录无法读取，已按未归档显示。' });
  if (list.data && list.data.worker !== 'connected') notices.push({ key: 'worker', tone: 'warn', text: '与守护进程断开，重连中。房间状态不变。' });
  if (list.error) notices.push({ key: 'error', tone: 'danger', text: `读不到房间列表：${String((list.error as Error).message ?? list.error)}` });
  for (const e of list.data?.loadErrors ?? []) notices.push({ key: `load-${e.roomId}`, tone: 'danger', text: `房间 ${e.roomId} 读取失败：${e.error}` });

  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.t.bg }} contentContainerStyle={{ paddingHorizontal: p.narrow ? 16 : 24, paddingVertical: p.narrow ? 16 : 24, gap: 18, maxWidth: 880, width: '100%', alignSelf: 'center' }} testID="room-list-page">
      <View style={[p.row, { gap: 12, flexWrap: 'wrap' }]}>
        <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
          <Text style={p.title} accessibilityRole="header">任务台</Text>
          <Text style={p.small}>多家 agent 一起讨论，需要时派一次活</Text>
        </View>
        <Button label="新建房间" icon="Plus" kind="primary" onPress={onNew} disabled={Boolean(templateError)} hint={templateError} testID="new-room" />
      </View>

      {notices.map(n => (
        <View key={n.key} testID={`list-notice-${n.key}`} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, backgroundColor: n.tone === 'danger' ? p.t.surface2 : p.t.warnSoft }}>
          <Text style={[p.small, { color: n.tone === 'danger' ? p.t.danger : p.t.warn }]}>{n.text}</Text>
        </View>
      ))}

      <View style={[p.row, { gap: 12, flexWrap: 'wrap' }]}>
        <Seg<Tab> testID="room-tabs" value={tab} onChange={setTab} options={[{ value: 'active', label: `进行中 · ${activeCount}` }, { value: 'closed', label: '已结束' }, { value: 'archived', label: '已归档' }]} />
        <View style={{ flex: 1 }} />
        <View style={[p.row, { minHeight: 38, minWidth: 210, flexGrow: p.narrow ? 1 : 0, borderWidth: 1, borderColor: p.t.border, borderRadius: 9, paddingHorizontal: 10, gap: 6 }]}>
          <Icon name="Search" size={15} color={p.t.faint} />
          <TextInput value={query} onChangeText={setQuery} placeholder="搜索房间名或项目" placeholderTextColor={p.t.faint} testID="room-search" accessibilityLabel="搜索房间名或项目"
            style={{ flex: 1, color: p.t.fg, fontSize: 15, paddingVertical: 6, outlineStyle: 'none', textAlignVertical: 'center' } as never} />
        </View>
      </View>

      <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 13, overflow: 'hidden' }} testID="room-list">
        {list.isLoading ? <Text style={[p.small, { padding: 16 }]}>正在读取房间…</Text> : null}
        {!list.isLoading && !rooms.length ? (
          <View style={{ alignItems: 'center', paddingVertical: 32, paddingHorizontal: 16, gap: 4 }} testID="room-list-empty">
            <Text style={p.strong}>{query.trim() ? '没有符合搜索的房间' : tab === 'active' ? '没有进行中的房间' : tab === 'closed' ? '没有已结束的房间' : '没有归档的房间'}</Text>
            <Text style={p.small}>{tab === 'active' && !query.trim() ? '新建一个房间，写下第一句话就开始讨论。' : '换个标签或搜索词看看。'}</Text>
          </View>
        ) : null}
        {rooms.map((r, i) => <Row key={r.roomId} room={r} first={i === 0} onOpen={onOpen} />)}
      </View>

      {legacy.length ? (
        <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 13, overflow: 'hidden' }} testID="legacy-card">
          <View style={[p.row, { paddingHorizontal: 16, paddingVertical: 11, borderBottomWidth: 1, borderColor: p.t.border, flexWrap: 'wrap' }]}>
            <Text style={p.strong}>旧版房间</Text>
            <Text style={p.small}>0.1 的结构化讨论与实施记录，只读</Text>
          </View>
          {legacy.map((r, i) => <Row key={r.roomId} room={r} first={i === 0} onOpen={onOpen} />)}
        </View>
      ) : null}
    </ScrollView>
  );
}

function Row({ room: r, first, onOpen }: { room: RoomSummary; first: boolean; onOpen: (roomId: string) => void }) {
  const p = usePalette();
  const meta = r.legacy ? `${r.projectName} · ${r.template === 'implementation' ? '实施' : '讨论'}${r.closed ? ' · 已结束' : ''}` : `${r.projectName}${r.openTaskN ? ` · 派活 ${r.openTaskN}` : ''}`;
  const pill = r.legacy ? { label: '只读', tone: 'plain' as const } : r.closed ? { label: r.closed === 'abandoned' ? '已放弃' : '已结束', tone: 'neutral' as const } : r.status;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${r.shortName}，${pill.label}`} onPress={() => onOpen(r.roomId)} testID={`room-row-${r.shortName}`}
      style={state => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderColor: p.t.border, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent', flexWrap: p.narrow ? 'wrap' : 'nowrap' })}>
      <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
        <Text style={p.strong} numberOfLines={1}>{r.shortName}</Text>
        <View style={[p.row, { gap: 8 }]}>
          {!r.legacy && r.providers.length ? <Stack size="sm" items={r.providers.map((provider, i) => ({ provider, label: r.participants[i] }))} /> : null}
          <Text style={[p.small, { flexShrink: 1 }]} numberOfLines={1}>{meta}</Text>
          {r.archivedAt ? <Text style={p.faint}>· 已归档</Text> : null}
        </View>
      </View>
      <Pill label={pill.label} tone={pill.tone} testID={`room-status-${r.shortName}`} />
      <Text style={[p.faint, { minWidth: 64, textAlign: 'right' }]}>{ago(r.updatedAt)}</Text>
    </Pressable>
  );
}
