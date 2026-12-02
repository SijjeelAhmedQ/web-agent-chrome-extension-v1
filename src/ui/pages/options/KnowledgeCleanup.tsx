import { App, Button, Modal, Progress } from 'antd';
import { RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cleanByCode, cleanWithModel, type CleanupChange } from '@/agent/crawler/cleanup';
import { createClient } from '@/agent/llm';
import { resolveProvider } from '@/agent/runtime/agentRun';
import { meteredClient } from '@/agent/runtime/costLog';
import { crawlerSettings } from '@/shared/constants/defaults';
import { recordCall } from '@/shared/storage/costLedger';
import { getItem, removeItem, setItem } from '@/shared/storage/storage';
import type { AppConfig, KnowledgeBase, KnowledgeEntry } from '@/shared/types/config';
import { useAppDispatch, useAppSelector } from '@/store';
import { configActions } from '@/store/configSlice';

/** The entries as they were before the last clean-up, per knowledge base — for “Undo clean-up”. Only in this browser. */
const backupKey = (kbId: string) => `wa.kbCleanupBackup.${kbId}`;

interface Backup {
  at: number;
  entries: KnowledgeEntry[];
}

async function readBackup(kbId: string): Promise<Backup | null> {
  return (await getItem<Backup>(backupKey(kbId)).catch(() => undefined)) ?? null;
}

/** The model the clean-up uses: the crawler's (Knowledge Gather Agent settings), else the default agent's. */
function cleanupModel(config: AppConfig, kb: KnowledgeBase) {
  const s = crawlerSettings(config.settings);
  const own = s.providerId ? config.providers.find((p) => p.id === s.providerId) : undefined;
  if (own) return { provider: own, model: s.model.trim() || own.defaultModel.trim() };
  const agent = config.agents.find((a) => a.id === config.settings.defaultAgentId) ?? config.agents[0];
  const r = resolveProvider(agent, config, kb.startUrl);
  return { provider: r.provider, model: s.model.trim() || r.model };
}

const WHAT: Record<CleanupChange['what'], string> = { merged: 'Merged', renamed: 'Made general', removed: 'Removed', shortened: 'Shortened', names: 'Names removed' };

/**
 * “Clean up” on a site's knowledge: copies of the same topic joined, entries named after one record made general, the
 * crawl's test data and people's names taken out. Runs, shows every change, and changes nothing until “Apply”.
 */
