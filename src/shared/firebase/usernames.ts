import { deleteApp, initializeApp } from 'firebase/app';
import { createUserWithEmailAndPassword, inMemoryPersistence, initializeAuth, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDoc, getFirestore, runTransaction, setDoc, type Firestore } from 'firebase/firestore';
import { FIREBASE_CONFIG, firebaseApp, firebaseAuth } from './app';
import { mailInvite } from './mail';

/**
 * Usernames: sign in with one or with the e-mail. `usernames/{name}` holds the account's e-mail — one name at a time can
 * be looked up (to sign in), never the list (no one can collect the e-mails); a name is taken once, by its own account.
 */

const NAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;

export const cleanUsername = (s: string) => s.trim().toLowerCase();
export const validUsername = (s: string) => NAME.test(cleanUsername(s));

/** The e-mail to sign in with: what was typed if it is one, else the e-mail of that username. */
export async function emailFor(identifier: string): Promise<string> {
  const typed = identifier.trim();
  if (typed.includes('@')) return typed;
  const d = await getDoc(doc(getFirestore(firebaseApp()), 'usernames', cleanUsername(typed)));
  const email = d.exists() ? String(d.data().email ?? '') : '';
  if (!email) throw Object.assign(new Error('no such username'), { code: 'auth/invalid-credential' });
  return email;
}

/** Takes the username for this account — or fails if someone has it. */
async function claim(db: Firestore, uid: string, email: string, username: string, names: { firstName?: string; lastName?: string } = {}): Promise<void> {
  const name = cleanUsername(username);
  if (!NAME.test(name)) throw Object.assign(new Error('bad username'), { code: 'web-agent/bad-username' });
  await runTransaction(db, async (t) => {
    const ref = doc(db, 'usernames', name);
    if ((await t.get(ref)).exists()) throw Object.assign(new Error('taken'), { code: 'web-agent/username-taken' });
    t.set(ref, { uid, email });
  });
  const who = { ...(names.firstName?.trim() ? { firstName: names.firstName.trim() } : {}), ...(names.lastName?.trim() ? { lastName: names.lastName.trim() } : {}) };
  await setDoc(doc(db, 'profiles', uid), { email, username: name, ...who, createdAt: Date.now(), lastSeen: Date.now() }, { merge: true });
}

/** A new account: the e-mail, a username and a password; then the e-mail to confirm it. */
export async function signUp(email: string, username: string, password: string): Promise<void> {
  if (!validUsername(username)) throw Object.assign(new Error('bad username'), { code: 'web-agent/bad-username' });
  const taken = await getDoc(doc(getFirestore(firebaseApp()), 'usernames', cleanUsername(username))).catch(() => null);
  if (taken?.exists()) throw Object.assign(new Error('taken'), { code: 'web-agent/username-taken' });
  const cred = await createUserWithEmailAndPassword(firebaseAuth(), email.trim(), password);
  try {
    await claim(getFirestore(firebaseApp()), cred.user.uid, cred.user.email ?? email.trim(), username);
  } catch (err) {
    // Taken in the meantime: no account without its username.
    await cred.user.delete().catch(() => undefined);
    throw err;
  }
  await sendEmailVerification(cred.user);
}

/** Signs in with a username or an e-mail. */
export async function signIn(identifier: string, password: string): Promise<void> {
  await signInWithEmailAndPassword(firebaseAuth(), await emailFor(identifier), password);
}

/**
 * An admin adds a user: the account is made in a Firebase app of its own (the admin stays signed in), with a password
 * no one knows; the user gets an e-mail to confirm the address and one to set their own password.
 */
/** The two kinds of user: an admin manages the users; a controller does their own work. */
export type Role = 'admin' | 'controller';

export interface NewUser {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  role: Role;
}

export async function addUser({ firstName, lastName, username, email, role }: NewUser): Promise<void> {
  if (!firstName.trim() || !lastName.trim()) throw Object.assign(new Error('names'), { code: 'web-agent/names' });
  if (!validUsername(username)) throw Object.assign(new Error('bad username'), { code: 'web-agent/bad-username' });
  // The invite first (only an admin can write it): without one, the rules let no account take a username or a profile.
  await setDoc(doc(getFirestore(firebaseApp()), 'invites', email.trim().toLowerCase()), { by: firebaseAuth().currentUser?.uid ?? '', at: Date.now() });
  const app = initializeApp(FIREBASE_CONFIG, `add-user-${Date.now()}`);
  try {
    const auth = initializeAuth(app, { persistence: inMemoryPersistence });
    const secret = `${crypto.randomUUID()}A1!`;
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), secret);
    try {
      await claim(getFirestore(app), cred.user.uid, cred.user.email ?? email.trim(), username, { firstName, lastName });
    } catch (err) {
      await cred.user.delete().catch(() => undefined);
      throw err;
    }
    // An admin: so marked by the admin adding them (the rules let only an admin write it).
    if (role === 'admin') await setDoc(doc(getFirestore(firebaseApp()), 'admins', cred.user.uid), { role: 'admin', by: firebaseAuth().currentUser?.uid ?? '', at: Date.now() });
    // Our own e-mail with both steps (server/); else Firebase's two plain ones.
    if (!(await mailInvite(email))) {
      await sendEmailVerification(cred.user);
      await sendPasswordResetEmail(auth, email.trim());
    }
    await signOut(auth);
  } finally {
    await deleteApp(app).catch(() => undefined);
  }
}

/** A username for an account made before usernames (or without one). */
export async function chooseUsername(username: string): Promise<void> {
  const u = firebaseAuth().currentUser;
  if (!u) throw new Error('not signed in');
  await claim(getFirestore(firebaseApp()), u.uid, u.email ?? '', username);
}
