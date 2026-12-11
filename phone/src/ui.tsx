// The few pieces every screen shares: the page, the bar along the top, buttons and the error line. Plain and large
// enough to read on a phone; no text below 12 points.
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StatusBar, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

export const colours = {
  // Light grey page, white cards, one strong blue for the main action, dark grey text.
  page: '#f2f3f5',
  card: '#ffffff',
  accent: '#1f5fd6',
  accentText: '#ffffff',
  text: '#1c1d21',
  quiet: '#5d6270',
  line: '#d9dce2',
  // A soft red for faults and a pale amber for stopped answers.
  faultBack: '#fbe9e7',
  faultText: '#a12a1c',
  stoppedBack: '#fff6e0',
};

/**
 * Android draws apps under the status bar and the navigation bar: the page keeps clear of both. (No safe-area package:
 * its generated C++ makes folder paths too long for Windows to build.)
 */
const TOP = StatusBar.currentHeight ?? 24;
const BOTTOM = 24;

export function Page({ children }: { children: ReactNode }) {
  return <View style={[s.page, { paddingTop: TOP, paddingBottom: BOTTOM }]}>{children}</View>;
}

/** The bar along the top: Back on the left when there is somewhere to go back to, the title, Lock on the right. */
export function Bar({ title, onBack, onLock }: { title: string; onBack?: () => void; onLock?: () => void }) {
  return (
    <View style={s.bar}>
      {onBack ? <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button"><Text style={s.barButton}>Back</Text></Pressable> : <View />}
      <Text style={s.barTitle} numberOfLines={1}>{title}</Text>
      {onLock ? <Pressable onPress={onLock} hitSlop={12} accessibilityRole="button"><Text style={s.barButton}>Lock</Text></Pressable> : <View />}
    </View>
  );
}

export function Button({ label, onPress, quiet, busy, disabled, style }: { label: string; onPress: () => void; quiet?: boolean; busy?: boolean; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const off = disabled || busy;
  return (
    <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityState={{ disabled: off, busy }}
      style={({ pressed }) => [s.button, quiet ? s.buttonQuiet : null, off ? s.buttonOff : null, pressed ? s.buttonPressed : null, style]}>
      {busy ? <ActivityIndicator color={quiet ? colours.accent : colours.accentText} /> : <Text style={[s.buttonText, quiet ? s.buttonTextQuiet : null]}>{label}</Text>}
    </Pressable>
  );
}

export function Fault({ text }: { text: string }) {
  if (!text) return null;
  return <Text style={s.fault} accessibilityLiveRegion="polite">{text}</Text>;
}

export const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: colours.page },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colours.card, borderBottomWidth: 1, borderBottomColor: colours.line, gap: 12 },
  barTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '600', color: colours.text },
  barButton: { fontSize: 16, color: colours.accent, fontWeight: '600', minWidth: 44 },
  body: { flex: 1, padding: 20, gap: 14 },
  heading: { fontSize: 24, fontWeight: '700', color: colours.text },
  text: { fontSize: 16, color: colours.text, lineHeight: 22 },
  quiet: { fontSize: 14, color: colours.quiet, lineHeight: 20 },
  input: { backgroundColor: colours.card, borderWidth: 1, borderColor: colours.line, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: colours.text },
  button: { backgroundColor: colours.accent, borderRadius: 24, paddingVertical: 14, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', minHeight: 50 },
  buttonQuiet: { backgroundColor: colours.card, borderWidth: 1, borderColor: colours.line },
  buttonOff: { opacity: 0.5 },
  buttonPressed: { opacity: 0.8 },
  buttonText: { color: colours.accentText, fontSize: 17, fontWeight: '600' },
  buttonTextQuiet: { color: colours.accent },
  fault: { backgroundColor: colours.faultBack, color: colours.faultText, fontSize: 15, lineHeight: 21, padding: 12, borderRadius: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
});
