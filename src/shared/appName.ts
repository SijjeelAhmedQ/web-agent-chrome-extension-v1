import { getItem, setItem, watchItem } from './storage/storage';

/**
 * The extension's name, as every page shows it ("Web Agent" until a Super Admin changes it). The cloud keeps it
 * (shared/branding, see firebase/branding.ts); each browser keeps the last one it saw, so the name shows at once — on
 * the sign-in screen too — and the background worker has it. The name in chrome://extensions is the manifest's: Chrome
 * reads that from the package, and nothing can change it while the extension runs.
 */
export const DEFAULT_APP_NAME = 'Web Agent';
export const APP_NAME_KEY = 'wa.appName';
export const MAX_APP_NAME = 40;

export const cleanAppName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, MAX_APP_NAME);

let current = DEFAULT_APP_NAME;
const listeners = new Set<() => void>();

/** The name now. */
export const appName = () => current;

/** Called when the name changes; returns the unsubscribe. */
export function subscribeAppName(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The page's tab title and the toolbar button's tooltip, with the name. */
function show() {
  if (typeof document !== 'undefined') document.title = /options/.test(location.pathname) ? `${current} · Configuration` : current;
  if (typeof chrome !== 'undefined' && chrome.action?.setTitle) void chrome.action.setTitle({ title: `Open ${current}` }).catch(() => undefined);
}

function use(name: string | undefined) {
  const next = cleanAppName(name ?? '') || DEFAULT_APP_NAME;
  if (next === current) return;
  current = next;
  show();
  for (const l of listeners) l();
}

/** Keeps the name in this browser (every page and the background follow it). */
export async function keepAppName(name: string): Promise<void> {
  use(name);
  await setItem(APP_NAME_KEY, cleanAppName(name) || DEFAULT_APP_NAME);
}

// The name this browser kept, and changes to it made by another page.
try {
  void getItem<string>(APP_NAME_KEY)
    .then(use)
    .catch(() => undefined);
  watchItem<string>(APP_NAME_KEY, use);
} catch {
  // No storage (a test): the default name.
}
