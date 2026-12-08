import { App, Button, Empty, Input, Modal, Popconfirm, Segmented, Select, Table, Tag, Tooltip } from 'antd';
import { CheckCircle2, CloudOff, KeyRound, LogOut, Mail, Pencil, RefreshCw, ShieldCheck, UserPlus, UserRound } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { authMessage, resetPassword } from '@/shared/firebase/app';
import { logEvent, signOutLogged } from '@/shared/firebase/audit';
import { mailInvite } from '@/shared/firebase/mail';
import { addUser, chooseUsername, isRootEmail, roleLabel, rolesFor, validUsername, type NewUser, type Role } from '@/shared/firebase/usernames';
import { fullName, listProfiles, myProfile, sendReset, setDisabled, setNames, setRole, type Profile } from '@/shared/firebase/profiles';
import type { SyncStatus } from '@/shared/firebase/sync';
import { useAccount, useCan } from '../../hooks/useAccount';
import { useAppName } from '../../hooks/useAppName';
import { PageHeader, Section, SettingRow } from './parts';
import { CloudCheckSection } from './CloudCheck';

/** “2 min ago”, “just now”. */
export function ago(at: number | undefined, now = Date.now()): string {
  if (!at) return 'never';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(at).toLocaleDateString();
}

/** What the sync is doing, in a few words. */
export function syncLine(s: SyncStatus): string {
  if (s.state === 'syncing') return 'Syncing…';
  if (s.state === 'error') return 'Not synced — will try again';
  if (s.state === 'synced') return `Synced ${ago(s.at)}`;
  return 'Starting sync…';
}

export function AccountPage() {
  const app = useAppName();
  const state = useAccount();
  const { message } = App.useApp();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [newName, setNewName] = useState('');
  const uid = state?.account.uid;
  useEffect(() => {
    if (uid) void myProfile(uid).then(setProfile);
  }, [uid]);
  if (!state) return null;
  const { account, admin, role, sync } = state;
  const pick = () =>
    void chooseUsername(newName)
      .then(() => {
        message.success('Username saved — you can sign in with it now.');
        return myProfile(account.uid).then(setProfile);
      })
      .catch((err) => message.error(authMessage(err)));
  return (
    <>
      <PageHeader title="Account" description="Who is signed in, and how your setup is kept in the cloud." />
      <Section title="Signed in">
        <SettingRow label="Username" description="Sign in with it, or with your e-mail.">
          {profile?.username ? (
            <span className="account-email">{profile.username}</span>
          ) : profile === undefined ? (
            <span className="sync-state">…</span>
          ) : (
            <span className="account-pick">
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Choose a username" aria-label="Choose a username" onPressEnter={pick} />
              <Button type="primary" disabled={!validUsername(newName)} onClick={pick}>
                Save
              </Button>
            </span>
          )}
        </SettingRow>
        <SettingRow label="E-mail" description="Your agents, knowledge bases and history are kept with this account.">
          <span className="account-email">
            <UserRound size={15} aria-hidden /> {account.email}
            <Tag icon={admin ? <ShieldCheck size={12} /> : undefined} className="account-tag">
              {roleLabel(role)}
            </Tag>
          </span>
        </SettingRow>
        <SettingRow label="Password" description="We’ll e-mail you a link to set a new one.">
          <Button
            icon={<KeyRound size={15} />}
            onClick={() =>
              void resetPassword(account.email ?? '')
                .then(() => message.success(`Sent to ${account.email}`))
                .catch(() => message.error('Couldn’t send it. Try again.'))
            }
          >
            Change password
          </Button>
        </SettingRow>
        <SettingRow label="Sign out" description="This browser forgets the account until you sign in again. Your data stays in the cloud.">
          <Popconfirm title={`Sign out of ${app}?`} okText="Sign out" onConfirm={() => void signOutLogged()}>
            <Button danger icon={<LogOut size={15} />}>
              Sign out
            </Button>
          </Popconfirm>
        </SettingRow>
      </Section>
      <Section title="Cloud sync">
        <SettingRow label="Status" description="Agents, skills, tools, sites, settings and knowledge bases. Your history goes too, without the people in it (names, dates of birth, e-mails, phones, NHIs and addresses are taken out).">
          <span className={`sync-state sync-${sync.state}`}>
            {sync.state === 'error' ? <CloudOff size={15} aria-hidden /> : sync.state === 'syncing' ? <RefreshCw size={15} className="spin" aria-hidden /> : <CheckCircle2 size={15} aria-hidden />}
            {syncLine(sync)}
          </span>
        </SettingRow>
        <SettingRow label="API keys" description="Never leave this browser. Add them on each browser you sign in on (Models).">
          <span className="sync-state">Kept here only</span>
        </SettingRow>
      </Section>
      <CloudCheckSection uid={account.uid} />
    </>
  );
}

