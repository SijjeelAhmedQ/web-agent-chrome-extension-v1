import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { mailReset, mailVerification } from './mail';

/**
 * The project's web config. Not a secret — every Firebase web app ships it; what keeps the data safe is the security
 * rules (each user reads and writes only their own) and the key's restrictions in Google Cloud. Analytics is left out:
 * it doesn't run in an extension.
 */
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA8XkelX3StioOM9aT5Nqxn7kL-SZAbZdQ',
  authDomain: 'web-agent-extension.firebaseapp.com',
  projectId: 'web-agent-extension',
  storageBucket: 'web-agent-extension.firebasestorage.app',
  messagingSenderId: '857395780027',
  appId: '1:857395780027:web:c7de824a27f8ccb1b0cc9e',
};

let auth: Auth | null = null;

export function firebaseApp(): FirebaseApp {
  return getApps().length ? getApp() : initializeApp(FIREBASE_CONFIG);
}

/** The sign-in, kept in the extension's own storage (IndexedDB) — not a page's, and nothing loaded from outside. */
export function firebaseAuth(): Auth {
  if (!auth) auth = initializeAuth(firebaseApp(), { persistence: indexedDBLocalPersistence });
  return auth;
}

export type Account = Pick<User, 'uid' | 'email' | 'emailVerified' | 'displayName'>;

const accountOf = (u: User | null): Account | null => (u ? { uid: u.uid, email: u.email, emailVerified: u.emailVerified, displayName: u.displayName } : null);

/** Called with the signed-in account (null when signed out), now and on every change. */
export function watchAccount(on: (a: Account | null) => void): () => void {
  return onAuthStateChanged(firebaseAuth(), (u) => on(accountOf(u)));
}

// Signing up and in (with a username or an e-mail): usernames.ts.

/** “Set your password”: our own e-mail (server/), else Firebase's plain one. */
export async function resetPassword(email: string): Promise<void> {
  if (!(await mailReset(email))) await sendPasswordResetEmail(firebaseAuth(), email.trim());
}

export async function resendVerification(): Promise<void> {
  const u = firebaseAuth().currentUser;
  if (u && !(await mailVerification())) await sendEmailVerification(u);
}

/** The account as Firebase has it now (after the user clicked the link in the verification e-mail). */
export async function refreshAccount(): Promise<Account | null> {
  const u = firebaseAuth().currentUser;
  if (!u) return null;
  await reload(u);
  // A new sign-in token too: the rules read “e-mail confirmed” from it, and the old one still said it wasn't.
  if (u.emailVerified) await u.getIdToken(true);
  return accountOf(firebaseAuth().currentUser);
}

/**
 * The sign-in token says the e-mail is confirmed — fetched anew when it doesn't yet (it was made before the user
 * clicked the link, and lasts an hour): until then the database refuses every read and write.
 */
export async function freshToken(): Promise<void> {
  const u = firebaseAuth().currentUser;
  if (!u) return;
  const token = await u.getIdTokenResult();
  if (u.emailVerified && token.claims.email_verified !== true) await u.getIdToken(true);
}

export const signOutNow = () => signOut(firebaseAuth());

/** A Firebase error, said plainly. */
export function authMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  const said: Record<string, string> = {
    'auth/invalid-email': 'That e-mail address isn’t valid.',
    'auth/missing-password': 'Enter your password.',
    'auth/weak-password': 'Use a password of at least 8 characters.',
    'auth/email-already-in-use': 'An account with this e-mail already exists — sign in instead.',
    'auth/invalid-credential': 'The e-mail or password is wrong.',
    'auth/wrong-password': 'The e-mail or password is wrong.',
    'auth/user-not-found': 'No account with this e-mail — create one.',
    'auth/too-many-requests': 'Too many tries. Wait a few minutes, then try again.',
    'auth/network-request-failed': 'No connection to the server. Check the internet and try again.',
    'web-agent/username-taken': 'That username is taken — choose another.',
    'web-agent/names': 'Enter the first and the last name.',
    'web-agent/inactive': 'This account is inactive. Ask your admin to activate it.',
    'web-agent/bad-username': 'A username is 3–30 letters, numbers, dots, dashes or underscores.',
    'auth/operation-not-allowed': 'E-mail sign-in isn’t switched on for this project yet (Firebase → Authentication → Email/Password).',
  };
  return said[code] ?? 'Something went wrong. Try again.';
}
