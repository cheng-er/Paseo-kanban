import {blend,readable} from './task-colors.ts';
// UI kit on React Native primitives, following 讨论室界面审定稿.html (R34). Colours come from
// PluginTheme; the soft and strong variants are mixed from those tokens. The provider tiles are
// the one fixed palette (the vendors' own marks, S3). Three type sizes only: 15 body, 13 auxiliary,
// 18 title.
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, Modal, ScrollView, TextInput } from '@getpaseo/plugin/client/react-native';
import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Keyboard, Platform, Pressable, Text, View, type LayoutChangeEvent, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import { useBackClose } from './back.ts';
import { EDGE, placePopover, type Rect } from './popover-place.ts';
import { boardProviderColors, boardTokens } from './task-colors.ts';
import { PROVIDER_PNG } from './provider-png.ts';
import { providerDisplayName } from '../shared/core/provider-policy.ts';
import { segKey, segTabStop } from './seg-key.ts';
import { CacheScopeProvider, useOptionalCachePartition } from './cache-scope.tsx';

type PluginTheme = PluginSurfaceProps['theme'];
export type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };

// r2 s4②: like :focus-visible — the focus ring is for keyboard users only. A mouse or touch press
// also focuses the control on web, and the ring then lingers after the click. RN's window has no
// addEventListener, so this only arms where a DOM document exists.
let keyboardModality = false;
const doc = (globalThis as { document?: { addEventListener?: (type: string, fn: (e: { key?: string }) => void, capture?: boolean) => void } }).document;
if (typeof doc?.addEventListener === 'function') {
  doc.addEventListener('keydown', e => { if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ' || e.key?.startsWith('Arrow')) keyboardModality = true; }, true);
  doc.addEventListener('pointerdown', () => { keyboardModality = false; }, true);
}
/** Whether a focused control should draw its focus ring. Exported for tests. */
export const showFocusRing = (focused: boolean | undefined): boolean => !!focused && keyboardModality;

// ------------------------------------------------------------------ colour helpers

function rgbOf(color: string): [number, number, number] | null {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map(x => x + x).join('') : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function alpha(color: string, a: number): string {
  const c = rgbOf(color);
  return c ? `rgba(${c[0]},${c[1]},${c[2]},${a})` : color;
}

/** `a` weighted by t over `b`, opaque. */
export function mix(a: string, b: string, t: number): string {
  const x = rgbOf(a);
  const y = rgbOf(b);
  if (!x || !y) return a;
  const ch = (i: number) => Math.round(x[i] * t + y[i] * (1 - t));
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}

function isDark(color: string): boolean {
  const c = rgbOf(color);
  return c ? (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) < 128 : false;
}

// ------------------------------------------------------------------ palette

export interface Tokens {
  dark: boolean;
  bg: string; surface: string; surface2: string; hover: string; border: string; borderStrong: string;
  fg: string; fg2: string; muted: string; faint: string;
  accent: string; accentHover: string; accentFg: string; accentSoft: string; accentLine: string;
  warn: string; warnSoft: string; warnLine: string; danger: string; ok: string; okSoft: string;
  /** A lighter separator than border — the v4.1 hair between card body and footer. */
  hairline: string;
  me: string; meLine: string; scrim: string;
  /** 0.9 原型: the blue of 请教 and the 已读 line, the lavender of 附带 (fixed, like the provider tiles). */
  info: string; infoSoft: string; infoLine: string; lav: string;
}

export interface Palette {
  t: Tokens;
  narrow: boolean;
  body: TextStyle; strong: TextStyle; small: TextStyle; faint: TextStyle; title: TextStyle; mono: TextStyle;
  row: ViewStyle;
}

const Ctx = createContext<Palette | null>(null);
export const usePalette = () => useContext(Ctx)!;
const BusinessDisabled=createContext(false);
export function BusinessGate({disabled,children}:{disabled:boolean;children:ReactNode}){return <BusinessDisabled.Provider value={disabled}>{children}</BusinessDisabled.Provider>;}
const TaskBoardStyleContext=createContext(false);
// 0.17.0: flat task-board controls must not change legacy rooms or the room list.
export function TaskBoardStyleScope({children,narrow}:{children:ReactNode;narrow?:boolean}){
 const palette=usePalette(),nested=useContext(TaskBoardStyleContext),value=useMemo(()=>{
  if(nested)return narrow===undefined?palette:{...palette,narrow};
  const t=boardTokens(palette.t);
  return {...palette,t,narrow:narrow??palette.narrow,body:{...palette.body,color:t.fg},strong:{...palette.strong,color:t.fg},small:{...palette.small,color:t.muted},faint:{...palette.faint,color:t.faint},mono:{...palette.mono,color:t.fg2}};
 },[palette,narrow,nested]);
 return <TaskBoardStyleContext.Provider value><Ctx.Provider value={value}>{children}</Ctx.Provider></TaskBoardStyleContext.Provider>;
}

export function PaletteProvider({ theme, narrow, children }: { theme: PluginTheme; narrow: boolean; children: ReactNode }) {
  const value = useMemo<Palette>(() => {
    const c = theme.colors;
    const dark = isDark(c.surface0);
    const t: Tokens = {
      dark,
      bg: c.surface0, surface: c.surface1, surface2: c.surface2, hover: c.surface2, border: c.border, borderStrong: mix(c.foreground, c.border, dark ? 0.14 : 0.12),
      fg: c.foreground, fg2: mix(c.foreground, c.surface0, 0.84), muted: c.foregroundMuted, faint: mix(c.foregroundMuted, c.surface0, 0.7),
      accent: c.accent, accentHover: mix(c.accent, dark ? '#ffffff' : '#000000', 0.9), accentFg: c.accentForeground,
      accentSoft: alpha(c.accent, dark ? 0.13 : 0.09), accentLine: alpha(c.accent, dark ? 0.35 : 0.28),
      warn: c.statusWarning, warnSoft: alpha(c.statusWarning, dark ? 0.12 : 0.11), warnLine: alpha(c.statusWarning, 0.35), danger: c.statusDanger, ok: c.statusSuccess,
      okSoft: alpha(c.statusSuccess, dark ? 0.14 : 0.1), hairline: alpha(c.foreground, dark ? 0.1 : 0.06),
      me: mix(c.accent, c.surface0, dark ? 0.1 : 0.07), meLine: mix(c.accent, c.surface0, dark ? 0.18 : 0.15),
      scrim: dark ? 'rgba(0,0,0,0.5)' : 'rgba(16,18,24,0.32)',
      info: dark ? '#7fa6f0' : '#2f63c7', infoSoft: dark ? 'rgba(127,166,240,0.12)' : 'rgba(47,99,199,0.09)', infoLine: dark ? 'rgba(127,166,240,0.35)' : 'rgba(47,99,199,0.3)', lav: dark ? '#b39cf0' : '#7c5cc4',
    };
    return {
      t, narrow,
      body: { color: t.fg, fontSize: 15, lineHeight: 22 },
      strong: { color: t.fg, fontSize: 15, lineHeight: 22, fontWeight: '600' },
      small: { color: t.muted, fontSize: 13, lineHeight: 18 },
      faint: { color: t.faint, fontSize: 13, lineHeight: 18 },
      title: { color: t.fg, fontSize: 18, lineHeight: 26, fontWeight: '600' },
      mono: { color: t.fg2, fontSize: 13, lineHeight: 18, fontFamily: 'Cascadia Mono, Consolas, monospace' },
      row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    };
  }, [theme, narrow]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ------------------------------------------------------------------ primitives

export type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ label, icon, iconRight, kind = 'secondary', size = 'md', onPress, disabled, testID, hint, a11yLabel, style,business=true,busy,done,onPressIn,onPressOut }: {
  label?: string; icon?: string; iconRight?: string; kind?: ButtonKind; size?: 'md' | 'sm'; onPress: () => void; disabled?: boolean; testID?: string; hint?: string | null; a11yLabel?: string; style?: StyleProp<ViewStyle>;business?:boolean;busy?:boolean;done?:boolean;onPressIn?:()=>void;onPressOut?:()=>void;
}) {
  const { t, narrow } = usePalette();
  const taskBoardStyle=useContext(TaskBoardStyleContext);
  const businessDisabled=useContext(BusinessDisabled);disabled=Boolean(disabled||business&&businessDisabled);
  // v4.1 U7: phones keep a 32px touch height even for small buttons.
  const h = size === 'sm' && !narrow ? 28 : 32;
  const iconOnly = !label;
  // A disabled secondary button loses its white face as well as its opacity, so it does not read as clickable (E3).
  const flat = disabled && kind === 'secondary';
  // F2-m7: danger is a real filled button, not a bare red link.
  const fg = flat ? t.faint : kind === 'primary' ? t.accentFg : kind === 'danger' ? '#ffffff' : kind === 'secondary' ? t.fg : t.muted;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={a11yLabel ?? label} accessibilityHint={hint ?? undefined} accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled} onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut} testID={testID}
      style={state => {
        const { pressed, focused } = state as PressState, hovered = !taskBoardStyle&&(state as PressState).hovered;
        const bg = flat ? t.surface2 : kind === 'primary' ? (hovered ? t.accentHover : t.accent) : kind === 'danger' ? (hovered ? mix(t.danger, '#000000', 0.16) : t.danger) : kind === 'secondary' ? (hovered ? t.hover : t.bg) : hovered ? t.hover : 'transparent';
        return [{
          height: h, minWidth: iconOnly ? h : undefined, paddingHorizontal: iconOnly ? 0 : size === 'sm' ? (taskBoardStyle?12:9) : 13, borderRadius: size === 'sm' ? 7 : 9,
          flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
          backgroundColor: bg, borderWidth: 1, borderColor: showFocusRing(focused) ? t.accent : kind === 'secondary' ? t.border : 'transparent',
          opacity: flat ? 1 : disabled ? 0.45 : pressed ? 0.85 : 1,
        }, style];
      }}
    >
      {busy?<ActivityIndicator size="small" color={fg}/>:done?<Icon name="Check" size={15} color={fg}/>:<>{icon ? <Icon name={icon} size={15} color={fg} /> : null}
      {label ? <Text style={{ color: fg, fontSize: 13, lineHeight: 18, fontWeight: kind === 'ghost' ? '500' : '600' }} numberOfLines={1}>{label}</Text> : null}
      {iconRight ? <Icon name={iconRight} size={14} color={fg} /> : null}</>}
    </Pressable>
  );
}

