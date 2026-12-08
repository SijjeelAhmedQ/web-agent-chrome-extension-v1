import { App, Dropdown } from 'antd';
import { LogOut, UserRound, Users } from 'lucide-react';
import { signOutLogged } from '@/shared/firebase/audit';
import { roleLabel } from '@/shared/firebase/usernames';
import { fullName, type Profile } from '@/shared/firebase/profiles';
import { useAccount } from '../hooks/useAccount';
import { useAppName } from '../hooks/useAppName';
import { syncLine } from '../pages/options/AccountPages';
import { openConfiguration } from '../utils/navigation';

/**
 * Who is signed in, in the side panel's header: the initials of their first and last name; a click shows their username,
 * name and e-mail, their role and the sync, and Sign out.
 */
export function AccountChip() {
  const state = useAccount();
  const app = useAppName();
  // The app's own modal: it takes the theme (the static Modal.confirm opened light on a dark panel).
  const { modal } = App.useApp();
  if (!state) return null;
  const { account, admin, role, profile, sync } = state;
  const email = account.email ?? '';
  const name = fullName(profile);
  const initials = initialsOf(profile, email);
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      menu={{
        items: [
          {
            key: 'who',
            disabled: true,
            label: (
              <span className="chip-who">
                {profile?.username && <span className="chip-username">{profile.username}</span>}
                {name && <span className="chip-name">{name}</span>}
                {/* A long e-mail breaks after its @, not in the middle of a word. */}
                <span className={profile?.username || name ? 'chip-mail' : 'chip-username'}>{email.replace('@', '@​')}</span>
                <span className={`chip-sync sync-${sync.state}`}>
                  {roleLabel(role)} ·{' '}
                  {syncLine(sync)}
                </span>
              </span>
            ),
          },
          { type: 'divider' },
          { key: 'account', icon: <UserRound size={15} />, label: 'Account', onClick: () => void openConfiguration('/account') },
          ...(admin ? [{ key: 'users', icon: <Users size={15} />, label: 'Users', onClick: () => void openConfiguration('/admin') }] : []),
          { type: 'divider' },
          {
            key: 'out',
            danger: true,
            icon: <LogOut size={15} />,
            label: 'Sign out',
            onClick: () => modal.confirm({ title: `Sign out of ${app}?`, okText: 'Sign out', okButtonProps: { danger: true }, onOk: () => signOutLogged() }),
          },
        ],
      }}
    >
      <button type="button" className={`account-chip sync-${sync.state}`} aria-label={`Signed in as ${name || profile?.username || email}`} title={name || email}>
        {initials}
      </button>
    </Dropdown>
  );
}

/** "SA" for Sijjeel Ahmed: the first letters of the first and last name; else of the username, else of the e-mail. */
export function initialsOf(p: Pick<Profile, 'firstName' | 'lastName' | 'username'> | null | undefined, email: string): string {
  const both = [p?.firstName, p?.lastName].map((n) => n?.trim()[0] ?? '').join('');
  return (both || p?.username?.trim()[0] || email.trim()[0] || '?').toUpperCase();
}
