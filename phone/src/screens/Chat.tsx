// One chat: read it, type, and watch the reply come in piece by piece from the model loaded on the home PC. Stop
// shows while it answers. A reply that was stopped keeps what came, marked Stopped; one the home PC could not give is
// shown plainly as not answered, with the home PC's words. With no chat named it is a new chat: the home PC makes it
// with the first message, and it is in Recent chats and in TOMLIN on the PC from then on.
import { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { DoorClient, DoorError, MESSAGE_MOST, type Line } from '../door';
import { Bar, Fault, Page, colours, s } from '../ui';

interface Shown extends Line {
  key: string;
  /** The answer still coming. */
  live?: boolean;
}

let keys = 0;
const shown = (l: Line): Shown => ({ ...l, key: String(++keys) });

export function Chat({ client, chat, onBack, onLock, onPinNeeded, onAnswering }: {
  client: DoorClient;
  /** The chat to carry on; none for a new chat. */
  chat?: string;
  onBack: () => void;
  onLock: () => void;
  onPinNeeded: (why: string) => void;
  onAnswering: (on: boolean) => void;
}) {
  const [chatId, setChatId] = useState(chat ?? '');
  const [title, setTitle] = useState(chat ? '' : 'New chat');
  const [lines, setLines] = useState<Shown[]>([]);
  const [draft, setDraft] = useState('');
  const [fault, setFault] = useState('');
  const [loading, setLoading] = useState(!!chat);
  const [answering, setAnswering] = useState(false);
  const run = useRef<{ ac: AbortController; id: string } | null>(null);
  const list = useRef<FlatList<Shown>>(null);

  const doorFault = (e: unknown) => {
    if (e instanceof DoorError && (e.code === 'pin' || e.code === 'paused')) return onPinNeeded(e.message);
    setFault(e instanceof DoorError ? e.message : 'The home PC could not be reached.');
  };

  useEffect(() => {
    if (!chat) return;
    let gone = false;
    client.open(chat).then(o => {
      if (gone) return;
      setTitle(o.chat.title || 'Chat');
      setLines(o.lines.map(shown));
    }, e => !gone && doorFault(e)).finally(() => !gone && setLoading(false));
    return () => { gone = true; };
    // Opened once, for the chat this screen was opened on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the screen while it answers ends the answer: the home PC keeps what came, marked stopped.
  useEffect(() => () => {
    run.current?.ac.abort();
    onAnswering(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Changes the answer still coming (the last line). */
  const live = (f: (l: Shown) => Shown) => setLines(ls => ls.map((l, i) => (i === ls.length - 1 && l.live ? f(l) : l)));

  const send = async () => {
    const message = draft.trim();
    if (!message || answering) return;
    if (message.length > MESSAGE_MOST) return setFault('That message is too long.');
    setFault('');
    setDraft('');
    const at = new Date().toISOString();
    setLines(ls => [...ls, shown({ role: 'user', content: message, at }), { ...shown({ role: 'assistant', content: '', at }), live: true }]);
    const ac = new AbortController();
    run.current = { ac, id: '' };
    setAnswering(true);
    onAnswering(true);
    try {
      const end = await client.chat({ chat: chatId || undefined, message }, e => {
        if (e.event === 'start') {
          if (run.current) run.current.id = e.id;
          setChatId(e.chat);
        } else if (e.event === 'text') live(l => ({ ...l, content: l.content + e.text }));
      }, ac.signal);
      if (end.chat) setChatId(end.chat);
      if (end.error && !end.text) live(l => ({ ...l, content: end.error, failed: true, live: false }));
      else live(l => ({ ...l, stopped: end.stopped || undefined, live: false }));
      if (end.error && end.text) setFault(end.error);
    } catch (e) {
      // Nothing was answered: the message was not taken (a gone chat, busy, the PIN needed). It goes back in the box,
      // unless something new was typed there meanwhile (outside audit I20, 17 Dec 2026).
      setLines(ls => ls.slice(0, -2));
      setDraft(d => (d.trim() ? d : message));
      doorFault(e);
    } finally {
      run.current = null;
      setAnswering(false);
      onAnswering(false);
    }
  };

  const stop = async () => {
    const r = run.current;
    if (!r) return;
    // Asked of the home PC first, so the model stops and the stream ends with what came; cut here if that fails.
    const stopped = r.id ? await client.stop(r.id).catch(() => false) : false;
    if (!stopped) r.ac.abort();
  };

  return (
    <Page>
      <Bar title={title} onBack={onBack} onLock={onLock} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <FlatList
          ref={list}
          data={lines}
          keyExtractor={l => l.key}
          contentContainerStyle={{ padding: 14, gap: 10 }}
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={<Text style={[s.quiet, { textAlign: 'center', marginTop: 40 }]}>{loading ? 'Opening the chat...' : chat ? 'This chat is empty.' : 'Type a message to start.'}</Text>}
          renderItem={({ item }) => <Bubble line={item} />}
        />
        <Fault text={fault} />
        <View style={c.composer}>
          <TextInput
            style={[s.input, c.box]}
            value={draft}
            onChangeText={setDraft}
            placeholder="Type a message"
            multiline
            maxLength={MESSAGE_MOST}
            editable={!loading}
          />
          {answering
            ? <Pressable style={[c.send, c.stop]} onPress={() => void stop()} accessibilityRole="button"><Text style={c.sendText}>Stop</Text></Pressable>
            : <Pressable style={[c.send, !draft.trim() ? c.off : null]} onPress={() => void send()} disabled={!draft.trim() || loading} accessibilityRole="button"><Text style={c.sendText}>Send</Text></Pressable>}
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}

function Bubble({ line }: { line: Shown }) {
  const mine = line.role === 'user';
  if (line.failed) {
    return (
      <View style={[c.bubble, c.failed]}>
        <Text style={c.label}>Not answered</Text>
        <Text style={[c.text, { color: colours.faultText }]}>{line.content}</Text>
      </View>
    );
  }
  return (
    <View style={[c.bubble, mine ? c.mine : c.theirs, line.stopped ? c.stoppedBack : null]}>
      {line.picture ? <Text style={c.label}>A picture: see it in TOMLIN on the home PC.</Text> : null}
      <Text style={[c.text, mine ? { color: colours.accentText } : null]} selectable>{line.content || (line.live ? '...' : '')}</Text>
      {line.stopped ? <Text style={c.label}>Stopped</Text> : null}
    </View>
  );
}

const c = StyleSheet.create({
  bubble: { maxWidth: '88%', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  mine: { alignSelf: 'flex-end', backgroundColor: colours.accent },
  theirs: { alignSelf: 'flex-start', backgroundColor: colours.card, borderWidth: 1, borderColor: colours.line },
  stoppedBack: { backgroundColor: colours.stoppedBack },
  failed: { alignSelf: 'flex-start', backgroundColor: colours.faultBack },
  text: { fontSize: 16, lineHeight: 22, color: colours.text },
  label: { fontSize: 13, color: colours.quiet, fontWeight: '600' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 10, borderTopWidth: 1, borderTopColor: colours.line, backgroundColor: colours.card },
  box: { flex: 1, maxHeight: 140 },
  send: { backgroundColor: colours.accent, borderRadius: 22, paddingHorizontal: 18, height: 46, alignItems: 'center', justifyContent: 'center' },
  stop: { backgroundColor: colours.faultText },
  off: { opacity: 0.5 },
  sendText: { color: colours.accentText, fontSize: 16, fontWeight: '600' },
});
