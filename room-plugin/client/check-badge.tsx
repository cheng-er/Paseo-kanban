import React, { useRef } from 'react';
import { Text, View, Pressable } from 'react-native';
import { Icon } from '@getpaseo/plugin/client/react-native';
import { usePalette, usePopover, type PressState } from './ui.tsx';
import { checkUiName, MAIN_GIT_CHECK } from '../shared/core/check-names.ts';
import type { FactCheck } from '../shared/core/controller.ts';

type Check = FactCheck;

/** v4.1 .badge: the「核对 x/y」pill; pressing opens the plugin Popover with the four checks. */
export function ChecksBadge({ checks, testID }: { checks: Check[]; testID?: string }) {
  const p = usePalette();
  const pop = usePopover();
  const passed = checks.filter(c => c.status === 'passed').length;
  const okAll = passed === checks.length && checks.length > 0;
  const bg = okAll ? p.t.okSoft : p.t.warnSoft, fg = okAll ? p.t.ok : p.t.warn;
  const anchor = useRef<View>(null);
  return (
    <View ref={anchor} collapsable={false}>
      <Pressable
        accessibilityRole="button" accessibilityLabel={`核对 ${passed}/${checks.length}，查看核对明细`} testID={testID}
        onPress={() => pop.open(anchor.current, 'right', 296, () => <ChecksPopover checks={checks} />, { plain: true, grow: true })}
        style={state => { const { hovered, pressed } = state as PressState; return [{ height: 22, borderRadius: 6, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: bg }, (hovered || pressed) && { opacity: 0.85 }]; }}
      >
        {okAll ? <Icon name="Check" size={13} color={fg} /> : null}
        <Text style={{ color: fg, fontSize: 13, lineHeight: 18, fontWeight: '600' }}>核对 {passed}/{checks.length}</Text>
      </Pressable>
    </View>
  );
}

/**
 * v4.1 .pop: one line per check; a failed or unverified check keeps its detail underneath, and the
 * Git check always says what it does not prove. Header count is a badge, like the card's.
 */
function ChecksPopover({ checks }: { checks: Check[] }) {
  const p = usePalette();
  const passed = checks.filter(c => c.status === 'passed').length;
  const okAll = passed === checks.length && checks.length > 0;
  const icon = (status: Check['status']) =>
    status === 'passed' ? <Icon name="Check" size={15} color={p.t.ok} />
      : status === 'failed' ? <Text style={{ width: 15, textAlign: 'center', color: p.t.danger, fontSize: 13, fontWeight: '700' }}>!</Text>
      : <Text style={{ width: 15, textAlign: 'center', color: p.t.faint, fontSize: 13, fontWeight: '700' }}>?</Text>;
  return (
    <View style={{ paddingVertical: 12, paddingHorizontal: 14, gap: 9 }} testID="checks-popover">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 13, lineHeight: 18, color: p.t.fg, fontWeight: '600' }}>插件机械核对</Text>
        <View style={{ flex: 1 }} />
        <View style={{ height: 22, borderRadius: 6, paddingHorizontal: 7, justifyContent: 'center', backgroundColor: okAll ? p.t.okSoft : p.t.warnSoft }}>
          <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: '600', color: okAll ? p.t.ok : p.t.warn, fontVariant: ['tabular-nums'] }}>{passed}/{checks.length}</Text>
        </View>
      </View>
      {checks.map(c => {
        const name = checkUiName(c.name);
        const note = c.status !== 'passed' ? c.detail : name === MAIN_GIT_CHECK ? '只比对 Git 状态清单，不证明文件内容没改过' : null;
        return (
          <View key={c.name} style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ marginTop: 1.5 }}>{icon(c.status)}</View>
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={{ fontSize: 13, lineHeight: 18, color: c.status === 'failed' ? p.t.danger : p.t.fg2 }}>{name}</Text>
              {note ? <Text style={p.faint}>{note}</Text> : null}
            </View>
          </View>
        );
      })}
      <Text style={[p.faint, { borderTopWidth: 1, borderTopColor: p.t.hairline, paddingTop: 9 }]}>机械核对通过 ≠ 任务合格；合格与否由终验判断。</Text>
    </View>
  );
}
