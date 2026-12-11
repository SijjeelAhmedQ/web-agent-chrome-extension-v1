import { Button } from 'antd';
import { ArrowLeft, CheckCircle2, CircleHelp, FlaskConical, Loader2, MinusCircle, Wrench, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { useStore } from 'react-redux';
import { checkRequest, CHECK_SIZE, fixRequest, joinChecks, knowledgeScore, parseFixed, parseVerdict, pickForCheck, tidyFixed } from '@/agent/crawler/knowledgeCheck';
import { knowledgeBaseFor } from '@/agent/crawler/merge';
import { AgentRun } from '@/agent/runtime/agentRun';
import type { KnowledgeBase, KnowledgeCheckItem } from '@/shared/types/config';
import type { TaskRecord } from '@/shared/types/history';
import { sleep } from '@/shared/utils';
import { formatCost, taskCost } from '@/shared/utils/cost';
import { useAppDispatch, useAppSelector, type AppStore } from '@/store';
import { configActions } from '@/store/configSlice';
import type { ActiveTab } from '../../hooks/useActiveTab';

type Row = KnowledgeCheckItem & { state: 'waiting' | 'running' | 'done' | 'fixing' | 'fixed' };

const ICON = { correct: CheckCircle2, partly: MinusCircle, wrong: XCircle, unclear: CircleHelp };
const LABEL = { correct: 'Correct', partly: 'Partly right', wrong: 'Wrong', unclear: 'No verdict' };
const needsFix = (r: Pick<Row, 'verdict'>) => r.verdict === 'wrong' || r.verdict === 'partly';

/**
 * “Check this site's knowledge”: the site's agent takes ten entries, one at a time, to the live site — looking only,
 * every approval declined — and says whether each is still right. Gives the site its Knowledge correct %. An entry found
 * wrong or partly right can be fixed (the agent looks again and writes it anew) or turned off. Nothing runs by itself:
 * each check or fix is a button — they cost money.
 */
export function KnowledgeCheckView({ tab, onBack }: { tab: ActiveTab; onBack: () => void }) {
  const store = useStore() as AppStore;
  const dispatch = useAppDispatch();
  const config = useAppSelector((s) => s.config.config);
  const kb = knowledgeBaseFor(config, tab.url);
  const [fresh, setFresh] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  /** A check ran in this view (its % is shown) — not only fixes. */
  const [checked, setChecked] = useState(false);
  const [spent, setSpent] = useState(0);
  const runRef = useRef<AgentRun | null>(null);
  const stopped = useRef(false);

  const latest = (): KnowledgeBase | undefined => store.getState().config.config.knowledgeBases?.find((k) => k.id === kb?.id);
  const save = (next: KnowledgeBase) => dispatch(configActions.upsertKnowledgeBase({ ...next, updatedAt: Date.now() }));
  // Before a check in this view: what the last one found to fix, so it can be fixed later too.
  const rows: Row[] = fresh.length ? fresh : (kb?.check?.items ?? []).filter((i) => needsFix(i) && kb?.entries.some((e) => e.id === i.entryId && e.enabled)).map((i) => ({ ...i, state: 'done' }));
  const setRow = (id: string, patch: Partial<Row>) => setFresh((rs) => (rs.length ? rs : rows).map((r) => (r.entryId === id ? { ...r, ...patch } : r)));

  /** One look-only task for the site's agent, from the site's start page; approvals declined. */
  const runAgent = async (request: string, texts: string[] = []): Promise<TaskRecord | null> => {
    if (!kb || tab.windowId === null) return null;
    if (tab.id !== null && kb.startUrl) {
      await chrome.tabs.update(tab.id, { url: kb.startUrl }).catch(() => undefined);
      await sleep(2500);
    }
    const cfg = store.getState().config.config;
    const site = cfg.sites.find((s) => s.enabled && s.sites.some((h) => kb.sites.some((k) => k.toLowerCase() === h.toLowerCase())));
    const agent = cfg.agents.find((a) => site?.agentIds.includes(a.id)) ?? cfg.agents.find((a) => a.id === cfg.settings.defaultAgentId) ?? cfg.agents[0];
    const run: AgentRun = new AgentRun({
      request,
      agent,
      config: cfg,
      windowId: tab.windowId,
      tabId: tab.id,
      history: [],
      onText: (t) => texts.push(t),
      onEvent: (ev) => {
        if (ev.type === 'approval' && ev.prompt) run.respond(ev.prompt.id, false);
      },
    });
    runRef.current = run;
    const task = await run.start().catch(() => null);
    runRef.current = null;
    const cost = task ? (taskCost(task) ?? 0) : 0;
    setSpent((s) => s + cost);
    return task;
  };

  const start = async () => {
    if (!kb) return;
    const picked = pickForCheck(kb.entries, kb.check);
    if (!picked.length) return;
    stopped.current = false;
    setBusy(true);
    setSpent(0);
    setChecked(true);
    setFresh(picked.map((e) => ({ entryId: e.id, title: e.title, kind: e.kind, verdict: 'unclear', note: '', state: 'waiting' })));
    const done: KnowledgeCheckItem[] = [];
    for (const e of picked) {
      if (stopped.current) break;
      setRow(e.id, { state: 'running' });
      const task = await runAgent(checkRequest(e));
      const v = task?.status === 'done' ? parseVerdict(task.result) : { verdict: 'unclear' as const, note: task?.error || (stopped.current ? 'Stopped.' : 'The check did not finish.') };
      const item: KnowledgeCheckItem = { entryId: e.id, title: e.title, kind: e.kind, ...v, cost: task ? (taskCost(task) ?? 0) : 0 };
      done.push(item);
      setRow(e.id, { ...item, state: 'done' });
    }
    // Kept with the knowledge base: the site's Knowledge correct %, and which entries were checked when.
    const now = latest();
    if (now && done.length) save({ ...now, check: joinChecks(now.check, done, now.entries) });
    setBusy(false);
  };

  /**
   * The agent looks again and writes the entry anew; the new text replaces the old (an entry the user wrote is never
   * changed). Its verdict is taken off the check: the next check may take it again.
   */
  const fixOne = async (r: Row): Promise<boolean> => {
    const entry = latest()?.entries.find((e) => e.id === r.entryId);
    if (!entry || (entry.source !== 'crawl' && entry.source !== 'task')) {
      setRow(r.entryId, { note: `${r.note} — written by you, so it is not changed: edit it in Sites → Knowledge.` });
      return false;
    }
    setRow(r.entryId, { state: 'fixing' });
    const texts: string[] = [];
    const task = await runAgent(fixRequest(entry, r.note), texts);
    // In its final answer — or in what it wrote before (“the corrected entry is above”).
    const found = task?.status === 'done' ? ([task.result ?? '', ...texts.reverse()].map(parseFixed).find(Boolean) ?? null) : null;
    // Its title written again as the first line (“New tag — what its buttons do”): not part of the text.
    const bare = (s: string) => s.replace(/^#+\s*/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
    const written = found && bare(found.split('\n')[0]) === bare(entry.title) ? found.split('\n').slice(1).join('\n').trim() : found;
    // The live data the fix brought in (names, record numbers, counts) taken out; a workflow without its steps refused.
    const tidy = written ? tidyFixed(written, entry) : null;
    const text = tidy && 'text' in tidy ? tidy.text : null;
    const now = latest();
    if (!text || !now) {
      const why = tidy && 'reject' in tidy ? tidy.reject : task?.error || 'no corrected entry came back';
      setRow(r.entryId, { state: 'done', note: `${r.note} — could not fix it: ${why}.` });
      return false;
    }
    const changed = text.trim() !== entry.content.trim();
    save({
      ...now,
      entries: now.entries.map((e) => (e.id === entry.id ? { ...e, content: text, updatedAt: Date.now() } : e)),
      ...(now.check ? { check: { ...now.check, items: now.check.items.filter((i) => i.entryId !== entry.id) } } : {}),
    });
    setRow(r.entryId, { state: 'fixed', note: changed ? 'Fixed — the entry was written anew from the live site.' : 'Looked again: the entry was right after all — left as it was.' });
    return true;
  };

  const fixAll = async () => {
    stopped.current = false;
    setBusy(true);
    setSpent(0);
    for (const r of rows.filter((x) => x.state === 'done' && needsFix(x))) {
      if (stopped.current) break;
      await fixOne(r);
    }
    setBusy(false);
  };

  const turnOff = (entryId: string) => {
    const now = latest();
    if (now) save({ ...now, entries: now.entries.map((e) => (e.id === entryId ? { ...e, enabled: false, updatedAt: Date.now() } : e)) });
  };

  const finished = fresh.filter((r) => r.state === 'done' || r.state === 'fixed');
  const score = knowledgeScore({ items: finished });
  const last = kb?.check;
  const toFix = rows.filter((r) => r.state === 'done' && needsFix(r));
  const offOf = (id: string) => latest()?.entries.find((e) => e.id === id)?.enabled === false;

  return (
    <main className="chat crawl">
      <div className="crawl-head">
        <button type="button" className="icon-btn small" aria-label="Back to chat" onClick={onBack}>
          <ArrowLeft size={15} />
        </button>
        <div className="crawl-head-text">
          <div className="crawl-title">Check this site’s knowledge</div>
          <div className="crawl-sub">{kb ? kb.name : 'No knowledge for this site'}</div>
        </div>
      </div>
      <div className="crawl-body">
        {!kb ? (
          <p className="crawl-stale-lede">This site has no knowledge base yet. Learn it first (“learn this site”).</p>
        ) : (
          <>
            <p className="crawl-stale-lede">
              The site’s agent takes {CHECK_SIZE} entries of its knowledge to the live site, one at a time, and says whether each is still right — about 3 cents for ten on a small model. It only
              looks: anything that saves, sends or deletes is declined. An entry found wrong can be fixed (about half a cent each). Nothing runs unless you press a button.
              {last && !fresh.length && ` Last check: ${knowledgeScore(last) ?? '—'}% correct, ${new Date(last.at).toLocaleDateString()}.`}
            </p>
            {(fresh.length > 0 || spent > 0) && (
              <div className="crawl-note">
                {checked && (score === null ? 'Checking… · ' : <strong>Knowledge correct {score}% · </strong>)}
                {checked && `${finished.length} of ${fresh.length} checked`}
                {spent > 0 ? ` · ${formatCost(spent)} spent` : ''}
              </div>
            )}
            {!fresh.length && toFix.length > 0 && <div className="crawl-group-title">From the last check — to fix</div>}
            {rows.map((r) => {
              const Icon = r.state === 'fixed' ? Wrench : r.state === 'done' ? ICON[r.verdict] : r.state === 'running' || r.state === 'fixing' ? Loader2 : CircleHelp;
              const tone = r.state === 'fixed' || (r.state === 'done' && r.verdict === 'correct') ? 'ok' : r.state === 'done' && needsFix(r) ? 'failed' : 'running';
              return (
                <div key={r.entryId} className={`crawl-entry workflow-result is-${tone}`}>
                  <div className="crawl-entry-head">
                    <Icon size={14} className={r.state === 'running' || r.state === 'fixing' ? 'spin' : undefined} aria-hidden />
                    <span className="crawl-stale-title">{r.title}</span>
                    <span className="pill">{r.state === 'fixed' ? 'Fixed' : r.state === 'fixing' ? 'Fixing' : r.state === 'done' ? LABEL[r.verdict] : r.state === 'running' ? 'Checking' : 'Waiting'}</span>
                  </div>
                  {r.note && <div className="crawl-stale-why">{r.note}</div>}
                  {r.state === 'done' && needsFix(r) && !busy && (
                    <div className="crawl-actions">
                      <Button size="small" icon={<Wrench size={13} />} disabled={offOf(r.entryId)} onClick={() => void (async () => (setBusy(true), await fixOne(r), setBusy(false)))()}>
                        Fix it
                      </Button>
                      {r.verdict === 'wrong' && (
                        <Button size="small" disabled={offOf(r.entryId)} onClick={() => turnOff(r.entryId)}>
                          {offOf(r.entryId) ? 'Turned off' : 'Turn it off'}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="crawl-actions">
              {busy ? (
                <Button
                  size="small"
                  onClick={() => {
                    stopped.current = true;
                    runRef.current?.cancel();
                  }}
                >
                  Stop
                </Button>
              ) : (
                <>
                  {toFix.length > 1 && (
                    <Button size="small" icon={<Wrench size={14} />} disabled={tab.windowId === null} onClick={() => void fixAll()}>
                      Fix all {toFix.length} (about {formatCost(toFix.length * 0.005)})
                    </Button>
                  )}
                  <Button type="primary" size="small" icon={<FlaskConical size={14} />} disabled={tab.windowId === null} onClick={() => void start()}>
                    {fresh.length ? 'Check 10 more' : `Check ${CHECK_SIZE} entries`}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
