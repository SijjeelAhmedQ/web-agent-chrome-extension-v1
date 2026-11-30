import { createContext, useContext } from 'react';
import type { Account } from '@/shared/firebase/app';
import type { SyncStatus } from '@/shared/firebase/sync';

/** The signed-in user, as every page of the extension sees it. */
export interface AccountState {
  account: Account;
  admin: boolean;
  sync: SyncStatus;
}

export const AccountContext = createContext<AccountState | null>(null);

/** The signed-in user (inside the sign-in gate there always is one). */
export function useAccount(): AccountState | null {
  return useContext(AccountContext);
}
