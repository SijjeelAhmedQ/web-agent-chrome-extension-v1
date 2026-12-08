import { doc, getFirestore, onSnapshot, setDoc } from 'firebase/firestore';
import { cleanPermissions, DEFAULT_PERMISSIONS, type RolePermissions } from '../permissions';
import { getItem, setItem } from '../storage/storage';
import { firebaseApp } from './app';

/**
 * The access rights the Super Admin set (`shared/permissions`: { admin: [...], controller: [...] }). Every signed-in
 * member reads them; only a Super Admin writes them (the rules say so). Kept in this browser too, so a page opens with
 * the last rights it saw (not the defaults) before the cloud answers.
 */

const CACHE_KEY = 'wa.permissions';
const ref = () => doc(getFirestore(firebaseApp()), 'shared', 'permissions');

export async function cachedPermissions(): Promise<RolePermissions> {
  const had = await getItem<RolePermissions>(CACHE_KEY).catch(() => undefined);
  return had ? cleanPermissions(had) : DEFAULT_PERMISSIONS;
}

/** Calls `on` with the rights now and each time the Super Admin changes them. */
export function watchPermissions(on: (p: RolePermissions) => void): () => void {
  return onSnapshot(
    ref(),
    (snap) => {
      const next = snap.exists() ? cleanPermissions(snap.data()) : DEFAULT_PERMISSIONS;
      void setItem(CACHE_KEY, next);
      on(next);
    },
    () => undefined,
  );
}

/** Super Admin only (by the rules). */
export async function savePermissions(p: RolePermissions, by: string): Promise<void> {
  const clean = cleanPermissions(p);
  await setDoc(ref(), { admin: clean.admin, controller: clean.controller, by, at: Date.now() });
}
