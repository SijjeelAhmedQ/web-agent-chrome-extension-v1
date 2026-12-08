import { App, Button, Empty, InputNumber, Popconfirm, Select, Table, Tag, Tooltip } from 'antd';
import { RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { auditRetention, clearUserLog, DEFAULT_RETENTION_DAYS, listEvents, listStats, logEvent, purgeOld, setAuditRetention, type AuditEvent, type AuditType, type UserStats } from '@/shared/firebase/audit';
import { fullName, listProfiles, type Profile } from '@/shared/firebase/profiles';
import { roleLabel } from '@/shared/firebase/usernames';
import { useAccount } from '../../hooks/useAccount';
import { ago } from './AccountPages';
import { PageHeader, Section, SettingRow } from './parts';

/** Every user (a Super Admin sees them all), loaded once per page. */
function useUsers() {
  const state = useAccount();
  const [users, setUsers] = useState<Profile[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => {
    if (!state) return;
    setBusy(true);
    setError('');
    void listProfiles(state.account.uid, true)
      .then(setUsers)
      .catch(() => setError('Couldn’t load the users. Check that the security rules are published.'))
      .finally(() => setBusy(false));
  };
  useEffect(load, [state?.account.uid]);
  return { users, error, busy, load };
}

const who = (u: Profile | undefined) => (u ? fullName(u) || u.username || u.email : 'Unknown user');

// ---------------------------------------------------------------- Overview

interface Row extends Profile {
  stats?: UserStats;
}

/** Each user: what they have (agents, skills, sites, knowledge), how their tasks went, what they spent. */
export function OverviewPage() {
  const { users, error, busy, load } = useUsers();
  const [stats, setStats] = useState<Map<string, UserStats> | null>(null);
  const [statsError, setStatsError] = useState('');
  const loadStats = () =>
    void listStats()
      .then(setStats)
      .catch(() => setStatsError('Couldn’t load what each user has. Check that the security rules are published.'));
  useEffect(loadStats, []);
  const rows: Row[] = useMemo(() => (users ?? []).map((u) => ({ ...u, stats: stats?.get(u.uid) })), [users, stats]);
  const total = (f: (s: UserStats) => number) => rows.reduce((n, r) => n + (r.stats ? f(r.stats) : 0), 0);

  return (
    <>
      <PageHeader
        title="Overview"
        description="Every user: what they have made, how their tasks went and what they spent. What a user has is counted by their own extension, so it shows after they next open it with this version."
        actions={
          <Button
            icon={<RefreshCw size={15} className={busy ? 'spin' : undefined} />}
            disabled={busy}
            onClick={() => {
              load();
              loadStats();
            }}
          >
            Refresh
          </Button>
        }
      />
      <Section>
        <div className="overview-totals">
          <span>
            <strong>{rows.length}</strong> users
          </span>
          <span>
            <strong>{rows.filter((r) => !r.disabled).length}</strong> active
          </span>
          <span>
            <strong>{total((s) => s.tasks.total)}</strong> tasks
          </span>
          <span>
            <strong>{total((s) => s.knowledge.reduce((n, k) => n + k.entries, 0))}</strong> knowledge entries
          </span>
          <span>
            <strong>${rows.reduce((n, r) => n + (r.spent ?? 0), 0).toFixed(2)}</strong> spent
          </span>
        </div>
        {(error || statsError) && (
          <p className="auth-error" role="alert">
            {error || statsError}
          </p>
        )}
        <Table<Row>
          rowKey="uid"
          loading={(users === null && !error) || busy}
          dataSource={rows}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 860 }}
          locale={{ emptyText: <Empty description="No users yet" /> }}
          expandable={{ expandedRowRender: (r) => <UserDetail stats={r.stats} />, rowExpandable: (r) => !!r.stats }}
          columns={[
            {
              title: 'User',
              key: 'user',
              render: (_: unknown, u) => (
                <span className="admin-who">
                  <strong>{who(u)}</strong>
                  <span>{[u.username, u.email].filter(Boolean).join(' · ')}</span>
                </span>
              ),
            },
            { title: 'Role', dataIndex: 'role', render: (r: Profile['role'], u) => (u.disabled ? <Tag color="error">Inactive</Tag> : <Tag className="account-tag">{roleLabel(r)}</Tag>) },
            { title: 'Last active', dataIndex: 'lastSeen', render: (at: number) => ago(at), sorter: (a, b) => a.lastSeen - b.lastSeen, defaultSortOrder: 'descend' },
            {
              title: 'Tasks',
              key: 'tasks',
              sorter: (a, b) => (a.stats?.tasks.total ?? 0) - (b.stats?.tasks.total ?? 0),
              render: (_: unknown, r) =>
                r.stats ? (
                  <Tooltip title={`${r.stats.tasks.done} done · ${r.stats.tasks.failed} failed · ${r.stats.tasks.cancelled} stopped`}>
                    <span>
                      {r.stats.tasks.total}
                      {r.stats.tasks.total > 0 && <span className="overview-rate"> · {Math.round((r.stats.tasks.done / r.stats.tasks.total) * 100)}% done</span>}
                    </span>
                  </Tooltip>
                ) : (
                  '—'
                ),
            },
            { title: 'Agents', key: 'agents', render: (_: unknown, r) => r.stats?.agents.length ?? '—' },
            { title: 'Skills', key: 'skills', render: (_: unknown, r) => r.stats?.skills.length ?? '—' },
            { title: 'Sites', key: 'sites', render: (_: unknown, r) => r.stats?.sites.length ?? '—' },
            {
              title: 'Knowledge',
              key: 'knowledge',
              sorter: (a, b) => (a.stats?.knowledge.reduce((n, k) => n + k.entries, 0) ?? 0) - (b.stats?.knowledge.reduce((n, k) => n + k.entries, 0) ?? 0),
              render: (_: unknown, r) => (r.stats ? `${r.stats.knowledge.reduce((n, k) => n + k.entries, 0)} in ${r.stats.knowledge.length}` : '—'),
            },
            { title: 'Spent', dataIndex: 'spent', render: (n?: number) => `$${(n ?? 0).toFixed(3)}`, sorter: (a, b) => (a.spent ?? 0) - (b.spent ?? 0) },
            {
              title: '',
              key: 'log',
              align: 'right',
              render: (_: unknown, u) => (
                <Tooltip title="Open their audit log">
                  <Link to={`/audit?user=${encodeURIComponent(u.uid)}`} aria-label={`Audit log of ${who(u)}`}>
                    <Button size="small" icon={<ScrollText size={14} />} />
                  </Link>
                </Tooltip>
              ),
            },
          ]}
        />
      </Section>
    </>
  );
}

