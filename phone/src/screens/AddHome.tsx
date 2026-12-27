// Add home PC: the address TOMLIN shows on the PC (Settings, Allow remote connections, the Tailscale tab), typed or
// scanned from its QR code. It is asked hello before it is kept, so a wrong address is caught here and not later.
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import { cleanAddress, DoorClient, DoorError, type Hello } from '../door';
import { xhrTransport } from '../xhr';
import { saveAddress } from '../saved';
import { Bar, Button, Fault, Page, s } from '../ui';

export function AddHome({ first, scanned, onScan, onAdded, onBack, onForget }: {
  first: boolean;
  scanned?: string;
  onScan: () => void;
  onAdded: (client: DoorClient, hello: Hello) => void;
  /** Back to the home PC kept on the phone (a different one was only being looked at). */
  onBack?: () => void;
  /** Forgets the home PC kept on the phone: its own action, asked first (third audit UI13). */
  onForget?: () => void;
}) {
  const [typed, setTyped] = useState(scanned ?? '');
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  // This screen is still the one shown: a Connect that answers after Back (or the phone's Back key) changes nothing.
  const here = useRef(true);
  useEffect(() => () => { here.current = false; }, []);

  const connect = async (text = typed) => {
    const clean = cleanAddress(text);
    if ('error' in clean) return setFault(clean.error);
    setFault('');
    setBusy(true);
    try {
      const client = new DoorClient(clean.address, xhrTransport);
      const hello = await client.hello();
      if (!here.current) return;
      await saveAddress(clean.address);
      onAdded(client, hello);
    } catch (e) {
      setFault(e instanceof DoorError ? e.message : 'The home PC could not be reached.');
    } finally {
      if (here.current) setBusy(false);
    }
  };

  const askForget = () => {
    if (!onForget) return;
    Alert.alert('Forget this home PC?', 'This phone forgets the home PC\'s address. To use it again, scan its code in TOMLIN on that PC, or type its address.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Forget it', style: 'destructive', onPress: onForget },
    ]);
  };

  // A code just scanned is tried at once; the address stays in the box if it fails, to be corrected by hand.
  useEffect(() => {
    if (scanned) void connect(scanned);
    // Only when a new code comes in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanned]);

  return (
    <Page>
      <Bar title="Add home PC" onBack={onBack ? () => { here.current = false; onBack(); } : undefined} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.body}>
          <Text style={s.heading}>{first ? 'Connect to TOMLIN' : 'A different home PC'}</Text>
          <Text style={s.text}>
            On the home PC, open TOMLIN, then Settings, Allow remote connections, and the Tailscale tab. Scan the code it
            shows, or type the address under it. Tailscale must be on, on this phone and on the PC.
          </Text>
          <Button label="Scan the code" onPress={onScan} disabled={busy} />
          <Text style={s.quiet}>Or type the address:</Text>
          <TextInput
            style={s.input}
            value={typed}
            onChangeText={setTyped}
            placeholder="https://pc-name.your-tailnet.ts.net"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={() => void connect()}
            editable={!busy}
          />
          <Button label="Connect" onPress={() => void connect()} busy={busy} quiet />
          <Fault text={fault} />
          {!first && onBack ? <Text style={s.quiet}>The home PC this phone uses now is kept until a new one connects here. Back goes back to it.</Text> : null}
          {onForget ? <Button label="Forget the home PC this phone uses" onPress={askForget} disabled={busy} quiet /> : null}
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}