export function KnowledgeCleanupButton({ kb }: { kb: KnowledgeBase }) {
  const config = useAppSelector((s) => s.config.config);
  const dispatch = useAppDispatch();
  const { message, modal } = App.useApp();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ doing: string; done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ entries: KnowledgeEntry[]; changes: CleanupChange[] } | null>(null);
  const [spent, setSpent] = useState(0);
  const [error, setError] = useState('');
  const [backup, setBackup] = useState<Backup | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    void readBackup(kb.id).then(setBackup);
  }, [kb.id, kb.updatedAt]);

  // Only what a crawl wrote — the user's own (by hand, from a file, or from before entries had a source) stay as they are.
  const crawled = kb.entries.filter((e) => e.source === 'crawl');
  const free = useMemo(() => (open ? cleanByCode(kb.entries) : null), [open, kb.entries]);
  const chars = crawled.reduce((n, e) => n + Math.min(e.content.length, 9000) + e.title.length, 0);
  let modelName = '';
  try {
    modelName = cleanupModel(config, kb).model;
  } catch {
    modelName = '';
  }

  const start = async () => {
    setRunning(true);
    setError('');
    setResult(null);
    setSpent(0);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const code = cleanByCode(kb.entries);
      const { provider, model } = cleanupModel(config, kb);
      let total = 0;
      const client = meteredClient(createClient({ ...provider, thinking: 'off' }), 'worker', () => '', (call) => {
        if (call.cost) setSpent((total += call.cost));
        void recordCall(call, kb.sites[0] || kb.name, `cleanup_${kb.id}`).catch(() => undefined);
      });
      const done = await cleanWithModel(code.entries, { client, model, signal: ctl.signal }, setProgress);
      setResult({ entries: done.entries, changes: [...code.changes, ...done.changes] });
    } catch (err) {
      setError(ctl.signal.aborted ? 'Stopped — nothing was changed.' : err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      setProgress(null);
      abort.current = null;
    }
  };

  const apply = async () => {
    if (!result) return;
    // No undo when it can't be kept — the clean-up still applies.
    await setItem<Backup>(backupKey(kb.id), { at: Date.now(), entries: kb.entries }).catch(() => undefined);
    setBackup({ at: Date.now(), entries: kb.entries });
    dispatch(configActions.upsertKnowledgeBase({ ...kb, entries: result.entries, updatedAt: Date.now() }));
    message.success(`Knowledge cleaned up: ${kb.entries.length} → ${result.entries.length} entries`);
    setOpen(false);
    setResult(null);
  };

  const undo = () =>
    modal.confirm({
      title: 'Undo the last clean-up?',
      content: `The knowledge goes back to the ${backup?.entries.length} entries it had on ${backup ? new Date(backup.at).toLocaleString() : ''}. Changes made since then are lost.`,
      okText: 'Undo clean-up',
      onOk: async () => {
        if (!backup) return;
        dispatch(configActions.upsertKnowledgeBase({ ...kb, entries: backup.entries, updatedAt: Date.now() }));
        await removeItem(backupKey(kb.id)).catch(() => undefined);
        setBackup(null);
        message.success('Clean-up undone');
      },
    });

  const counts = result ? result.changes.reduce<Record<string, number>>((n, c) => ((n[c.what] = (n[c.what] ?? 0) + 1), n), {}) : {};

  return (
    <>
      <Button size="small" icon={<Sparkles size={13} />} onClick={() => setOpen(true)} disabled={!crawled.length}>
        Clean up
      </Button>
      {backup && (
        <Button size="small" icon={<RotateCcw size={13} />} onClick={undo}>
          Undo clean-up
        </Button>
      )}
      <Modal
        open={open}
        title="Clean up the knowledge"
        width={720}
        onCancel={() => {
          abort.current?.abort();
          setOpen(false);
          setResult(null);
        }}
        maskClosable={!running}
        footer={
          result
            ? [
                <Button key="cancel" onClick={() => (setOpen(false), setResult(null))}>
                  Cancel
                </Button>,
                <Button key="apply" type="primary" onClick={apply}>
                  Apply ({kb.entries.length} → {result.entries.length} entries)
                </Button>,
              ]
            : running
              ? [
                  <Button key="stop" danger onClick={() => abort.current?.abort()}>
                    Stop
                  </Button>,
                ]
              : [
                  <Button key="cancel" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>,
                  <Button key="start" type="primary" onClick={start} disabled={!modelName}>
                    Start
                  </Button>,
                ]
        }
      >
        {!result && !running && (
          <div className="cleanup-intro">
            <p>
              Crawls wrote some knowledge more than once under new titles, named entries after one record or person, and kept their own test data. This joins
              each topic into one entry, makes record-named entries general, and takes out test data and people’s names.
            </p>
            <ul>
              <li>
                <strong>{crawled.length}</strong> entries learned by crawling are looked at. The {kb.entries.length - crawled.length} written by you (by hand, from a file, or before entries had a source) are never changed — where an entry disagrees, yours wins.
              </li>
              <li>Free part (no model): {free ? `${kb.entries.length} → ${free.entries.length} entries` : '…'} — a pop-up’s rule kept once per record (“Invoice INV-000055”) joined.</li>
              <li>
                Model part: {modelName ? <strong>{modelName}</strong> : 'no model set — choose one in the crawler settings'} reads about {Math.round(chars / 4 / 1000)}k tokens and writes the merged entries — what it spends shows as it runs, and Stop ends it with nothing changed.
              </li>
              <li>Nothing changes until you press Apply. Undo is kept afterwards.</li>
            </ul>
            {error && <div className="inline-note warning">{error}</div>}
          </div>
        )}
        {running && (
          <div className="cleanup-progress">
            <Progress percent={progress?.total ? Math.round((progress.done / progress.total) * 100) : 0} size="small" />
            <div className="muted">{progress?.doing ?? 'Starting…'}</div>
            {spent > 0 && <div className="muted">Spent so far: ${spent.toFixed(3)}</div>}
          </div>
        )}
        {result && (
          <div className="cleanup-result">
            <div className="inline-note">
              {kb.entries.length} → {result.entries.length} entries.{' '}
              {Object.entries(counts)
                .map(([k, n]) => `${WHAT[k as CleanupChange['what']]}: ${n}`)
                .join(' · ')}
              {spent > 0 && ` · Cost: $${spent.toFixed(3)}`}
            </div>
            <div className="cleanup-list" role="list" aria-label="Changes">
              {result.changes.map((c, i) => (
                <div key={i} className="cleanup-row" role="listitem">
                  <span className="pill">{WHAT[c.what]}</span>
                  <span className="cleanup-main">
                    <strong>{c.title}</strong>
                    <span className="muted">{c.detail}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
