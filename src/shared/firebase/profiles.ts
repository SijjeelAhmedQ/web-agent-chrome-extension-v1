import { collection, deleteDoc, doc, getDoc, getDocs, getFirestore, onSnapshot, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { isRootEmail, type Role } from './usernames';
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
  /** superadmin / admin: manage users; controller: does their own work (an admins/{uid} document says which). */
  role?: Role;
  createdAt: number;
  lastSeen: number;
  disabled?: boolean;
  /** The uid of the admin who added them (an Admin sees and manages only the users they added). */
  by?: string;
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

/** What an admins/{uid} document (or none) makes a user; the root e-mail is always a Super Admin. */
const roleFrom = (data: { role?: unknown } | undefined, email?: string): Role =>
  isRootEmail(email) ? 'superadmin' : !data ? 'controller' : data.role === 'superadmin' ? 'superadmin' : 'admin';

/** This user's role. */
export async function roleOf(uid: string, email: string | null | undefined): Promise<Role> {
  if (isRootEmail(email)) return 'superadmin';
  return getDoc(doc(db(), 'admins', uid))
    .then((d) => roleFrom(d.exists() ? d.data() : undefined))
    .catch(() => 'controller' as Role);
}

/**
 * The users the signed-in admin may see, with what each spent — for the Users page: a Super Admin everyone; an Admin
 * themselves and the users they added (never a Super Admin). The rules enforce it; this asks only for what they allow.
 */
export async function listProfiles(me: string, superAdmin: boolean): Promise<Profile[]> {
  const profiles = collection(db(), 'profiles');
  const [snap, mine] = await Promise.all([getDocs(superAdmin ? profiles : query(profiles, where('by', '==', me))), superAdmin ? null : getDoc(doc(profiles, me))]);
  const docs = [...snap.docs, ...(mine?.exists() ? [mine] : [])];
  const users = await Promise.all(
    docs.map(async (d) => {
      const p = d.data() as Partial<Profile>;
      const admin = await getDoc(doc(db(), 'admins', d.id)).catch(() => null);
      const role = roleFrom(admin?.exists() ? admin.data() : undefined, p.email);
      return { uid: d.id, email: p.email ?? '', ...(p.username ? { username: p.username } : {}), ...(p.firstName ? { firstName: p.firstName } : {}), ...(p.lastName ? { lastName: p.lastName } : {}), ...(p.by ? { by: p.by } : {}), role, createdAt: p.createdAt ?? 0, lastSeen: p.lastSeen ?? 0, ...(p.disabled ? { disabled: true } : {}) } as Profile;
    }),
  );
  if (superAdmin) await fillAddedBy(users, me);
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

/**
 * Users added before "by" was kept: filled in from their invite (who wrote it), so their Admin sees them. Not for a
 * Super Admin (no Admin sees one) nor the signed-in user. Super Admin only, by the rules.
 */
async function fillAddedBy(users: Profile[], me: string): Promise<void> {
  await Promise.all(
    users
      .filter((u) => !u.by && u.uid !== me && u.role !== 'superadmin' && u.email)
      .map(async (u) => {
        const invite = await getDoc(doc(db(), 'invites', u.email.trim().toLowerCase())).catch(() => null);
        const by = String(invite?.data()?.by ?? '');
        if (!by || by === u.uid) return;
        await updateDoc(doc(db(), 'profiles', u.uid), { by }).catch(() => undefined);
        u.by = by;
      }),
  );
}

/** Switches a user off (they can't sign in to their data) or on again — an admin who may manage them, by the rules. */
export const setDisabled = (uid: string, off: boolean) => updateDoc(doc(db(), 'profiles', uid), { disabled: off });

/** Sends the user the e-mail to set a new password. */
export const sendReset = (email: string) => resetPassword(email);

/** The signed-in user's own profile (their username). */
export async function myProfile(uid: string): Promise<Profile | null> {
  const d = await getDoc(doc(db(), 'profiles', uid)).catch(() => null);
  return d?.exists() ? ({ uid, ...(d.data() as Omit<Profile, 'uid'>) } as Profile) : null;
}

/** A user's first and last name, changed by an admin who may manage them. */
export const setNames = (uid: string, firstName: string, lastName: string) => updateDoc(doc(db(), 'profiles', uid), { firstName: firstName.trim(), lastName: lastName.trim() });

/**
 * Makes a user a Super Admin, an Admin or a Controller — never themselves; an Admin never gives "superadmin" nor
 * changes a Super Admin (the rules say so too).
 */
export async function setRole(uid: string, role: Role, me: string): Promise<void> {
  const ref = doc(db(), 'admins', uid);
  if (role === 'controller') await deleteDoc(ref);
  else await setDoc(ref, { role, by: me, at: Date.now() });
  // A Super Admin is no Admin's to see: they become the one who made them's.
  if (role === 'superadmin') await updateDoc(doc(db(), 'profiles', uid), { by: me });
}

/** A user's name, as the admin page and the account page show it. */
export const fullName = (p: Pick<Profile, 'firstName' | 'lastName'> | null | undefined) => [p?.firstName, p?.lastName].filter(Boolean).join(' ');
