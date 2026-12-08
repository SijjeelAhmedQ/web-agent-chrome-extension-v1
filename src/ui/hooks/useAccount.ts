import { createContext, useContext } from 'react';
import type { Account } from '@/shared/firebase/app';
import type { SyncStatus } from '@/shared/firebase/sync';
import type { Role } from '@/shared/firebase/usernames';
import type { Profile } from '@/shared/firebase/profiles';
import { allowed, DEFAULT_PERMISSIONS, type Permission, type RolePermissions } from '@/shared/permissions';

/** The signed-in user, as every page of the extension sees it. */
export interface AccountState {
  account: Account;
  /** Manages users (an Admin or a Super Admin). */
  admin: boolean;
  /** Super Admin: also manages Super Admins, the shared tools and the extension's name. */
  superAdmin: boolean;
  role: Role;
  /** Their username and name (null: not read yet, or none). */
  profile: Profile | null;
  /** Reads the profile again (after a name was changed). */
  reloadProfile: () => void;
  sync: SyncStatus;
  /** What each role may do (the Super Admin sets it on the Access page). */
  permissions: RolePermissions;
}

export const AccountContext = createContext<AccountState | null>(null);

/** The signed-in user (inside the sign-in gate there always is one). */
export function useAccount(): AccountState | null {
  return useContext(AccountContext);
}

/**
 * May the signed-in user do it? A page or button they may not use is not shown at all. Outside the sign-in gate
 * (tests, a page without it): what a Controller may do by default.
 */
export function useCan(): (p: Permission) => boolean {
  const state = useContext(AccountContext);
  return (p: Permission) => allowed(state?.role ?? 'controller', state?.permissions ?? DEFAULT_PERMISSIONS, p);
}
