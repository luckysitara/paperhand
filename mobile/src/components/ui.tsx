import * as Haptics from 'expo-haptics';
import type { ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Defs, Path, Pattern, Rect } from 'react-native-svg';
import { useSession } from '@/lib/session';
import { font, radius, size, space } from '@/lib/theme';

/** Faint 16pt grid, the "paper" in paper mode. In live mode it reads as a dark chart grid. */
export function GridBackground() {
  const { colors } = useSession();
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse">
          <Path d="M16 0H0V16" fill="none" stroke={colors.grid} strokeWidth="1" />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={colors.bg} />
      <Rect width="100%" height="100%" fill="url(#grid)" />
    </Svg>
  );
}

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  const body = scroll ? (
    <ScrollView contentContainerStyle={{ padding: space(5), paddingBottom: space(10), gap: space(5) }} showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  ) : (
    <View style={{ flex: 1, padding: space(5), gap: space(5) }}>{children}</View>
  );
  return (
    <SafeAreaView style={{ flex: 1 }} edges={['top']}>
      <GridBackground />
      {body}
    </SafeAreaView>
  );
}

type Tone = 'ink' | 'muted' | 'up' | 'down' | 'accent';
export function T({ children, size: s = 'md', weight = 'regular', tone = 'ink', style, ...rest }: TextProps & { size?: keyof typeof size; weight?: keyof typeof font; tone?: Tone; style?: StyleProp<TextStyle> }) {
  const { colors } = useSession();
  return (
    <Text
      {...rest}
      style={[{ fontFamily: font[weight], fontSize: size[s], color: colors[tone], fontVariant: ['tabular-nums'], lineHeight: Math.round(size[s] * 1.35) }, style]}
    >
      {children}
    </Text>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { colors } = useSession();
  return <View style={[{ backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1, borderRadius: radius.md, padding: space(4), gap: space(2) }, style]}>{children}</View>;
}

export function Button({
  label, onPress, kind = 'primary', disabled, busy, tone,
}: { label: string; onPress: () => void; kind?: 'primary' | 'quiet'; disabled?: boolean; busy?: boolean; tone?: 'up' | 'down' }) {
  const { colors } = useSession();
  const bg = kind === 'quiet' ? 'transparent' : tone ? colors[tone] : colors.accent;
  const fg = kind === 'quiet' ? colors.ink : tone ? '#FFFFFF' : colors.onAccent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      disabled={disabled || busy}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        backgroundColor: bg,
        borderColor: kind === 'quiet' ? colors.line : bg,
        borderWidth: 1,
        borderRadius: radius.md,
        paddingVertical: space(3.5),
        paddingHorizontal: space(4),
        alignItems: 'center',
        opacity: disabled ? 0.4 : pressed ? 0.85 : 1,
      })}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontFamily: font.bold, fontSize: size.md }}>{label}</Text>}
    </Pressable>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: space(2) }, style]}>{children}</View>;
}

export function Stat({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <T size="xs" tone="muted">{label}</T>
      <T size="lg" weight="bold" tone={tone}>{value}</T>
    </View>
  );
}

export function Segmented<V extends string>({ value, options, onChange }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void }) {
  const { colors } = useSession();
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, padding: 3, backgroundColor: colors.surface }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={{ flex: 1, paddingVertical: space(2), borderRadius: radius.pill, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center' }}
          >
            <Text style={{ fontFamily: font.bold, fontSize: size.sm, color: on ? colors.onAccent : colors.muted }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const { colors } = useSession();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(9,15,30,0.45)' }} onPress={onClose} />
      <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space(5), paddingBottom: space(10), gap: space(4), borderTopWidth: 1, borderColor: colors.line }}>
        {children}
      </View>
    </Modal>
  );
}

export function Line({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: Tone }) {
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <T tone="muted">{label}</T>
      <T weight={strong ? 'bold' : 'medium'} tone={tone}>{value}</T>
    </Row>
  );
}

export function Empty({ title, body }: { title: string; body: string }) {
  return (
    <Card style={{ alignItems: 'flex-start' }}>
      <T weight="bold">{title}</T>
      <T tone="muted" size="sm">{body}</T>
    </Card>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  const { colors } = useSession();
  if (!message) return null;
  return (
    <View accessibilityLiveRegion="polite" style={{ backgroundColor: colors.downSoft, borderRadius: radius.sm, padding: space(3) }}>
      <T size="sm" tone="down">{message}</T>
    </View>
  );
}
