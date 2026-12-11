// Recent chats: TOMLIN's own latest chats on the home PC (at most 30, newest first), with their first words. Pull
// down to ask again. A chat started on the phone is one of these, and shows in TOMLIN on the PC too.
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { DoorClient, DoorError, type ChatSummary } from '../door';
import { Bar, Fault, Page, colours, s } from '../ui';

/** When a chat was last changed, short: the time today, the day this week, else the date. */
export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (now.getTime() - d.getTime() < 6 * 86_400_000 && now >= d) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString();
}

export function Recent({ client, onOpen, onBack, onLock, onPinNeeded }: {
  client: DoorClient;
  onOpen: (chat: string) => void;
  onBack: () => void;
  onLock: () => void;
  onPinNeeded: (why: string) => void;
}) {
  const [list, setList] = useState<ChatSummary[] | null>(null);
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setFault('');
    try {
      setList(await client.chats());
    } catch (e) {
      if (e instanceof DoorError && (e.code === 'pin' || e.code === 'paused')) return onPinNeeded(e.message);
      setFault(e instanceof DoorError ? e.message : 'The home PC could not be reached.');
    } finally {
      setBusy(false);
    }
  }, [client, onPinNeeded]);
  useEffect(() => void load(), [load]);

  return (
    <Page>
      <Bar title="Recent chats" onBack={onBack} onLock={onLock} />
      <Fault text={fault} />
      <FlatList
        data={list ?? []}
        keyExtractor={c => c.id}
        refreshControl={<RefreshControl refreshing={busy} onRefresh={() => void load()} />}
        contentContainerStyle={{ padding: 16, gap: 10 }}
        ListEmptyComponent={list ? <Text style={[s.text, { textAlign: 'center', marginTop: 40 }]}>No chats yet. Start one with New chat.</Text> : undefined}
        renderItem={({ item }) => (
          <Pressable onPress={() => onOpen(item.id)} style={({ pressed }) => [r.row, pressed ? r.rowDown : null]} accessibilityRole="button">
            <View style={r.top}>
              <Text style={r.title} numberOfLines={1}>{item.title || 'Chat'}</Text>
              <Text style={r.when}>{when(item.updated)}</Text>
            </View>
            {item.preview ? <Text style={r.preview} numberOfLines={2}>{item.preview}</Text> : null}
          </Pressable>
        )}
      />
    </Page>
  );
}

const r = StyleSheet.create({
  row: { backgroundColor: colours.card, borderRadius: 14, padding: 14, gap: 4, borderWidth: 1, borderColor: colours.line },
  rowDown: { backgroundColor: colours.page },
  top: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  title: { flex: 1, fontSize: 16, fontWeight: '600', color: colours.text },
  when: { fontSize: 13, color: colours.quiet },
  preview: { fontSize: 14, color: colours.quiet, lineHeight: 20 },
});