/** 0.9 原型 .tg: a message tag — 请教 (blue), 独立意见 (grey), 在原生会话里 (muted). */
export function Tag({ label, tone, testID }: { label: string; tone: 'ask' | 'solo' | 'nat'; testID?: string }) {
  const { t } = usePalette();
  const color = tone === 'ask' ? t.info : tone === 'solo' ? t.fg2 : t.muted;
  return (
    <View testID={testID} style={{ height: 22, paddingHorizontal: 7, borderRadius: 6, justifyContent: 'center', backgroundColor: tone === 'ask' ? t.infoSoft : t.surface2 }}>
      <Text style={{ color, fontSize: 13, lineHeight: 18, fontWeight: '700' }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export function tagTone(label: string): 'ask' | 'solo' | 'nat' {
  return label.startsWith('请教') ? 'ask' : label.startsWith('独立意见') ? 'solo' : 'nat';
}

/** 约 2.3 万字 / 约 1,300 字 / 26 字 — the prototype's way of saying a size. */
export function approxChars(n: number): string {
  if (n >= 10_000) return `约 ${(Math.round(n / 1000) / 10).toFixed(n >= 1_000_000 ? 0 : 1)} 万字`;
  if (n >= 1_000) return `约 ${(Math.round(n / 100) * 100).toLocaleString('en-US')} 字`;
  return `${n} 字`;
}

/** 60 万 / 6.6 万 — tokens the way the swap reminder says them. */
export function wan(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000) / 10} 万`;
  return n.toLocaleString('en-US');
}

export type PillTone = 'neutral' | 'active' | 'attn' | 'plain';

export function Pill({ label, tone = 'neutral', testID }: { label: string; tone?: PillTone; testID?: string }) {
  const { t } = usePalette();
  const color = tone === 'attn' ? t.warn : tone === 'active' ? t.accent : t.muted;
  const bg = tone === 'attn' ? t.warnSoft : tone === 'active' ? t.accentSoft : t.surface2;
  return (
    <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 24, paddingHorizontal: 9, borderRadius: 999, backgroundColor: bg, flexShrink: 1 }}>
      {tone !== 'plain' ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} /> : null}
      <Text style={{ color, fontSize: 13, lineHeight: 18, fontWeight: '600' }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const TILE_SIZE = { xs: 18, s: 20, sm: 22, md: 28, lg: 32 } as const;
export type TileStatus = 'idle' | 'busy' | 'off' | null;

export function providerColors(t: Tokens, provider: string): { bg: string; fg: string } {
  if (provider === 'claude') return t.dark ? { bg: '#3a2820', fg: '#e3895f' } : { bg: '#f7e9e0', fg: '#d97757' };
  if (provider === 'kimi') return { bg: t.dark ? '#232a36' : '#ebeff6', fg: t.fg };
  return { bg: t.surface2, fg: t.fg };
}

/** An official provider mark in a rounded square; `host` is the room host (你). */
export function Tile({ provider, size = 'md', status = null, dashed, label, testID, taskBoard=false }: { taskBoard?: boolean; provider: string | 'host'; size?: keyof typeof TILE_SIZE; status?: TileStatus; dashed?: boolean; label?: string; testID?: string }) {
  const { t } = usePalette();
  const px = TILE_SIZE[size];
  const taskBoardStyle=useContext(TaskBoardStyleContext);
  const colors = provider === 'host' ? { bg: t.fg, fg: t.bg } : taskBoardStyle || taskBoard ? boardProviderColors(t, provider) : providerColors(t, provider);
  const uri = provider === 'host' ? null : PROVIDER_PNG[provider];
  const dot = status === 'idle' ? t.accent : status === 'busy' ? t.warn : status === 'off' ? t.faint : null;
  return (
    <View testID={testID} accessibilityLabel={label ?? (provider === 'host' ? 'host' : providerDisplayName(provider))}
      style={{ width: px, height: px, borderRadius: Math.round(px * 0.27), backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', borderWidth: dashed ? 1.5 : 0, borderStyle: 'dashed', borderColor: t.borderStrong }}>
      {uri ? <Image source={{ uri }} style={{ width: Math.round(px * 0.62), height: Math.round(px * 0.62), tintColor: colors.fg }} accessibilityLabel={label ?? provider} />
        : <Text style={{ color: colors.fg, fontSize: 13, fontWeight: '700' }}>{provider === 'host' ? '你' : (label ?? provider).slice(0, 1).toUpperCase()}</Text>}
      {dot ? <View style={{ position: 'absolute', right: -3, bottom: -3, width: Math.max(9, Math.round(px * 0.36)), height: Math.max(9, Math.round(px * 0.36)), borderRadius: 99, borderWidth: 2, borderColor: t.bg, backgroundColor: dot }} /> : null}
    </View>
  );
}

/** 审定稿 .switch: a labelled track toggle (the composer's 先让一家写任务说明). */
export function Switch({ on, onChange, label, disabled, testID }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; testID?: string }) {
  const { t } = usePalette();
  return (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: on, disabled: Boolean(disabled) }} accessibilityLabel={label} disabled={disabled} onPress={() => onChange(!on)} testID={testID}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7, opacity: disabled ? 0.45 : 1 }}>
      <View style={{ width: 33, height: 19, borderRadius: 999, backgroundColor: on ? t.accent : t.borderStrong, justifyContent: 'center', padding: 2 }}>
        <View style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: t.bg, transform: [{ translateX: on ? 14 : 0 }], boxShadow: '0 1px 2px rgba(0,0,0,0.2)' } as ViewStyle} />
      </View>
      <Text style={{ color: t.fg2, fontSize: 13, lineHeight: 18 }} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

export function Stack({ items, size = 'md' }: { items: { provider: string; status?: TileStatus; dashed?: boolean; label?: string }[]; size?: keyof typeof TILE_SIZE }) {
  const { t } = usePalette();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {items.map((x, i) => (
        <View key={i} style={{ marginLeft: i === 0 ? 0 : -4, borderRadius: 9, borderWidth: 2, borderColor: t.bg }}>
          <Tile provider={x.provider} size={size} status={x.status} dashed={x.dashed} label={x.label} />
        </View>
      ))}
    </View>
  );
}

export function ToggleChip({ label, provider, on, onPress, disabled, hint, testID, dashed }: { label: string; provider?: string; on: boolean; onPress: () => void; disabled?: boolean; hint?: string | null; testID?: string; dashed?: boolean }) {
  const { t } = usePalette();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: Boolean(disabled) }} {...{ 'aria-checked': on } as {}} accessibilityHint={hint ?? undefined} disabled={disabled} onPress={onPress} testID={testID}
      style={state => {
        const { hovered, focused } = state as PressState;
        return {
          height: 30, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: provider ? 4 : 10, paddingRight: 10, borderRadius: 8,
          borderWidth: 1, borderStyle: dashed ? 'dashed' : 'solid', borderColor: showFocusRing(focused) ? t.accent : on ? t.accentLine : t.border,
          backgroundColor: on ? t.accentSoft : hovered ? t.hover : t.bg, opacity: disabled ? 0.45 : 1,
        };
      }}>
      {provider ? <Tile provider={provider} size="sm" /> : null}
      <Text style={{ color: on ? t.fg : t.fg2, fontSize: 13, lineHeight: 18, fontWeight: on ? '600' : '400' }} numberOfLines={1}>{label}</Text>
      {on ? <Icon name="Check" size={13} color={t.accent} /> : null}
    </Pressable>
  );
}

/** `compact` (0.9.1, R261: phone widths): tighter options and no icons. */
export function Seg<T extends string>({ options, value, onChange, testID, compact }: { options: { value: T; label: string; icon?: string; disabled?: boolean; hint?: string }[]; value: T; onChange: (v: T) => void; testID?: string; compact?: boolean }) {
  const { t } = usePalette();
  const refs = useRef<Partial<Record<T, { focus(): void; contains?(el: unknown): boolean } | null>>>({});
  // One tab stop for the whole group (roving tabindex); arrows move and select, space/enter confirm.
  // RNW's Pressable swallows key handlers, so the group View listens for bubbled keydowns.
  const stop = segTabStop(options, value);
  const keyDown = (e: { nativeEvent?: { key?: string; target?: unknown }; key?: string; target?: unknown; preventDefault?: () => void }) => {
    const native = e.nativeEvent ?? {};
    const target = native.target ?? e.target;
    const from = options.find(o => { const el = refs.current[o.value]; return el === target || (el as { contains?(x: unknown): boolean } | null)?.contains?.(target); });
    if (!from) return;
    const act = segKey(options, from.value, (native as { key?: string }).key ?? e.key ?? '');
    if (!act) return;
    e.preventDefault?.();
    onChange(act.value);
    if (act.focus) refs.current[act.value]?.focus();
  };
  return (
    <View testID={testID} accessibilityRole="radiogroup" {...{ onKeyDown: keyDown } as {}} style={{ flexDirection: 'row', padding: 2, gap: 2, borderRadius: 9, backgroundColor: t.surface2, alignSelf: 'flex-start' }}>
      {options.map(o => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} ref={(el: unknown) => { refs.current[o.value] = el as { focus(): void; contains?(x: unknown): boolean } | null; }} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: Boolean(o.disabled) }} {...{ 'aria-checked': on } as {}} accessibilityHint={o.hint} disabled={o.disabled} tabIndex={o.value === stop ? 0 : -1} onPress={() => onChange(o.value)} testID={testID ? `${testID}-${o.value}` : undefined}
            style={{ height: 26, paddingHorizontal: compact ? 8 : 10, borderRadius: 7, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: on ? t.bg : 'transparent', opacity: o.disabled ? 0.45 : 1, boxShadow: on ? '0 1px 2px rgba(0,0,0,0.08)' : undefined } as ViewStyle}>
            {o.icon && !compact ? <Icon name={o.icon} size={13} color={on ? t.fg : t.muted} /> : null}
            <Text style={{ color: on ? t.fg : t.muted, fontSize: 13, lineHeight: 18, fontWeight: on ? '600' : '400' }} numberOfLines={1}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** R86: another window saved this draft first; the host picks whose copy wins. */
export function DraftConflictBanner({ onOverwrite, onDiscard, busy }: { onOverwrite: () => void; onDiscard: () => void; busy?: boolean }) {
  const p = usePalette();
  return (
    <View testID="draft-conflict" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft, flexWrap: 'wrap' }}>
      <Icon name="CircleAlert" size={17} color={p.t.warn} />
      <Text style={[p.small, { flex: 1, minWidth: 160 }]}>另一个窗口改过这份草稿。</Text>
      <View style={[p.row, { gap: 6 }]}>
        <Button label="用我这份覆盖" kind="secondary" size="sm" disabled={busy} onPress={onOverwrite} testID="draft-conflict-overwrite" />
        <Button label="放弃我的改动" kind="secondary" size="sm" disabled={busy} onPress={onDiscard} testID="draft-conflict-discard" />
      </View>
    </View>
  );
}

export function Field(props: TextInputProps & { testID?: string; grow?: boolean }) {
  const { t } = usePalette();
  const [focused, setFocused] = useState(false);
  const { style, multiline, ...rest } = props;
  return (
    <TextInput {...rest} multiline={multiline} placeholderTextColor={t.faint}
      onFocus={e => { setFocused(true); props.onFocus?.(e); }} onBlur={e => { setFocused(false); props.onBlur?.(e); }}
      style={[{ color: t.fg, backgroundColor: t.bg, borderColor: focused ? t.accentLine : t.border, borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, paddingVertical: multiline ? 8 : 0, height: multiline ? undefined : 34, fontSize: 15, lineHeight: 22, textAlignVertical: multiline ? 'top' : 'center', outlineStyle: 'none' } as unknown as TextStyle, style]} />
  );
}

export function Check({ on, label, onPress, testID, disabled }: { on: boolean; label: string; onPress: () => void; testID?: string; disabled?: boolean }) {
  const p = usePalette();
  return (
    <Pressable {...{ 'aria-checked': on } as {}} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: Boolean(disabled) }} onPress={onPress} disabled={disabled} testID={testID} style={[p.row, { opacity: disabled ? 0.45 : 1 }]}>
      <View style={{ width: 16, height: 16, borderRadius: 4, borderWidth: 1.5, borderColor: on ? p.t.accent : p.t.borderStrong, backgroundColor: on ? p.t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
        {on ? <Icon name="Check" size={12} color={p.t.accentFg} /> : null}
      </View>
      <Text style={[p.body, { color: p.t.fg2, flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  );
}

export function VSep() {
  const { t } = usePalette();
  return <View style={{ width: 1, height: 20, backgroundColor: t.border }} />;
}

export function Dots() {
  const { t } = usePalette();
  return (
    <View style={{ flexDirection: 'row', gap: 3 }}>
      {[0.9, 0.6, 0.35].map((o, i) => <View key={i} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: t.warn, opacity: o }} />)}
    </View>
  );
}

export function EventPill({ icon, text, testID }: { icon: string; text: string; testID?: string }) {
  const p = usePalette();
  return (
    <View testID={testID} style={{ alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, paddingVertical: 4, borderRadius: 999, backgroundColor: p.t.surface2, maxWidth: '100%' }}>
      <Icon name={icon} size={14} color={p.t.faint} />
      <Text style={[p.small, { flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

export function DaySeparator({ label }: { label: string }) {
  const p = usePalette();
  return (
    <View style={[p.row, { gap: 12 }]}>
      <View style={{ flex: 1, height: 1, backgroundColor: p.t.border }} />
      <Text style={p.faint}>{label}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: p.t.border }} />
    </View>
  );
}

export function Meter({ value, max }: { value: number; max: number }) {
  const { t } = usePalette();
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  const color = ratio >= 1 ? t.danger : ratio > 0.8 ? t.warn : t.accent;
  return (
    <View style={{ height: 5, borderRadius: 3, backgroundColor: t.border, flex: 1, overflow: 'hidden' }}>
      <View style={{ width: `${Math.round(ratio * 100)}%`, height: 5, backgroundColor: color }} />
    </View>
  );
}

// ------------------------------------------------------------------ overlays

// Escape closes the topmost open menu, dialog or drawer (web only; E4). One document listener, a stack of closers.
type KeyTarget = { addEventListener(type: 'keydown', fn: (e: { key: string; stopPropagation(): void; preventDefault(): void }) => void, capture: boolean): void };
const escapeStack: { current: () => void }[] = [];
let escapeInstalled = false;

export function useEscape(active: boolean, onEscape: () => void) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    const doc = (globalThis as { document?: KeyTarget }).document;
    if (!active || !doc) return;
    if (!escapeInstalled) {
      escapeInstalled = true;
      doc.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !escapeStack.length) return;
        e.stopPropagation();
        e.preventDefault();
        escapeStack[escapeStack.length - 1].current();
      }, true);
    }
    escapeStack.push(ref);
    return () => { const i = escapeStack.lastIndexOf(ref); if (i >= 0) escapeStack.splice(i, 1); };
  }, [active]);
}

/** Centered dialog over the surface (审定稿 .modal): header with title and one sentence, body, footer. */
export function Sheet({ open, onClose, title, subtitle, children, footer, footerNote, narrow = true, testID, icon, nativeModal = false, scrollable = true }: {
  open: boolean; onClose: () => void; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; footerNote?: string | null; narrow?: boolean; testID?: string;
  /** 0.8 (R210): a leading visual in the header — the config sheet shows the provider tile. */
  icon?: ReactNode;
  /** Use Paseo's native sheet for the model picker on phones. */
  nativeModal?: boolean;
  /** Disable when the bounded child owns scrolling (for example, the creation form). */
  scrollable?: boolean;
}) {
  const p = usePalette(),taskBoardStyle=useContext(TaskBoardStyleContext);
  const partition = useOptionalCachePartition(), businessDisabled = useContext(BusinessDisabled);
  useEscape(open, onClose);
  // Both inline dialogs and Paseo's portal sheets must consume Android Back
  // while open; let host navigation resume on close. useBackClose registers once
  // per opening so a menu opened on top of this sheet is asked first (B10).
  useBackClose(open, onClose);
  if (!open) return null;
  if (nativeModal) {
    return (
      <Modal title={title} icon={icon ? <Ctx.Provider value={p}>{icon}</Ctx.Provider> : undefined} open onOpenChange={next => { if (!next) onClose(); }}>
        <Modal.Content scrollable={scrollable} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 18, gap: 14 }}>
          {/* On phones the host sheet renders in a portal outside the plugin tree, so every plugin context is re-provided here
              and menus get their own host inside the sheet (otherwise they would open behind it). */}
          <Ctx.Provider value={p}><CacheScopeProvider value={partition}><BusinessDisabled.Provider value={businessDisabled}><PopoverHost><View testID={testID} style={{ gap: 14 }}>
            {subtitle ? (typeof subtitle === 'string' ? <Text style={p.small}>{subtitle}</Text> : subtitle) : null}
            {children}
            {footer || footerNote ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: p.t.border, flexWrap: 'wrap' }}>
                {footerNote ? <Text style={p.small}>{footerNote}</Text> : null}
                <View style={{ flex: 1 }} />
                {footer}
              </View>
            ) : null}
          </View></PopoverHost></BusinessDisabled.Provider></CacheScopeProvider></Ctx.Provider>
        </Modal.Content>
      </Modal>
    );
  }
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <Pressable accessibilityLabel="关闭" onPress={onClose} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: p.t.scrim }} />
      <View testID={testID} accessibilityRole={Platform.OS === 'web' ? ('dialog' as never) : undefined} accessibilityViewIsModal
        style={{ width: '100%', maxWidth: narrow ? 560 : 680, maxHeight: '100%', backgroundColor: p.t.bg, borderRadius: 14, borderWidth: 1, borderColor: p.t.border, overflow: 'hidden', boxShadow: taskBoardStyle?undefined:'0 24px 64px rgba(16,18,24,0.16), 0 2px 8px rgba(16,18,24,0.06)' } as ViewStyle}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingTop: 14, paddingBottom: 10, paddingLeft: 20, paddingRight: 12 }}>
          {icon}
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={p.title} accessibilityRole="header">{title}</Text>
            {subtitle ? (typeof subtitle === 'string' ? <Text style={p.small}>{subtitle}</Text> : subtitle) : null}
          </View>
          <Button icon="X" kind="ghost" size="sm" onPress={onClose} a11yLabel="关闭" testID={testID ? `${testID}-close` : undefined} />
        </View>
        {scrollable ? <ScrollBody>{children}</ScrollBody> : <View style={{ flexShrink: 1, minHeight: 0, paddingHorizontal: 20, paddingBottom: 18, gap: 14 }}>{children}</View>}
        {footer || footerNote ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderColor: p.t.border, backgroundColor: p.t.surface, flexWrap: 'wrap' }}>
            {footerNote ? <Text style={p.small}>{footerNote}</Text> : null}
            <View style={{ flex: 1 }} />
            {footer}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function ScrollBody({ children }: { children: ReactNode }) {
  return <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 18, gap: 14 }}>{children}</ScrollView>;
}

export interface MenuItem { id: string; label: string; icon?: string; sub?: string; danger?: boolean; disabled?: boolean; hint?: string | null; checked?: boolean; onPress: () => void }

/**
 * `plain`: a flat panel (v4.1 .pop — strong hairline, radius 12, no shadow, the content pads itself).
 * `grow`: never squeeze into the host; open below the anchor and let the host grow to fit it, so a
 * short card shows the whole panel hanging under it instead of a scrolling sliver.
 */
export interface PopoverOptions { plain?: boolean; grow?: boolean; noShadow?: boolean }
interface PopoverState extends PopoverOptions { anchor: Rect; area: { w: number; h: number }; align: 'left' | 'right'; render: (close: () => void) => ReactNode; width: number }
const PopoverCtx = createContext<{close:()=>void; open: (anchor: View | null, align: 'left' | 'right', width: number | 'anchor', render: (close: () => void) => ReactNode, options?: PopoverOptions) => void } | null>(null);
/** The menu's padding and border around its content (see the frame below). */
const MENU_FRAME = 2 * 4 + 2 * 1;

/** Widest scrollbar a desktop browser draws; narrower width-only changes keep an open menu. */
export const SCROLLBAR_SLACK = 24;
export function popoverSurvivesResize(prev: { w: number; h: number }, next: { w: number; h: number }): boolean {
  return Math.abs(next.h - prev.h) < 1 && Math.abs(next.w - prev.w) <= SCROLLBAR_SLACK;
}

/** Hosts dropdowns at the surface root so they are not clipped by scroll views. */
/** `allowGrow`: only a timeline card's host may grow for a `grow` popover (acceptance M3) — a whole
 * page would push its composer off screen, so elsewhere `grow` falls back to a normal popover. */
export function PopoverHost({ children, style, allowGrow }: { children: ReactNode; style?: StyleProp<ViewStyle>; allowGrow?: boolean }) {
  const p = usePalette();
  const root = useRef<View>(null);
  const [state, setState] = useState<PopoverState | null>(null);
  // R260: the menu is laid out unseen first; its height decides whether it opens down or up.
  const [contentH, setContentH] = useState<number | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const close = useCallback(() => setState(null), []);
  useEscape(state !== null, close);
  // 7e080b4's rule for sheets holds for menus too (0.9 shows the header cells and the 发给 menu on
  // phones): while one is open, Android Back closes it instead of leaving the room (0.9.1: shared hook).
  useBackClose(state !== null, close);
  // R260: on a phone the keyboard covers the bottom of the surface; a menu must end above it.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    keyboardTop.current = Keyboard.metrics()?.screenY ?? null;
    const show = Keyboard.addListener('keyboardDidShow', e => { keyboardTop.current = e.endCoordinates.screenY; });
    const hide = Keyboard.addListener('keyboardDidHide', () => { keyboardTop.current = null; });
    return () => { show.remove(); hide.remove(); };
  }, []);
  const open = useCallback((anchor: View | null, align: 'left' | 'right', width: number | 'anchor', render: (close: () => void) => ReactNode, asked: PopoverOptions = {}) => {
    if (!anchor || !root.current) return;
    const options = { ...asked, grow: !!asked.grow && !!allowGrow };
    const host = root.current;
    host.measureInWindow((rx, ry, rw, rh) => {
      anchor.measureInWindow((x, y, w, h) => {
        const next = (areaH: number) => { setContentH(null); setState({ ...options, anchor: { x: x - rx, y: y - ry, w, h }, area: { w: rw, h: options.grow ? Number.POSITIVE_INFINITY : areaH }, align, render, width: width === 'anchor' ? w : width }); };
        // The keyboard's top is a screen coordinate; `measure` gives the host's in the same frame (room.tsx does the same).
        if (Platform.OS === 'android' && keyboardTop.current !== null) host.measure((_x, _y, _w, _h, _px, pageY) => next(Math.min(rh, keyboardTop.current! - pageY)));
        else next(rh);
      });
    });
  }, [allowGrow]);
  const ctx = useMemo(() => ({ open,close }), [open,close]);
  // F4-N1: a real resize (rotation, keyboard, pane drag) closes the menu because its anchor moved. But a
  // menu opened inside a scrolling dialog (Paseo's Modal on desktop) makes that dialog scrollable; the
  // scrollbar that appears narrows this host by a few pixels and must not close the menu it was caused by.
  const size = useRef<{ w: number; h: number } | null>(null);
  const growing = useRef(false);
  growing.current = !!state?.grow;
  const onHostLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout, prev = size.current;
    size.current = { w: width, h: height };
    if (prev && popoverSurvivesResize(prev, { w: width, h: height })) return;
    // A `grow` panel changes the host's height itself; only a width change means the anchor moved.
    if (prev && growing.current && prev.w === width) return;
    setState(null);
  }, []);
  const frame = state?.plain ? 2 : MENU_FRAME;
  const place = state && contentH !== null ? placePopover(state.anchor, { w: state.width, h: contentH + frame }, state.area, state.align) : null;
  // `grow`: the host reserves room down to the panel's bottom edge while it is open.
  const growTo = state?.grow && place ? place.top + contentH! + frame + EDGE : undefined;
  const content = state ? <View onLayout={e => setContentH(Math.ceil(e.nativeEvent.layout.height))}>{state.render(close)}</View> : null;
  return (
    <PopoverCtx.Provider value={ctx}>
      <View ref={root} style={[style ?? { flex: 1 }, growTo !== undefined && { minHeight: growTo }]} onLayout={onHostLayout}>
        {children}
        {state ? (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 80 }}>
            <Pressable accessibilityLabel="关闭菜单" onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
            <View testID="popover" style={{
              position: 'absolute',
              ...(place ? { top: place.top, left: place.left, width: place.width } : { top: state.anchor.y + state.anchor.h + 4, left: EDGE, width: Math.min(state.width, state.area.w - 2 * EDGE), opacity: 0 }),
              ...(state.plain ? { backgroundColor: p.t.bg, borderRadius: 12, borderWidth: 1, borderColor: p.t.borderStrong }
                : { backgroundColor: p.t.bg, borderRadius: 10, borderWidth: 1, borderColor: p.t.border, padding: 4, boxShadow: state.noShadow?undefined:'0 10px 30px rgba(16,18,24,0.10), 0 1px 3px rgba(16,18,24,0.06)' }),
            } as ViewStyle}>
              {place?.maxHeight != null ? <ScrollView style={{ maxHeight: place.maxHeight - frame }}>{content}</ScrollView> : content}
            </View>
          </View>
        ) : null}
      </View>
    </PopoverCtx.Provider>
  );
}

// F5-N3: a menu asked for outside any host does nothing instead of throwing during render.
const NO_POPOVER = { open: () => {}, close: () => {} };
export function usePopover() {
  const popover=useContext(PopoverCtx),taskBoardStyle=useContext(TaskBoardStyleContext),palette=usePalette();
  return useMemo(()=>!popover?NO_POPOVER:!taskBoardStyle?popover:{...popover,open:(anchor:View|null,align:'left'|'right',width:number|'anchor',render:(close:()=>void)=>ReactNode,options?:PopoverOptions)=>popover.open(anchor,align,width,close=><TaskBoardStyleScope narrow={palette?.narrow}>{render(close)}</TaskBoardStyleScope>,{...options,noShadow:true})},[popover,taskBoardStyle,palette?.narrow]);
}

export function MenuList({ items, close }: { items: MenuItem[]; close: () => void }) {
  const p = usePalette();
  return (
    <View>
      {items.map(item => (
        <Pressable key={item.id} accessibilityRole="menuitem" accessibilityState={{ disabled: Boolean(item.disabled) }} accessibilityHint={item.hint ?? undefined} disabled={item.disabled}
          onPress={() => { close(); item.onPress(); }} testID={`menu-${item.id}`}
          style={state => ({ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 34, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent', opacity: item.disabled ? 0.45 : 1 })}>
          {item.icon ? <Icon name={item.icon} size={15} color={item.danger ? p.t.danger : p.t.muted} /> : null}
          <View style={{ flex: 1 }}>
            <Text style={[p.body, { color: item.danger ? p.t.danger : item.disabled ? p.t.muted : p.t.fg }]} numberOfLines={1}>{item.label}</Text>
            {item.sub ? <Text style={p.faint} numberOfLines={1}>{item.sub}</Text> : null}
            {item.disabled && item.hint ? <Text style={p.faint}>{item.hint}</Text> : null}
          </View>
          {item.checked ? <Icon name="Check" size={15} color={p.t.accent} /> : null}
        </Pressable>
      ))}
    </View>
  );
}

/** A standard select box: bordered, label on the left, chevron on the right (F2-m5). */
export function Select({ label, value, items, width = 220, testID }: { label?: string; value: string; items: MenuItem[]; width?: number; testID?: string }) {
  const anchor = useRef<View>(null);
  const popover = usePopover();
  const disabled = useContext(BusinessDisabled);
  const p = usePalette();
  useEffect(() => { if (disabled) popover.close(); }, [disabled, popover.close]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {label ? <Text style={{ color: p.t.muted, fontSize: 13, minWidth: 32 }}>{label}</Text> : null}
      {/* F4: the menu hangs from the box itself, as wide as the box, so it never covers the label;
          the chosen entry carries a check mark and the box shows that entry's own name. */}
      <View ref={anchor} collapsable={false} style={{ flex: 1 }}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label ?? value} accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled}
        onPress={() => popover.open(anchor.current, 'left', 'anchor', close => <MenuList items={items.map(item => ({ ...item, checked: item.checked ?? item.label === value }))} close={close} />)}
        style={state => ({ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderWidth: 1, borderColor: p.t.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: (state as PressState).hovered ? p.t.hover : p.t.bg, opacity: disabled ? 0.45 : 1 })}>
        <Text style={{ color: p.t.fg, fontSize: 13 }} numberOfLines={1}>{value}</Text>
        <Icon name="ChevronDown" size={14} color={p.t.muted} />
      </Pressable>
      </View>
    </View>
  );
}

/** A button that opens a dropdown menu. */
export function MenuButton({ label, icon, items, align = 'right', width = 220, size = 'sm', testID, a11yLabel, render }: {
  label?: string; icon?: string; items?: MenuItem[]; align?: 'left' | 'right'; width?: number; size?: 'sm' | 'md'; testID?: string; a11yLabel?: string; render?: (close: () => void) => ReactNode;
}) {
  const anchor = useRef<View>(null);
  const popover = usePopover();
  const disabled=useContext(BusinessDisabled);
  useEffect(()=>{if(disabled)popover.close();},[disabled,popover.close]);
  return (
    <View ref={anchor} collapsable={false}>
      <Button label={label} icon={icon} kind="ghost" size={size} testID={testID} a11yLabel={a11yLabel ?? label}
        onPress={() => popover.open(anchor.current, align, width, close => (render ? render(close) : <MenuList items={items ?? []} close={close} />))} />
    </View>
  );
}

// ------------------------------------------------------------------ formatting

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtTime(ts: string): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDay(ts: string): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function ago(ts: string): string {
  const diff = Date.now() - Date.parse(ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return fmtDay(ts);
}

export function fmtCount(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n);
}

/** Emphasis and inline code markers are dropped; the text itself is never changed. */
function inline(line: string): string {
  return line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^\s*>\s?/, '');
}

/**
 * The little of Markdown that participants write: headings, bullets, numbered items, rendered as
 * formatted lines. The full text stays in room.jsonl and in the native session.
 */
/** Display width: CJK and full-width glyphs occupy two monospace cells. */
function displayWidth(s: string): number { let w = 0; for (const ch of s) w += ch.charCodeAt(0) > 0x2e7f ? 2 : 1; return w; }
function padCell(s: string, width: number): string { return s + ' '.repeat(Math.max(0, width - displayWidth(s))); }

/** GitHub-style pipe tables: header row, |---| divider, body rows. Renders monospaced and aligned (B8). */
function MarkdownTable({ rows }: { rows: string[] }) {
  const p = usePalette();
  const cells = rows.map(row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
  const widths = cells[0].map((_, col) => Math.max(...cells.map(r => displayWidth(r[col] ?? ''))));
  return (
    <View style={{ gap: 0 }} testID="markdown-table">
      {cells.map((r, i) => <Text key={i} style={[p.body, p.mono]} selectable>{r.map((c, col) => padCell(inline(c), widths[col])).join('  ')}</Text>)}
    </View>
  );
}

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isTableDivider = (l: string) => /^\s*\|[\s:|-]+\|\s*$/.test(l);

export function Markdownish({ text, lines, testID, color }: { text: string; lines?: number; testID?: string; color?: string }) {
  const p = usePalette();
  const style = [p.body, color ? { color } : null];
  if (lines !== undefined) return <Text testID={testID} style={style} numberOfLines={lines} selectable>{text.split('\n').map(l => inline(l.replace(/^\s*#{1,6}\s+/, '').replace(/^(\s*)[-*+]\s+/, '$1· '))).join('\n')}</Text>;
  const all = text.split('\n').filter(l => !/^\s*```/.test(l));
  const blocks: ({ kind: 'table'; rows: string[] } | { kind: 'line'; raw: string })[] = [];
  for (let i = 0; i < all.length; i++) {
    // A table needs a header row, a |---| divider and at least one body row.
    if (isTableRow(all[i]) && i + 2 < all.length && isTableDivider(all[i + 1]) && isTableRow(all[i + 2])) {
      const rows = [all[i]]; let j = i + 2;
      while (j < all.length && isTableRow(all[j])) rows.push(all[j++]);
      i = j - 1; blocks.push({ kind: 'table', rows }); continue;
    }
    blocks.push({ kind: 'line', raw: all[i] });
  }
  return (
    <View style={{ gap: 3 }} testID={testID}>
      {blocks.map((block, i) => {
        if (block.kind === 'table') return <MarkdownTable key={i} rows={block.rows} />;
        const raw = block.raw;
        const heading = raw.match(/^\s*(#{1,6})\s+(.*)$/);
        if (heading) return <Text key={i} style={[style, { fontWeight: '600' }]} selectable>{inline(heading[2])}</Text>;
        const bullet = raw.match(/^(\s*)[-*+]\s+(.*)$/);
        if (bullet) return <Text key={i} style={style} selectable>{`${bullet[1]}· ${inline(bullet[2])}`}</Text>;
        const numbered = raw.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
        if (numbered) return <Text key={i} style={style} selectable>{`${numbered[1]}${numbered[2]}. ${inline(numbered[3])}`}</Text>;
        if (!raw.trim()) return <View key={i} style={{ height: 4 }} />;
        return <Text key={i} style={style} selectable>{inline(raw)}</Text>;
      })}
    </View>
  );
}

// 0.18 colors: one compact badge is shared by all three task-board layers.
export function StatusChip({color,label,testID}:{color:string;label:string;testID?:string}){
 const p=usePalette(),bg=blend(color,p.t.bg,0.12),fg=readable(color,bg,p.t.fg);
 return <View testID={testID} style={{flexDirection:'row',alignItems:'center',alignSelf:'flex-start',gap:5,paddingHorizontal:8,paddingVertical:1,borderRadius:999,backgroundColor:bg}}><View style={{width:6,height:6,borderRadius:3,backgroundColor:fg}}/><Text style={{fontSize:12,lineHeight:18,color:fg}}>{label}</Text></View>;
}
