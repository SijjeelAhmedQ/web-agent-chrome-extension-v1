import { App, Button, Input, Popconfirm, Segmented } from 'antd';
import { Download, History, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { removeTasks } from '@/shared/firebase/sync';
import { logEvent } from '@/shared/firebase/audit';
import type { TaskRecord } from '@/shared/types/history';
import { formatDuration } from '@/shared/utils';
import { costPerSuccess, formatCost } from '@/shared/utils/cost';
import { tokenReportCsv } from '@/shared/utils/tokenReport';
import { useAppSelector } from '@/store';
import { ActivityCard } from '../../components/Activity';
import { Markdown } from '../../components/Markdown';
import { TaskRow, TaskStatusIcon } from '../../components/TaskList';
import { EmptyBlock, PageHeader } from './parts';
import { FitList } from './layout';
import { useAccount, useCan } from '../../hooks/useAccount';

type Filter = 'all' | 'running' | 'done' | 'failed' | 'cancelled';

/** The tasks' token report as a CSV file in Downloads. */
function exportTokens(tasks: TaskRecord[]) {
  const url = URL.createObjectURL(new Blob([tokenReportCsv(tasks)], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `web-agent-tokens-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ActivityPage() {
  const tasks = useAppSelector((s) => s.history.tasks);
  const { developerMode, saveHistory } = useAppSelector((s) => s.config.config.settings);
  const { message } = App.useApp();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const uid = useAccount()?.account.uid;
  const can = useCan();
  const [clearing, setClearing] = useState(false);
  const clearAll = async () => {
    setClearing(true);
    try {
      const n = tasks.filter((t) => t.status !== 'running').length;
      await removeTasks(uid, 'all');
      setSelectedId(null);
      void logEvent('history', 'cleared', `Cleared all activity (${n} task${n === 1 ? '' : 's'})`, { tasks: n });
      message.success('Activity cleared');
    } catch {
      message.error('Couldn’t clear it everywhere. Try again.');
    } finally {
      setClearing(false);
    }
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => (filter === 'all' || t.status === filter) && (!q || `${t.request} ${t.site} ${t.agentName} ${t.result ?? ''}`.toLowerCase().includes(q)));
  }, [tasks, filter, query]);

  const selected: TaskRecord | undefined = tasks.find((t) => t.id === selectedId) ?? visible[0];
  // Cost per finished task, of the tasks shown (a search or filter narrows it to one kind of task).
  const costs = useMemo(() => costPerSuccess(visible), [visible]);
  const counts = useMemo(() => {
    const c = { running: 0, done: 0, failed: 0, cancelled: 0 };
    for (const t of tasks) c[t.status]++;
    return c;
  }, [tasks]);

  return (
    <>
      <PageHeader
        title="Activity"
        description={saveHistory ? 'Everything your agents have done, newest first.' : 'Saving activity is off — turn it on in Privacy to keep a record of tasks.'}
        actions={
          tasks.length > 0 && (
            <span className="admin-actions">
              {can('activity.export') && (
                // What each task cost in tokens (the tasks shown — search or filter first), to compare before and after a change.
                <Button icon={<Download size={15} />} onClick={() => exportTokens(visible)} disabled={!visible.length}>
                  Export token report
                </Button>
              )}
              {can('activity.clear') && (
                <Popconfirm
                  title="Clear all activity?"
                  description="Every task and chat is removed, here and on your other browsers. It can’t be undone."
                  okText="Clear all"
                  okButtonProps={{ danger: true }}
                  onConfirm={clearAll}
                >
                  <Button danger icon={<Trash2 size={15} />} loading={clearing}>
                    Clear all
                  </Button>
                </Popconfirm>
              )}
            </span>
          )
        }
      />
      {tasks.length === 0 ? (
        <EmptyBlock icon={<History size={22} />} title="No activity yet" text="Tasks you run from the side panel will appear here." />
      ) : (
        <div className="activity-layout fill">
          <div className="activity-list-pane">
            {costs.done > 0 && (
              <div className="activity-costs" title="Every finished task's cost, with what failed and stopped tasks cost added in — what getting one thing done really costs.">
                <span>
                  <strong>{formatCost(costs.perDone)}</strong> per finished task
                </span>
                {costs.wastedTasks > 0 && (
                  <span className="muted">
                    {formatCost(costs.wasted)} on {costs.wastedTasks} failed or stopped
                  </span>
                )}
              </div>
            )}
            <div className="activity-tools">
              <Input allowClear prefix={<Search size={14} className="muted" />} placeholder="Search tasks" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search tasks" />
              <Segmented<Filter>
                size="small"
                block
                value={filter}
                onChange={setFilter}
                options={[
                  { label: 'All', value: 'all' },
                  ...(counts.running ? [{ label: `Running ${counts.running}`, value: 'running' as const }] : []),
                  { label: `Done ${counts.done}`, value: 'done' },
                  { label: `Failed ${counts.failed}`, value: 'failed' },
                  { label: `Stopped ${counts.cancelled}`, value: 'cancelled' },
                ]}
              />
            </div>
            {visible.length ? (
              <FitList className="activity-list-fit" itemsAs="ul" itemsClassName="task-list" label="Tasks" estimate={76}>
                {visible.map((t) => (
                  <TaskRow key={t.id} task={t} selected={selected?.id === t.id} onSelect={(task) => setSelectedId(task.id)} />
                ))}
              </FitList>
            ) : (
              <div className="muted small pad">No tasks match.</div>
            )}
          </div>
          <div className="activity-detail-pane">
            {selected ? (
              <div className="detail">
                <div className="detail-request">{selected.request}</div>
                <div className="detail-meta">
                  <TaskStatusIcon status={selected.status} />
                  <span>
                    {selected.site} · {selected.agentName} · {new Date(selected.startedAt).toLocaleString()}
                    {selected.endedAt ? ` · ${formatDuration(selected.endedAt - selected.startedAt)}` : ''}
                  </span>
                </div>
                {selected.url && (
                  <a className="detail-url" href={selected.url} target="_blank" rel="noreferrer">
                    {selected.title || selected.url}
                  </a>
                )}
                <ActivityCard task={selected} thinking={false} developer={developerMode} defaultExpanded />
                {selected.status === 'done' && selected.result && (
                  <div className="answer">
                    <Markdown text={selected.result} />
                  </div>
                )}
                {selected.error && selected.status !== 'done' && <div className="notice quiet">{selected.error}</div>}
                {developerMode && selected.errorDetail && <pre className="step-detail mono">{selected.errorDetail}</pre>}
                {can('activity.clear') && selected.status !== 'running' && (
                  <div className="detail-actions">
                    <Button
                      type="text"
                      danger
                      icon={<Trash2 size={14} />}
                      onClick={async () => {
                        const task = selected;
                        await removeTasks(uid, [task.id]).catch(() => undefined);
                        setSelectedId(null);
                        void logEvent('history', 'removed', `Removed a task: ${task.request}`, { request: task.request });
                        message.success('Task removed');
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="muted pad">Select a task to see its steps.</div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