function UserDetail({ stats }: { stats?: UserStats }) {
  if (!stats) return null;
  const list = (label: string, items: string[]) => (
    <div className="overview-list">
      <strong>{label}</strong>
      <span>{items.length ? items.join(', ') : 'None'}</span>
    </div>
  );
  return (
    <div className="overview-detail">
      {list('Agents', stats.agents)}
      {list('Skills', stats.skills)}
      {list('Sites', stats.sites)}
      {list('Model connections', stats.models)}
      {list('Custom tools', stats.tools)}
      {list(
        'Knowledge bases',
        stats.knowledge.map((k) => `${k.name} (${k.entries}${k.lastCrawlAt ? `, crawled ${new Date(k.lastCrawlAt).toLocaleDateString()}` : ''})`),
      )}
      <div className="overview-list">
        <strong>Counted</strong>
        <span>
          {ago(stats.at)} · version {stats.v}
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Audit log

const TYPES: { value: AuditType; label: string; color?: string }[] = [
  { value: 'session', label: 'Sign-in' },
  { value: 'task', label: 'Task', color: 'blue' },
  { value: 'agent', label: 'Agent', color: 'purple' },
  { value: 'skill', label: 'Skill', color: 'purple' },
  { value: 'site', label: 'Site', color: 'cyan' },
  { value: 'knowledge', label: 'Knowledge', color: 'cyan' },
  { value: 'crawl', label: 'Crawl', color: 'cyan' },
  { value: 'model', label: 'Model', color: 'geekblue' },
  { value: 'tool', label: 'Tool', color: 'geekblue' },
  { value: 'history', label: 'History', color: 'gold' },
  { value: 'admin', label: 'Admin', color: 'orange' },
  { value: 'error', label: 'Error', color: 'red' },
];
const typeTag = (t: AuditType, action: string) => {
  const info = TYPES.find((x) => x.value === t);
  const failed = t === 'task' && action !== 'done';
  return <Tag color={failed ? (action === 'failed' ? 'red' : 'default') : info?.color}>{info?.label ?? t}</Tag>;
};

const PAGE = 100;
/** Old events are deleted once a browser session, when a Super Admin first opens the log. */
let purgedThisSession = false;

/** One user's events, newest first; the retention setting. Super Admin only (the rules say so too). */
export function AuditPage() {
  const state = useAccount();
  const { message } = App.useApp();
  const { users, error: usersError } = useUsers();
  const [params, setParams] = useSearchParams();
  const uid = params.get('user') ?? '';
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [types, setTypes] = useState<AuditType[]>([]);
  const [days, setDays] = useState<number | null>(null);
  const [daysDraft, setDaysDraft] = useState<number>(DEFAULT_RETENTION_DAYS);

  useEffect(() => {
    void auditRetention().then((d) => {
      setDays(d);
      setDaysDraft(d);
    });
  }, []);
  // Old events go once the users and the retention are known.
  useEffect(() => {
    if (purgedThisSession || !users || days === null) return;
    purgedThisSession = true;
    void purgeOld(
      users.map((u) => u.uid),
      days,
    )
      .then((n) => n > 0 && message.info(`Deleted ${n} event${n === 1 ? '' : 's'} older than ${days} days`))
      .catch(() => undefined);
  }, [users, days]);

  const load = (before?: number) => {
    if (!uid) return;
    setBusy(true);
    setError('');
    void listEvents(uid, PAGE, before)
      .then((list) => {
        setEvents((had) => (before ? [...(had ?? []), ...list] : list));
        setMore(list.length === PAGE);
      })
      .catch(() => setError('Couldn’t load the log. Check that the security rules are published.'))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    setEvents(null);
    load();
  }, [uid]);

  const shown = useMemo(() => (events ?? []).filter((e) => !types.length || types.includes(e.type)), [events, types]);
  const user = users?.find((u) => u.uid === uid);
  if (!state) return null;

  const saveDays = () =>
    void setAuditRetention(daysDraft, state.account.uid)
      .then(() => {
        setDays(daysDraft);
        message.success(`Events are kept ${daysDraft} days`);
        void logEvent('admin', 'retention_changed', `Audit log kept ${daysDraft} days (was ${days})`, { days: daysDraft });
      })
      .catch(() => message.error('Couldn’t save it.'));

  const clear = () =>
    void clearUserLog(uid)
      .then(() => {
        setEvents([]);
        message.success(`Cleared the log of ${who(user)}`);
        void logEvent('admin', 'audit_cleared', `Cleared the audit log of ${who(user)}`, { user: user?.email ?? uid });
      })
      .catch(() => message.error('Couldn’t clear it.'));

  return (
    <>
      <PageHeader
        title="Audit log"
        description="What each user did: sign-ins, each task (what was asked, how it ended, where it got stuck), what they made, changed or deleted, the errors the extension hit, and what admins did. Summaries only — no page content, and no e-mails, phone numbers, dates, ids or keys."
        actions={
          uid ? (
            <span className="admin-actions">
              <Button icon={<RefreshCw size={15} className={busy ? 'spin' : undefined} />} disabled={busy} onClick={() => load()}>
                Refresh
              </Button>
              <Popconfirm title={`Clear the whole log of ${who(user)}?`} description="Every event of theirs is deleted. This can’t be undone." okText="Clear log" okButtonProps={{ danger: true }} onConfirm={clear}>
                <Button danger icon={<Trash2 size={15} />} disabled={busy || !events?.length}>
                  Clear log
                </Button>
              </Popconfirm>
            </span>
          ) : undefined
        }
      />
      <Section>
        <div className="audit-filters">
          <Select
            showSearch
            placeholder="Choose a user"
            value={uid || undefined}
            loading={users === null && !usersError}
            onChange={(v: string) => setParams({ user: v })}
            optionFilterProp="label"
            options={(users ?? []).map((u) => ({ value: u.uid, label: `${who(u)} · ${u.email}` }))}
            style={{ minWidth: 300 }}
            aria-label="User"
          />
          <Select mode="multiple" allowClear placeholder="All kinds" value={types} onChange={setTypes} options={TYPES} style={{ minWidth: 220 }} aria-label="Kinds of events" />
        </div>
        {(error || usersError) && (
          <p className="auth-error" role="alert">
            {error || usersError}
          </p>
        )}
        {!uid ? (
          <Empty description="Choose a user to see their log" />
        ) : (
          <>
            <Table<AuditEvent>
              rowKey="id"
              size="small"
              loading={events === null || busy}
              dataSource={shown}
              pagination={false}
              scroll={{ x: 720 }}
              locale={{ emptyText: <Empty description={types.length ? 'No events of these kinds' : 'No events yet'} /> }}
              expandable={{ expandedRowRender: (e) => <EventDetail event={e} />, rowExpandable: (e) => !!e.data && Object.keys(e.data).length > 0 }}
              columns={[
                {
                  title: 'When',
                  dataIndex: 'at',
                  width: 170,
                  render: (at: number) => (
                    <Tooltip title={at ? new Date(at).toLocaleString() : ''}>
                      <span>{at ? `${new Date(at).toLocaleDateString()} ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '…'}</span>
                    </Tooltip>
                  ),
                },
                { title: 'Kind', dataIndex: 'type', width: 110, render: (t: AuditType, e) => typeTag(t, e.action) },
                { title: 'What', dataIndex: 'summary', render: (s: string) => <span className="audit-summary">{s}</span> },
                { title: 'Where', dataIndex: 'page', width: 110, render: (p?: string, e?: AuditEvent) => <span className="audit-meta">{[p, e?.v && `v${e.v}`].filter(Boolean).join(' · ')}</span> },
              ]}
            />
            {more && (
              <div className="audit-more">
                <Button disabled={busy} onClick={() => load(events?.at(-1)?.at)}>
                  Load older
                </Button>
              </div>
            )}
          </>
        )}
      </Section>
      <Section title="Keeping the log">
        <SettingRow label="Keep events for" description="Older events are deleted when a Super Admin opens this page.">
          <span className="branding-name">
            <InputNumber min={1} max={3650} value={daysDraft} onChange={(v) => setDaysDraft(Number(v) || 1)} addonAfter="days" aria-label="Days to keep events" />
            <Button type="primary" disabled={days === null || daysDraft === days} onClick={saveDays}>
              Save
            </Button>
          </span>
        </SettingRow>
      </Section>
    </>
  );
}

const LABELS: Record<string, string> = {
  request: 'Request',
  result: 'Answer',
  error: 'Error',
  errorCode: 'Error code',
  stuckAt: 'Stuck at',
  site: 'Site',
  agent: 'Agent',
  steps: 'Steps',
  seconds: 'Seconds',
  cost: 'Cost ($)',
  calls: 'Model calls',
};

function EventDetail({ event }: { event: AuditEvent }) {
  const entries = Object.entries(event.data ?? {});
  return (
    <dl className="audit-detail">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{LABELS[k] ?? k}</dt>
          <dd>{k === 'stack' ? <pre>{String(v)}</pre> : String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}
