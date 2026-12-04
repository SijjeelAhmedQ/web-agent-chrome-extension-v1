import { doc, getFirestore, onSnapshot, setDoc } from 'firebase/firestore';
import { cleanAppName, keepAppName } from '../appName';
import { firebaseApp, firebaseAuth } from './app';

/**
 * The extension's name in the cloud: shared/branding — anyone reads it (the sign-in screen shows it), only a Super
 * Admin writes it (the security rules say so).
 */
const ref = () => doc(getFirestore(firebaseApp()), 'shared', 'branding');

/** Follows the cloud's name into this browser; returns the stop. */
export function watchBranding(): () => void {
  return onSnapshot(
    ref(),
    (snap) => {
      const name = snap.data()?.name;
      if (typeof name === 'string' && name.trim()) void keepAppName(name);
    },
    () => undefined,
  );
}

/** A Super Admin names the extension, for everyone. */
export async function saveAppName(name: string): Promise<void> {
  const clean = cleanAppName(name);
  if (!clean) throw new Error('empty name');
  await setDoc(ref(), { name: clean, by: firebaseAuth().currentUser?.uid ?? '', at: Date.now() });
  await keepAppName(clean);
}
