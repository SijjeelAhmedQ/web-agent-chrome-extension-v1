import { App, Button, Popconfirm, Switch, Table, Tag, Tooltip } from 'antd';
import { RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { savePermissions } from '@/shared/firebase/access';
import { logEvent } from '@/shared/firebase/audit';
import { DEFAULT_PERMISSIONS, EDITABLE_ROLES, PERMISSIONS, type EditableRole, type Permission, type PermissionInfo, type RolePermissions } from '@/shared/permissions';
import { roleLabel } from '@/shared/firebase/usernames';
import { useAccount } from '../../hooks/useAccount';
import { PageHeader, Section } from './parts';

const same = (a: RolePermissions, b: RolePermissions) => EDITABLE_ROLES.every((r) => a[r].length === b[r].length && a[r].every((p) => b[r].includes(p)));

/**
 * What an Admin and a Controller may do — a Super Admin only (the security rules say so too). A Super Admin always may do
 * everything, so no one can lock the Super Admins out.
 */
export function AccessPage() {
  const state = useAccount();
  const { message } = App.useApp();
  const saved = state?.permissions ?? DEFAULT_PERMISSIONS;
  const [draft, setDraft] = useState<RolePermissions>(saved);
  const [busy, setBusy] = useState(false);
  // Someone else (another Super Admin) saved: show theirs, unless this one has changes of their own.
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(saved);
  }, [saved, dirty]);
  const rows = useMemo(() => PERMISSIONS.filter((p) => p.grantable), []);
  if (!state) return null;

  const flip = (role: EditableRole, key: Permission, on: boolean) => {
    setDirty(true);
    setDraft((d) => ({ ...d, [role]: on ? [...d[role], key] : d[role].filter((p) => p !== key) }));
  };
  const changed = !same(draft, saved);
  const save = (next: RolePermissions, word: string) => {
    setBusy(true);
    void savePermissions(next, state.account.uid)
      .then(() => {
        setDirty(false);
        message.success(word);
        const diff = EDITABLE_ROLES.flatMap((r) => [
          ...next[r].filter((p) => !saved[r].includes(p)).map((p) => `${roleLabel(r)} +${p}`),
          ...saved[r].filter((p) => !next[r].includes(p)).map((p) => `${roleLabel(r)} −${p}`),
        ]);
        void logEvent('admin', 'access_changed', `Changed access rights (${diff.length} change${diff.length === 1 ? '' : 's'})`, { changes: diff.join(', ') });
      })
      .catch(() => message.error('Couldn’t save it. Check that the security rules are published.'))
      .finally(() => setBusy(false));
  };

  const column = (role: EditableRole) => ({
    title: roleLabel(role),
    key: role,
    width: 120,
    align: 'center' as const,
    render: (_: unknown, p: PermissionInfo) =>
      p.adminOnly && role !== 'admin' ? (
        <Tooltip title="Only an Admin can manage users (the security rules allow nothing else).">
          <Switch size="small" checked={false} disabled aria-label={`${p.label} for ${roleLabel(role)}`} />
        </Tooltip>
      ) : (
        <Switch size="small" checked={draft[role].includes(p.key)} disabled={busy} onChange={(on) => flip(role, p.key, on)} aria-label={`${p.label} for ${roleLabel(role)}`} />
      ),
  });

  return (
    <>
      <PageHeader
        title="Access rights"
        description="What each role may see and do. Something a role may not do is not shown to them at all. A Super Admin may always do everything."
        actions={
          <span className="admin-actions">
            <Popconfirm
              title="Go back to the defaults?"
              description="Admins and Controllers get what they had before access rights existed."
              okText="Use defaults"
              onConfirm={() => save(DEFAULT_PERMISSIONS, 'Defaults saved')}
            >
              <Button icon={<RotateCcw size={15} />} disabled={busy || same(saved, DEFAULT_PERMISSIONS)}>
                Defaults
              </Button>
            </Popconfirm>
            {changed && (
              <Button
                disabled={busy}
                onClick={() => {
                  setDirty(false);
                  setDraft(saved);
                }}
              >
                Undo
              </Button>
            )}
            <Button type="primary" loading={busy} disabled={!changed} onClick={() => save(draft, 'Saved — everyone sees it in a few seconds')}>
              Save
            </Button>
          </span>
        }
      />
      {(['Pages', 'Actions'] as const).map((group) => (
        <Section key={group} title={group} description={group === 'Pages' ? 'Which pages are in their menu.' : 'Which buttons they have.'}>
          <Table<PermissionInfo>
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={rows.filter((r) => r.group === group)}
            scroll={{ x: 560 }}
            columns={[
              {
                title: group === 'Pages' ? 'Page' : 'Action',
                key: 'label',
                render: (_: unknown, p) => (
                  <span className="admin-who">
                    <strong>{p.label}</strong>
                    <span>{p.description}</span>
                  </span>
                ),
              },
              {
                title: 'Super Admin',
                key: 'superadmin',
                width: 120,
                align: 'center',
                render: () => <Tag className="account-tag">Always</Tag>,
              },
              ...EDITABLE_ROLES.map(column),
            ]}
          />
        </Section>
      ))}
    </>
  );
}
