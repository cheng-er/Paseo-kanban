import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useCatalog } from './api.ts';
import { SurfaceBackContext, useSurfaceBack } from './back.ts';
import { useScreenDraft } from './drafts.ts';
import {useCachePartition} from './cache-scope.tsx';
import { RoomList } from './list.tsx';
import { NewRoom } from './new-room.tsx';
import { NewController } from './new-controller.tsx';
import { RoomScreen } from './room.tsx';
import { forgetSurfaceOrigin, observeSurfaceRoom, surfaceOrigin,observeButtonAgent } from './panel-target.ts';
import { BusinessGate,Button,PaletteProvider, PopoverHost } from './ui.tsx';

export function RoomsSurface({ theme, layout, navigation, host }: PluginSurfaceProps) {
  const { screen, setScreen, ready,error,retry,conflict,resolve } = useScreenDraft();
  const partition=useCachePartition();
  // 0.17.1: explicit room selection resets navigation even across an unmounted RoomScreen.
  const selectRoom=(roomId:string)=>{const slot=partition.controllerUi[roomId+':standalone'];if(slot)slot['v7-path']={};setScreen({kind:'room',roomId});};
  const catalog = useCatalog();
  const ui = catalog.data?.defaults.ui ?? { roomPollMs: 2000, listPollMs: 10000, sidebarPollMs: 60000, displayChars: 4000 };
  // R265: Android Back from a room or the new-room form goes to the list; on the list it is the host's.
  const back = useSurfaceBack(ready ? screen.kind : 'list', () => setScreen({ kind: 'list' }));
  // 0.14.2: on the phone「在讨论室里看」lands here instead of a panel tab; show the room it asked for.
  const show = useRef(selectRoom); show.current = selectRoom;
  useEffect(() => ready ? observeSurfaceRoom(host.id, roomId => show.current(roomId)) : undefined, [ready, host.id]);
  // Leaving for a host page (打开原生会话…) may leave this surface mounted underneath: Back is the host's until a touch comes back here.
  const nav = useMemo(() => navigation && {
    ...navigation,
    openAgent: (input: { agentId: string }) => { back.away(); navigation.openAgent(input); },
    openWorkspace: (input: { workspaceId: string }) => { back.away(); navigation.openWorkspace(input); },
  }, [navigation, back]);
  useEffect(()=>nav?observeButtonAgent(host.id,agentId=>nav.openAgent({agentId})):undefined,[host.id,nav]);
  // 0.14.4: opened from a conversation (narrow window or phone) — the page's way back is that conversation.
  const returnTo = (agentId: string | null) => agentId && nav ? () => nav.openAgent({ agentId }) : undefined;
  return (
    <PaletteProvider theme={theme} narrow={layout.compact}>
      <SurfaceBackContext.Provider value={back}><PopoverHost>
        <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }} onTouchStart={back.touched}>
          {!ready?<View testID="rooms-skeleton" style={{padding:16,gap:12}}><Text style={{color:theme.colors.foregroundMuted}}>正在读取任务台…</Text><View style={{height:64,backgroundColor:theme.colors.surface1,borderRadius:10}}/><View style={{height:64,backgroundColor:theme.colors.surface1,borderRadius:10}}/></View>:null}
          {error?<View style={{padding:12,gap:8}}><Text style={{color:theme.colors.statusDanger}}>页面读取或保存失败：{error}</Text><Button label="重试" kind="ghost" onPress={retry}/></View>:null}
          {conflict?<View style={{padding:12,gap:8}}><Text style={{color:theme.colors.statusWarning}}>另一个窗口更新了页面，未保存的导航已保留。</Text><Button label="用我的页面覆盖" onPress={()=>void resolve('overwrite')}/><Button label="采用另一个窗口" onPress={()=>void resolve('discard')}/></View>:null}
          {catalog.error ? <Text style={{ color: theme.colors.statusDanger, padding: 16, fontSize: 15 }}>读不到任务台插件配置：{String((catalog.error as Error).message ?? catalog.error)}</Text> : null}
          {ready && screen.kind === 'list' ? <RoomList catalog={catalog.data} pollMs={ui.listPollMs} onOpen={roomId => { forgetSurfaceOrigin(host.id); selectRoom(roomId); }} onNew={() => setScreen({ kind: 'new' })} /> : null}
          {ready && screen.kind === 'new' && catalog.data ? <BusinessGate disabled={!catalog.isFetchedAfterMount||!!catalog.error}><NewRoomKind catalog={catalog.data} onCancel={() => setScreen({ kind: 'list' })} onCreated={roomId => setScreen({ kind: 'room', roomId })} /></BusinessGate> : null}
          {ready && screen.kind === 'room' ? (
            <RoomScreen hostId={host.id} roomId={screen.roomId} compact={layout.compact} navigation={nav} pollMs={ui.roomPollMs} onBack={() => { forgetSurfaceOrigin(host.id); setScreen({ kind: 'list' }); }} onMissing={() => setScreen({ kind: 'list' })} onReturn={returnTo(surfaceOrigin(host.id, screen.roomId))} />
          ) : null}
        </View>
      </PopoverHost></SurfaceBackContext.Provider>
    </PaletteProvider>
  );
}

/** 0.15: new rooms are 任务台 only; 多方讨论 stays readable from the list but is no longer offered here. */
function NewRoomKind(props: Parameters<typeof NewRoom>[0]) {
  return <View style={{flex:1}}><NewController {...props}/></View>;
}
