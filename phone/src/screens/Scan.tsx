// Scan the QR code TOMLIN shows on the PC. The code holds the https address; the first code read is handed back
// (Add home PC cleans and checks it), so a code that is not an address is caught there with plain words.
import { useRef } from 'react';
import { Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Bar, Button, Page, s } from '../ui';

export function Scan({ onRead, onBack }: { onRead: (text: string) => void; onBack: () => void }) {
  const [allowed, ask] = useCameraPermissions();
  const done = useRef(false);

  if (!allowed) return <Page><Bar title="Scan the code" onBack={onBack} /></Page>;
  if (!allowed.granted) {
    return (
      <Page>
        <Bar title="Scan the code" onBack={onBack} />
        <View style={s.center}>
          <Text style={s.text}>The camera is used only to read the code TOMLIN shows. Nothing is recorded or kept.</Text>
          {allowed.canAskAgain
            ? <Button label="Let the app use the camera" onPress={() => void ask()} />
            : <Text style={s.quiet}>The camera is turned off for this app in the phone's settings. Type the address instead.</Text>}
          <Button label="Type the address instead" onPress={onBack} quiet />
        </View>
      </Page>
    );
  }
  return (
    <Page>
      <Bar title="Scan the code" onBack={onBack} />
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={r => {
          // The scanner fires many times a second while the code is in view: only the first is taken.
          if (done.current || !r.data) return;
          done.current = true;
          onRead(r.data);
        }}
      />
      <View style={{ padding: 16 }}>
        <Text style={s.quiet}>Point the camera at the code on the home PC's screen.</Text>
      </View>
    </Page>
  );
}
