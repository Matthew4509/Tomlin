// TOMLIN on the phone: chats with the home PC's TOMLIN over the owner's own Tailscale network. The screens, in order:
// Add home PC (once), the PIN, then New chat or Recent chats. Nothing else: no settings, no updates, no models to
// load. The home PC's address is the only thing kept on the phone; the PIN and the session live in memory only.
// After 15 minutes with nothing asked the app locks itself and asks for the PIN again, as the home PC does.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { DoorClient, type Hello } from './src/door';
import { xhrTransport } from './src/xhr';
import { forgetAddress, readAddress } from './src/saved';
import { Page, s } from './src/ui';
import { AddHome } from './src/screens/AddHome';
import { Scan } from './src/screens/Scan';
import { Pin } from './src/screens/Pin';
import { Home } from './src/screens/Home';
import { Recent } from './src/screens/Recent';
import { Chat } from './src/screens/Chat';

type Screen =
  | { name: 'loading' }
  | { name: 'add'; scanned?: string }
  | { name: 'scan' }
  | { name: 'pin'; note: string }
  | { name: 'home' }
  | { name: 'recent' }
  | { name: 'chat'; chat?: string; from: 'home' | 'recent' };

/** How often the idle clock is looked at while the app is open. */
const IDLE_LOOK_MS = 15_000;
const IDLE_NOTE = 'Locked after 15 minutes with nothing asked. Type the PIN to carry on.';

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [client, setClient] = useState<DoorClient | null>(null);
  const [name, setName] = useState('Home PC');
  const answering = useRef(false);

  useEffect(() => {
    void readAddress().then(address => {
      if (!address) return setScreen({ name: 'add' });
      setClient(new DoorClient(address, xhrTransport));
      setScreen({ name: 'pin', note: '' });
    });
  }, []);

  const open = screen.name === 'home' || screen.name === 'recent' || screen.name === 'chat';

  /** The PIN is needed again: the session ended at the home PC, went idle, or Lock was pressed. */
  const toPin = useCallback((note: string) => {
    client?.session.clear();
    setScreen({ name: 'pin', note });
  }, [client]);

  const lock = useCallback(() => {
    void client?.lock();
    setScreen({ name: 'pin', note: '' });
  }, [client]);

  // Locks itself after 15 minutes idle: looked at every few seconds, and at once when the app comes back to the front.
  // Never part way through an answer (the home PC counts the time from the ask, so the session is still good after).
  useEffect(() => {
    if (!open || !client) return;
    const look = () => {
      if (!answering.current && client.session.idle()) toPin(IDLE_NOTE);
    };
    const timer = setInterval(look, IDLE_LOOK_MS);
    const sub = AppState.addEventListener('change', st => st === 'active' && look());
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [open, client, toPin]);

  // The phone's Back key goes back a screen; from the first screens it leaves the app as usual.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      let back: Screen | null = null;
      if (screen.name === 'chat') back = { name: screen.from };
      else if (screen.name === 'recent') back = { name: 'home' };
      else if (screen.name === 'scan') back = { name: 'add' };
      // A different home PC, asked from the PIN screen: Back goes back to it, with this home PC still kept.
      else if (screen.name === 'add' && client) back = { name: 'pin', note: '' };
      if (back) setScreen(back);
      return !!back;
    });
    return () => sub.remove();
  }, [screen, client]);

  // The new home PC's address is saved by AddHome before this (over the old one): only then is the old one let go.
  const added = (c: DoorClient, hello: Hello) => {
    if (client && client !== c) void client.lock();
    setClient(c);
    setName(hello.name || 'Home PC');
    setScreen({ name: 'pin', note: '' });
  };
  // A different home PC: nothing is forgotten yet. The saved address stays until a new one is saved, and Back goes
  // back to it; forgetting it is its own button there, which asks first (third audit UI13).
  const otherPc = () => setScreen({ name: 'add' });
  const forget = () => {
    void client?.lock();
    void forgetAddress();
    setClient(null);
    setScreen({ name: 'add' });
  };

  let body;
  if (screen.name === 'loading') body = <Page><Text style={[s.quiet, { textAlign: 'center', marginTop: 80 }]}>Starting...</Text></Page>;
  else if (screen.name === 'scan') body = <Scan onRead={text => setScreen({ name: 'add', scanned: text })} onBack={() => setScreen({ name: 'add' })} />;
  else if (screen.name === 'add' || !client) {
    body = (
      <AddHome first={!client} scanned={screen.name === 'add' ? screen.scanned : undefined} onScan={() => setScreen({ name: 'scan' })} onAdded={added}
        onBack={client ? () => setScreen({ name: 'pin', note: '' }) : undefined} onForget={client ? forget : undefined} />
    );
  } else if (screen.name === 'pin') {
    body = <Pin client={client} note={screen.note} onOpen={h => { setName(h.name || 'Home PC'); setScreen({ name: 'home' }); }} onOtherPc={otherPc} />;
  } else if (screen.name === 'home') {
    body = <Home name={name} onNew={() => setScreen({ name: 'chat', from: 'home' })} onRecent={() => setScreen({ name: 'recent' })} onLock={lock} />;
  } else if (screen.name === 'recent') {
    body = <Recent client={client} onOpen={chat => setScreen({ name: 'chat', chat, from: 'recent' })} onBack={() => setScreen({ name: 'home' })} onLock={lock} onPinNeeded={toPin} />;
  } else {
    body = (
      <Chat key={screen.chat ?? 'new'} client={client} chat={screen.chat} onBack={() => setScreen(screen.from === 'home' ? { name: 'home' } : { name: 'recent' })} onLock={lock}
        onPinNeeded={toPin} onAnswering={on => { answering.current = on; }} />
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      {body}
    </>
  );
}
