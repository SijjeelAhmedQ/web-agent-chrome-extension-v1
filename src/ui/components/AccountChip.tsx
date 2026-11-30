import { App, Dropdown } from 'antd';
import { LogOut, UserRound, Users } from 'lucide-react';
import { signOutNow } from '@/shared/firebase/app';
import { useAccount } from '../hooks/useAccount';
import { syncLine } from '../pages/options/AccountPages';
import { openConfiguration } from '../utils/navigation';

/** Who is signed in, in the side panel's header: their initial; a click shows the e-mail, the sync and Sign out. */
export function AccountChip() {
  const state = useAccount();
  // The app's own modal: it takes the theme (the static Modal.confirm opened light on a dark panel).
  const { modal } = App.useApp();
  if (!state) return null;
  const { account, admin, sync } = state;
  const email = account.email ?? '';
  const initial = (email.trim()[0] ?? '?').toUpperCase();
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
                {/* A long e-mail breaks after its @, not in the middle of a word. */}
                <span className="chip-email">{email.replace('@', '@​')}</span>
                <span className={`chip-sync sync-${sync.state}`}>
                  {admin ? 'Admin · ' : 'Controller · '}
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
            onClick: () => modal.confirm({ title: 'Sign out of Web Agent?', okText: 'Sign out', okButtonProps: { danger: true }, onOk: () => signOutNow() }),
          },
        ],
      }}
    >
      <button type="button" className={`account-chip sync-${sync.state}`} aria-label={`Signed in as ${email}`} title={email}>
        {initial}
      </button>
    </Dropdown>
  );
}
