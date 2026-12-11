// The first screen once the home PC is open: only two choices, New chat and Recent chats, and Lock in the bar.
import { Text, View } from 'react-native';
import { Bar, Button, Page, s } from '../ui';

export function Home({ name, onNew, onRecent, onLock }: { name: string; onNew: () => void; onRecent: () => void; onLock: () => void }) {
  return (
    <Page>
      <Bar title={name} onLock={onLock} />
      <View style={[s.body, { justifyContent: 'center', gap: 20 }]}>
        <Button label="New chat" onPress={onNew} style={{ minHeight: 72 }} />
        <Button label="Recent chats" onPress={onRecent} quiet style={{ minHeight: 72 }} />
        <Text style={[s.quiet, { textAlign: 'center' }]}>Answers come from the model loaded in TOMLIN on {name}.</Text>
      </View>
    </Page>
  );
}
