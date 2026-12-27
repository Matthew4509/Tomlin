// Open the home PC: a PIN pad when TOMLIN there asks for a PIN, a password field when it asks for a password. The
// door's own words are shown as they are (a wrong PIN says how many tries are left; after five, remote use is paused
// until it is allowed again at the home PC). What is typed is held in memory only and cleared once it is sent.
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { DoorClient, DoorError, type Hello } from '../door';
import { Bar, Button, Fault, Page, colours, s } from '../ui';

const PIN_LEAST = 6;
const PIN_MOST = 12;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];

export function Pin({ client, note, onOpen, onOtherPc }: {
  client: DoorClient;
  /** Why the PIN is asked again (locked after 15 minutes idle, or the home PC closed the app). */
  note: string;
  onOpen: (hello: Hello) => void;
  onOtherPc: () => void;
}) {
  const [hello, setHello] = useState<Hello | null>(null);
  const [typed, setTyped] = useState('');
  const [fault, setFault] = useState('');
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);

  const ask = async () => {
    setFault('');
    setBusy(true);
    try {
      setHello(await client.hello());
    } catch (e) {
      setFault(e instanceof DoorError ? e.message : 'The home PC could not be reached.');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void ask(), [client]);

  const send = async () => {
    if (!hello || busy) return;
    const pin = typed;
    setTyped('');
    setFault('');
    setBusy(true);
    try {
      await client.unlock(pin);
      onOpen(hello);
    } catch (e) {
      if (e instanceof DoorError) {
        setFault(e.message);
        if (e.code === 'paused') setPaused(true);
      } else setFault('The home PC could not be reached.');
    } finally {
      setBusy(false);
    }
  };

  const press = (k: string) => {
    if (k === 'del') return setTyped(t => t.slice(0, -1));
    if (k) setTyped(t => (t.length < PIN_MOST ? t + k : t));
  };

  let body;
  if (!hello) {
    body = (
      <View style={s.center}>
        {busy ? <Text style={s.text}>Asking the home PC...</Text> : <Button label="Try again" onPress={() => void ask()} />}
        <Fault text={fault} />
      </View>
    );
  } else if (hello.guard === 'none') {
    body = (
      <View style={s.body}>
        <Text style={s.text}>
          {hello.name} has no PIN or password set for remote use, so it cannot be opened from a phone. On the PC, open
          TOMLIN, then Settings, Allow remote connections, and set one.
        </Text>
        <Button label="Try again" onPress={() => void ask()} busy={busy} />
        <Fault text={fault} />
      </View>
    );
  } else if (hello.guard === 'password') {
    body = (
      <View style={s.body}>
        <Text style={s.heading}>{hello.name}</Text>
        {note ? <Text style={s.quiet}>{note}</Text> : null}
        <Text style={s.text}>Type the password set in TOMLIN on the home PC.</Text>
        <TextInput style={s.input} value={typed} onChangeText={setTyped} secureTextEntry autoCapitalize="none" autoCorrect={false}
          autoComplete="off" importantForAutofill="no" returnKeyType="go" onSubmitEditing={() => void send()} editable={!busy && !paused} maxLength={64} />
        <Button label="Open" onPress={() => void send()} busy={busy} disabled={paused || typed.length < 8} />
        <Fault text={fault} />
      </View>
    );
  } else {
    body = (
      <View style={s.body}>
        <Text style={s.heading}>{hello.name}</Text>
        {note ? <Text style={s.quiet}>{note}</Text> : null}
        <Text style={s.text}>Type the PIN set in TOMLIN on the home PC.</Text>
        <Text style={p.dots} accessibilityLabel={`${typed.length} digits typed`}>{typed ? '● '.repeat(typed.length).trim() : ' '}</Text>
        <View style={p.pad}>
          {KEYS.map((k, i) => k
            ? <Pressable key={i} style={({ pressed }) => [p.key, pressed ? p.keyDown : null]} onPress={() => press(k)} disabled={busy || paused}
                accessibilityRole="button" accessibilityLabel={k === 'del' ? 'Delete' : k}>
                <Text style={[p.keyText, k === 'del' ? p.keyWord : null]}>{k === 'del' ? 'Delete' : k}</Text>
              </Pressable>
            : <View key={i} style={p.gap} />)}
        </View>
        <Button label="Open" onPress={() => void send()} busy={busy} disabled={paused || typed.length < PIN_LEAST} />
        <Fault text={fault} />
      </View>
    );
  }

  return (
    <Page>
      <Bar title="Open the home PC" />
      {body}
      <View style={{ padding: 16, alignItems: 'center' }}>
        <Pressable onPress={onOtherPc} hitSlop={10} accessibilityRole="button"><Text style={[s.quiet, { color: colours.accent }]}>A different home PC</Text></Pressable>
      </View>
    </Page>
  );
}

const p = StyleSheet.create({
  dots: { fontSize: 22, letterSpacing: 4, textAlign: 'center', color: colours.text, minHeight: 32 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12 },
  key: { width: '28%', aspectRatio: 1.8, borderRadius: 14, backgroundColor: colours.card, borderWidth: 1, borderColor: colours.line, alignItems: 'center', justifyContent: 'center' },
  keyDown: { backgroundColor: colours.line },
  gap: { width: '28%' },
  keyText: { fontSize: 24, color: colours.text, fontWeight: '500' },
  keyWord: { fontSize: 16 },
});