/** Added by an admin and never signed in: the profile was made with the account, and touched again only on a sign-in. */
const invited = (u: Profile) => !u.disabled && !!u.createdAt && u.lastSeen - u.createdAt < 10_000;

export function AdminPage() {
  const app = useAppName();
  const state = useAccount();
  const { message } = App.useApp();
  const [users, setUsers] = useState<Profile[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  /** Loads the list; `asked` — the admin pressed Refresh, so they see it working and that it's done. */
  const load = (asked = false) => {
    setError('');
    setRefreshing(true);
    void listProfiles(state?.account.uid ?? '', !!state?.superAdmin)
      .then((list) => {
        setUsers(list);
        if (asked) message.success(`List updated — ${list.length} user${list.length === 1 ? '' : 's'}`);
      })
      .catch(() => setError('Couldn’t load the users. Check that the security rules are published.'))
      .finally(() => setRefreshing(false));
  };
  useEffect(() => {
    if (state?.admin) load();
  }, [state?.admin, state?.superAdmin]);
  const shown = useMemo(() => (users ?? []).filter((u) => `${u.email} ${u.username ?? ''} ${fullName(u)}`.toLowerCase().includes(query.trim().toLowerCase())), [users, query]);
  const [adding, setAdding] = useState(false);
  const blank: NewUser = { firstName: '', lastName: '', username: '', email: '', role: 'controller' };
  const [form, setForm] = useState<NewUser>(blank);
  const field = (k: keyof NewUser) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const formOk = !!form.firstName.trim() && !!form.lastName.trim() && validUsername(form.username) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim());
  const [addBusy, setAddBusy] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [names, setNamesForm] = useState({ firstName: '', lastName: '' });
  // Adding and changing users: the role's right (a Super Admin always has it; the rules check it too).
  const canManage = useCan()('users.manage');
  if (!state) return null;
  if (!state.admin) return <Navigate to="/account" replace />;
  /** The roles this admin may give (an Admin never gives Super Admin). */
  const roles = rolesFor(state.role);
  const roleOptions = roles.map((r) => ({ value: r, label: roleLabel(r) }));
  /** May this admin change the user? Never themselves, never the first Super Admin; a Super Admin only if one too. */
  const mayManage = (u: Profile) => canManage && u.uid !== state.account.uid && !isRootEmail(u.email) && (state.superAdmin || (u.role !== 'superadmin' && u.by === state.account.uid));
  const label = (u: Pick<Profile, 'email' | 'firstName' | 'lastName'>) => fullName(u) || u.email;
  /** Their name: those they may manage, and their own. */
  const mayRename = (u: Profile) => u.uid === state.account.uid || mayManage(u);
  const saveNames = () => {
    const u = editing;
    if (!u) return;
    void setNames(u.uid, names.firstName, names.lastName)
      .then(() => {
        message.success('Name saved');
        if (u.uid !== state.account.uid) void logEvent('admin', 'renamed_user', `Renamed ${label(u)} to ${names.firstName.trim()} ${names.lastName.trim()}`, { user: u.email });
        setUsers((list) => (list ?? []).map((x) => (x.uid === u.uid ? { ...x, firstName: names.firstName.trim(), lastName: names.lastName.trim() } : x)));
        setEditing(null);
        if (u.uid === state.account.uid) state.reloadProfile();
      })
      .catch(() => message.error('Couldn’t save it.'));
  };

  const add = () => {
    setAddBusy(true);
    void addUser(form)
      .then(() => {
        message.success(`${form.firstName.trim()} ${form.lastName.trim()} added as ${roleLabel(form.role)} — they got e-mails to confirm the address and set a password.`);
        void logEvent('admin', 'added_user', `Added ${form.firstName.trim()} ${form.lastName.trim()} as ${roleLabel(form.role)}`, { user: form.email.trim(), username: form.username.trim(), role: form.role });
        setAdding(false);
        setForm(blank);
        setTimeout(load, 1500);
      })
      .catch((err) => message.error(authMessage(err)))
      .finally(() => setAddBusy(false));
  };

  const changeRole = (u: Profile, role: Role) =>
    void setRole(u.uid, role, state.account.uid)
      .then(() => {
        message.success(`${fullName(u) || u.email} is now ${roleLabel(role)}`);
        void logEvent('admin', 'changed_role', `Made ${label(u)} ${roleLabel(role)} (was ${roleLabel(u.role)})`, { user: u.email, role, was: u.role ?? 'controller' });
        setUsers((list) => (list ?? []).map((x) => (x.uid === u.uid ? { ...x, role } : x)));
      })
      .catch(() => message.error('Couldn’t change the role.'));

  const toggle = (u: Profile) =>
    void setDisabled(u.uid, !u.disabled)
      .then(() => {
        message.success(u.disabled ? `${u.email} is active again — they can sign in` : `${u.email} is inactive — they can’t sign in`);
        void logEvent('admin', u.disabled ? 'activated_user' : 'deactivated_user', `${u.disabled ? 'Activated' : 'Deactivated'} ${label(u)}`, { user: u.email });
        setUsers((list) => (list ?? []).map((x) => (x.uid === u.uid ? { ...x, disabled: !u.disabled } : x)));
      })
      .catch(() => message.error('Couldn’t change it.'));

  return (
    <>
      <PageHeader
        title="Users"
        description={`The people who use ${app}. Make someone inactive and they can’t sign in or read their data until you activate them again — nothing of theirs is deleted.`}
        actions={
          <span className="admin-actions">
            <Button icon={<RefreshCw size={15} className={refreshing ? 'spin' : undefined} />} disabled={refreshing} onClick={() => load(true)}>
              Refresh
            </Button>
            {canManage && (
              <Button type="primary" icon={<UserPlus size={15} />} onClick={() => setAdding(true)}>
                Add user
              </Button>
            )}
          </span>
        }
      />
      <Modal
        open={adding}
        title="Add a user"
        okText="Add user"
        confirmLoading={addBusy}
        okButtonProps={{ disabled: !formOk }}
        onOk={add}
        onCancel={() => setAdding(false)}
        destroyOnHidden
      >
        <p className="auth-sub">They get an e-mail to confirm the address and one to set their own password. They can sign in with the username or the e-mail.</p>
        <div className="auth-form">
          <div className="add-names">
            <span>
              <label className="auth-label" htmlFor="add-first">
                First name
              </label>
              <Input id="add-first" value={form.firstName} onChange={field('firstName')} autoComplete="off" />
            </span>
            <span>
              <label className="auth-label" htmlFor="add-last">
                Last name
              </label>
              <Input id="add-last" value={form.lastName} onChange={field('lastName')} autoComplete="off" />
            </span>
          </div>
          <label className="auth-label" htmlFor="add-username">
            Username
          </label>
          <Input id="add-username" value={form.username} onChange={field('username')} placeholder="3–30 letters or numbers" autoComplete="off" />
          <label className="auth-label" htmlFor="add-email">
            E-mail
          </label>
          <Input id="add-email" type="email" value={form.email} onChange={field('email')} placeholder="name@example.com" autoComplete="off" />
          <span className="auth-label" id="add-role">
            Role
          </span>
          <Segmented<Role>
            block
            aria-labelledby="add-role"
            value={form.role}
            onChange={(role) => setForm((f) => ({ ...f, role }))}
            options={roleOptions}
          />
          <p className="auth-hint">
            {form.role === 'superadmin'
              ? 'A Super Admin manages everyone, the shared tools and the extension’s name.'
              : form.role === 'admin'
                ? 'An Admin adds Admins and Controllers, changes their role and name, and makes them inactive or active again.'
                : `A Controller only uses ${app} — they can’t add or change anyone.`}
          </p>
        </div>
      </Modal>
      <Modal open={!!editing} title={`Edit ${editing ? fullName(editing) || editing.email : ''}`} okText="Save" okButtonProps={{ disabled: !names.firstName.trim() || !names.lastName.trim() }} onOk={saveNames} onCancel={() => setEditing(null)} destroyOnHidden>
        <div className="auth-form">
          <div className="add-names">
            <span>
              <label className="auth-label" htmlFor="edit-first">
                First name
              </label>
              <Input id="edit-first" value={names.firstName} onChange={(e) => setNamesForm((n) => ({ ...n, firstName: e.target.value }))} autoComplete="off" />
            </span>
            <span>
              <label className="auth-label" htmlFor="edit-last">
                Last name
              </label>
              <Input id="edit-last" value={names.lastName} onChange={(e) => setNamesForm((n) => ({ ...n, lastName: e.target.value }))} autoComplete="off" />
            </span>
          </div>
        </div>
      </Modal>
      <Section>
        <Input.Search placeholder="Search by name, username or e-mail" allowClear value={query} onChange={(e) => setQuery(e.target.value)} className="admin-search" aria-label="Search users by e-mail" />
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <Table<Profile>
          rowKey="uid"
          loading={(users === null && !error) || refreshing}
          dataSource={shown}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 640 }}
          locale={{ emptyText: <Empty description="No users yet" /> }}
          columns={[
            {
              title: 'User',
              dataIndex: 'email',
              render: (email: string, u) => (
                <span className="admin-user">
                  <span className="admin-who">
                    <strong>{fullName(u) || u.username || email}</strong>
                    <span>{[u.username, email].filter(Boolean).join(' · ')}</span>
                  </span>
                  {u.uid === state.account.uid && <Tag className="account-tag">You</Tag>}
                </span>
              ),
            },
            {
              title: 'Role',
              dataIndex: 'role',
              filters: [
                { text: 'Super Admin', value: 'superadmin' },
                { text: 'Admin', value: 'admin' },
                { text: 'Controller', value: 'controller' },
              ],
              onFilter: (v, u) => u.role === v,
              render: (role: Role | undefined, u) =>
                !mayManage(u) ? (
                  <Tag className="account-tag">{roleLabel(role)}</Tag>
                ) : (
                  <Select<Role>
                    size="small"
                    value={role ?? 'controller'}
                    aria-label={`Role of ${u.email}`}
                    onChange={(next) => changeRole(u, next)}
                    options={roleOptions}
                    style={{ width: 130 }}
                  />
                ),
            },
            { title: 'Joined', dataIndex: 'createdAt', render: (at: number) => (at ? new Date(at).toLocaleDateString() : '—'), sorter: (a, b) => a.createdAt - b.createdAt },
            { title: 'Last active', dataIndex: 'lastSeen', render: (at: number, u) => (invited(u) ? 'Never' : ago(at)), sorter: (a, b) => a.lastSeen - b.lastSeen, defaultSortOrder: 'descend' },
            { title: 'Spent', dataIndex: 'spent', render: (n?: number) => `$${(n ?? 0).toFixed(3)}`, sorter: (a, b) => (a.spent ?? 0) - (b.spent ?? 0) },
            {
              title: 'Status',
              dataIndex: 'disabled',
              render: (off: boolean | undefined, u) =>
                off ? (
                  <Tag color="error">Inactive</Tag>
                ) : invited(u) ? (
                  <Tooltip title="Added, but hasn’t signed in yet — the invite e-mail is waiting for them.">
                    <Tag color="warning">Invited</Tag>
                  </Tooltip>
                ) : (
                  <Tag color="success">Active</Tag>
                ),
            },
            {
              title: '',
              key: 'actions',
              align: 'right',
              render: (_: unknown, u) => (
                <span className="admin-actions">
                  {invited(u) && mayManage(u) && (
                    <Tooltip title="Send the invite e-mail again">
                      <Button
                        size="small"
                        icon={<Mail size={14} />}
                        aria-label={`Send ${u.email} the invite again`}
                        onClick={() =>
                          void mailInvite(u.email).then((ok) => (ok ? message.success(`Invite sent to ${u.email}`) : message.error('Couldn’t send it.')))
                        }
                      />
                    </Tooltip>
                  )}
                  {mayRename(u) && (
                    <Tooltip title={u.uid === state.account.uid ? 'Edit your name' : 'Edit their name'}>
                      <Button
                        size="small"
                        icon={<Pencil size={14} />}
                        aria-label={`Edit the name of ${u.email}`}
                        onClick={() => {
                          setNamesForm({ firstName: u.firstName ?? '', lastName: u.lastName ?? '' });
                          setEditing(u);
                        }}
                      />
                    </Tooltip>
                  )}
                  {(mayManage(u) || u.uid === state.account.uid) && <Tooltip title="E-mail them a link to set a new password">
                    <Button
                      size="small"
                      icon={<KeyRound size={14} />}
                      aria-label={`Send ${u.email} a password reset`}
                      onClick={() =>
                        void sendReset(u.email)
                          .then(() => {
                            message.success(`Sent to ${u.email}`);
                            if (u.uid !== state.account.uid) void logEvent('admin', 'password_reset', `Sent ${label(u)} a password reset`, { user: u.email });
                          })
                          .catch(() => message.error('Couldn’t send it.'))
                      }
                    />
                  </Tooltip>}
                  {mayManage(u) && (
                    <Popconfirm
                      title={u.disabled ? `Activate ${u.email}?` : `Make ${u.email} inactive?`}
                      description={u.disabled ? 'They can sign in and use it again.' : `They can’t sign in to ${app} until you activate them. Their account and data are kept.`}
                      okText={u.disabled ? 'Activate' : 'Make inactive'}
                      okButtonProps={{ danger: !u.disabled }}
                      onConfirm={() => toggle(u)}
                    >
                      <Button size="small" danger={!u.disabled}>
                        {u.disabled ? 'Activate' : 'Deactivate'}
                      </Button>
                    </Popconfirm>
                  )}
                </span>
              ),
            },
          ]}
        />
      </Section>
    </>
  );
}
