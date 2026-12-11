// Add home PC: the address TOMLIN shows on the PC (Settings, Allow remote connections, the Tailscale tab), typed or
// scanned from its QR code. It is asked hello before it is kept, so a wrong address is caught here and not later.
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import { cleanAddress, DoorClient, DoorError, type Hello } from '../door';
import { xhrTransport } from '../xhr';
import { saveAddress } from '../saved';
import { Bar, Button, Fault, Page, s } from '../ui';

export function AddHome({ first, scanned, onScan, onAdded, onBack }: {
  first: boolean;
  scanned?: string;
  onScan: () => void;
  onAdded: (client: DoorClient, hello: Hello) => void;
  onBack?: () => void;
}) {
  const [typed, setTyped] = useState(scanned ?? '');
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);

  const connect = async (text = typed) => {
    const clean = cleanAddress(text);
    if ('error' in clean) return setFault(clean.error);
    setFault('');
    setBusy(true);
    try {
      const client = new DoorClient(clean.address, xhrTransport);
      const hello = await client.hello();
      await saveAddress(clean.address);
      onAdded(client, hello);
    } catch (e) {
      setFault(e instanceof DoorError ? e.message : 'The home PC could not be reached.');
    } finally {
      setBusy(false);
    }
  };

  // A code just scanned is tried at once; the address stays in the box if it fails, to be corrected by hand.
  useEffect(() => {
    if (scanned) void connect(scanned);
    // Only when a new code comes in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanned]);

  return (
    <Page>
      <Bar title="Add home PC" onBack={onBack} />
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
        </View>
      </KeyboardAvoidingView>
    </Page>
  );
}
