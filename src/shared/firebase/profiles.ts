import { collection, deleteDoc, doc, getDoc, getDocs, getFirestore, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import type { Role } from './usernames';
import { firebaseApp, resetPassword, type Account } from './app';

/**
 * Who uses the extension, for the admin: each user's `profiles/{uid}` (written by the user on sign-in — never their own
 * `disabled`), and `admins/{uid}`, which only the Firebase console writes. What the rules enforce, not this code: a user
 * reads and writes only their own profile and data; an admin reads every profile and costs and switches a user off; a
 * switched-off user reads and writes nothing.
 */

export interface Profile {
  uid: string;
  email: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  /** admin: manages the users; controller: does their own work (an admins/{uid} document says which). */
  role?: Role;
  createdAt: number;
  lastSeen: number;
  disabled?: boolean;
  /** Dollars spent by models, as each of the user's browsers counted them (admin only). */
  spent?: number;
}

const db = () => getFirestore(firebaseApp());

/** The user's profile, kept up to date (when last seen). */
export async function touchProfile(account: Account): Promise<void> {
  const ref = doc(db(), 'profiles', account.uid);
  const had = await getDoc(ref).catch(() => null);
  const now = Date.now();
  await setDoc(ref, { email: account.email ?? '', lastSeen: now, ...(had?.exists() ? {} : { createdAt: now }) }, { merge: true });
}

/** Called with whether the user is switched off — now and when an admin changes it. */
export function watchDisabled(uid: string, on: (off: boolean) => void): () => void {
  return onSnapshot(
    doc(db(), 'profiles', uid),
    (snap) => on(snap.data()?.disabled === true),
    () => undefined,
  );
}

/** Is this user an admin (set in the Firebase console: a document at admins/{uid})? */
export async function isAdmin(uid: string): Promise<boolean> {
  return getDoc(doc(db(), 'admins', uid))
    .then((d) => d.exists())
    .catch(() => false);
}

/** Every user, with what each spent — for the admin page. */
export async function listProfiles(): Promise<Profile[]> {
  const [snap, admins] = await Promise.all([getDocs(collection(db(), 'profiles')), getDocs(collection(db(), 'admins')).catch(() => null)]);
  const adminIds = new Set((admins?.docs ?? []).map((d) => d.id));
  const users = snap.docs.map((d) => {
    const p = d.data() as Partial<Profile>;
    return { uid: d.id, email: p.email ?? '', ...(p.username ? { username: p.username } : {}), ...(p.firstName ? { firstName: p.firstName } : {}), ...(p.lastName ? { lastName: p.lastName } : {}), role: adminIds.has(d.id) ? 'admin' : 'controller', createdAt: p.createdAt ?? 0, lastSeen: p.lastSeen ?? 0, ...(p.disabled ? { disabled: true } : {}) } as Profile;
  });
  await Promise.all(
    users.map(async (u) => {
      const costs = await getDocs(collection(db(), 'users', u.uid, 'costs')).catch(() => null);
      let spent = 0;
      for (const c of costs?.docs ?? []) {
        const ledger = JSON.parse(String(c.data().json ?? '{}')) as { days?: Record<string, { cost?: number }> };
        for (const day of Object.values(ledger.days ?? {})) spent += day?.cost ?? 0;
      }
      u.spent = spent;
    }),
  );
  return users.sort((a, b) => b.lastSeen - a.lastSeen);
}

/** Switches a user off (they can't sign in to their data) or on again — admin only, by the rules. */
export const setDisabled = (uid: string, off: boolean) => updateDoc(doc(db(), 'profiles', uid), { disabled: off });

/** Sends the user the e-mail to set a new password. */
export const sendReset = (email: string) => resetPassword(email);

/** The signed-in user's own profile (their username). */
export async function myProfile(uid: string): Promise<Profile | null> {
  const d = await getDoc(doc(db(), 'profiles', uid)).catch(() => null);
  return d?.exists() ? ({ uid, ...(d.data() as Omit<Profile, 'uid'>) } as Profile) : null;
}

/** Makes a user an admin or a controller — an admin only, and never themselves (the rules say so too). */
export async function setRole(uid: string, role: Role): Promise<void> {
  const ref = doc(db(), 'admins', uid);
  if (role === 'admin') await setDoc(ref, { role: 'admin', at: Date.now() });
  else await deleteDoc(ref);
}

/** A user's name, as the admin page and the account page show it. */
export const fullName = (p: Pick<Profile, 'firstName' | 'lastName'> | null | undefined) => [p?.firstName, p?.lastName].filter(Boolean).join(' ');
