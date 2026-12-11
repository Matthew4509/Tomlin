// The one thing the app keeps on the phone: the home PC's address, in the phone's secure store. The PIN and the
// session are never written anywhere; they live in memory only and are gone when the app closes.
import * as SecureStore from 'expo-secure-store';

const ADDRESS_KEY = 'home-address';

export async function readAddress(): Promise<string> {
  try {
    return (await SecureStore.getItemAsync(ADDRESS_KEY)) ?? '';
  } catch {
    // A store the phone cannot read (restored from another phone): start again from Add home PC.
    return '';
  }
}

export async function saveAddress(address: string): Promise<void> {
  await SecureStore.setItemAsync(ADDRESS_KEY, address);
}

export async function forgetAddress(): Promise<void> {
  await SecureStore.deleteItemAsync(ADDRESS_KEY).catch(() => undefined);
}
