import { Button } from 'antd';
import { CheckCircle2, FlaskConical, Loader2, XCircle } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { ProposedEntry } from '@/agent/crawler/merge';
import { AgentRun } from '@/agent/runtime/agentRun';
import { sleep } from '@/shared/utils';
import { formatCost, taskCost } from '@/shared/utils/cost';
import { useStore } from 'react-redux';
import type { AppStore } from '@/store';
import type { ActiveTab } from '../../hooks/useActiveTab';

/** A workflow that only looks (opens, finds, shows) — never one that adds, changes, sends or removes. */
const LOOKS = /\b(open|view|find|look up|browse|check|review|show|search|list|see|reach|go to)\b/i;
const CHANGES = /\b(add|new|create|edit|update|change|delete|remove|save|book|send|pay|assign|unassign|cancel|deactivate|activate|approve|reject|submit|import|upload|reset|move|merge|print|email|sign)\b/i;
export const looksOnly = (p: Pick<ProposedEntry, 'title' | 'trigger'>) => {
  const text = `${p.title} ${p.trigger ?? ''}`;
  return LOOKS.test(text) && !CHANGES.test(text);
};

/** At most this many workflows are tried: each is a model task (a few cents at most). */
const MAX_CHECKS = 3;

type Result = { id: string; title: string; state: 'running' | 'ok' | 'failed'; note: string };

/**
 * After a crawl: the site's agent does a few of the learned workflows that only look, with the knowledge just
 * learned, from the site's start page. One that fails is unticked (the agent won't follow it) with why; one that works
 * keeps its steps for replay. An approval asked on the way is declined — nothing is changed.
 */
export function WorkflowCheck({ tab, proposals, startUrl, setProposals }: { tab: ActiveTab; proposals: ProposedEntry[]; startUrl: string; setProposals: (p: ProposedEntry[]) => void }) {
  const store = useStore() as AppStore;
  const candidates = useMemo(() => proposals.filter((p) => p.kind === 'workflow' && p.selected && looksOnly(p)).slice(0, MAX_CHECKS), [proposals]);
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState(false);
  const runRef = useRef<AgentRun | null>(null);

  const check = async () => {
    if (tab.windowId === null || !candidates.length) return;
    setBusy(true);
    setResults(candidates.map((p) => ({ id: p.id, title: p.title, state: 'running', note: 'Waiting…' })));
    const failed = new Map<string, string>();
    for (const p of candidates) {
      const set = (patch: Partial<Result>) => setResults((rs) => rs.map((r) => (r.id === p.id ? { ...r, ...patch } : r)));
      set({ note: 'Trying it…' });
      // From the site's start page, as a user would.
      if (tab.id !== null && startUrl) {
        await chrome.tabs.update(tab.id, { url: startUrl }).catch(() => undefined);
        await sleep(2500);
      }
      // The config now: what the crawl saved so far is in it (the site, its knowledge base and its agent).
      const config = store.getState().config.config;
      const host = (() => {
        try {
          return new URL(startUrl).host;
        } catch {
          return '';
        }
      })();
      // The site's own agent (made with its knowledge base), else the default one.
      const site = config.sites.find((x) => x.enabled && x.sites.some((h) => h.toLowerCase() === host.toLowerCase()));
      const agent = config.agents.find((a) => site?.agentIds.includes(a.id)) ?? config.agents.find((a) => a.id === config.settings.defaultAgentId) ?? config.agents[0];
      const run: AgentRun = new AgentRun({
        request: p.trigger?.trim() || p.title,
        agent,
        config,
        windowId: tab.windowId,
        tabId: tab.id,
        history: [],
        // Nothing is changed while checking: an approval is declined.
        onEvent: (e) => {
          if (e.type === 'approval' && e.prompt) run.respond(e.prompt.id, false);
        },
      });
      runRef.current = run;
      const task = await run.start().catch(() => null);
      runRef.current = null;
      const cost = task ? taskCost(task) : null;
      const took = task?.endedAt ? `${Math.round((task.endedAt - task.startedAt) / 1000)} s` : '';
      if (task?.status === 'done') set({ state: 'ok', note: `Worked — ${task.steps.length} step${task.steps.length === 1 ? '' : 's'}, ${took}${cost !== null ? `, ${formatCost(cost)}` : ''}.` });
      else {
        const why = task?.error || 'It did not finish.';
        failed.set(p.id, why);
        set({ state: 'failed', note: `${why} — unticked, so the agent won't follow it. Read it, fix it, then tick it again.` });
      }
    }
    // The ones that failed are not used until fixed.
    if (failed.size) setProposals(proposals.map((p) => (failed.has(p.id) ? { ...p, selected: false } : p)));
    setBusy(false);
  };

  if (!candidates.length) return null;
  return (
    <div className="crawl-group workflow-check">
      <div className="crawl-group-title">Check the workflows</div>
      <p className="crawl-stale-lede">
        The site’s agent tries {candidates.length === 1 ? 'the workflow' : `${candidates.length} workflows`} that only look (nothing is saved or changed), with what was just learned. One that fails is unticked.
      </p>
      {results.map((r) => (
        <div key={r.id} className={`crawl-entry workflow-result is-${r.state}`}>
          <div className="crawl-entry-head">
            {r.state === 'running' ? <Loader2 size={14} className="spin" aria-hidden /> : r.state === 'ok' ? <CheckCircle2 size={14} aria-hidden /> : <XCircle size={14} aria-hidden />}
            <span className="crawl-stale-title">{r.title}</span>
          </div>
          <div className="crawl-stale-why">{r.note}</div>
        </div>
      ))}
      <div className="crawl-actions">
        {busy ? (
          <Button size="small" onClick={() => runRef.current?.cancel()}>
            Stop checking
          </Button>
        ) : (
          <Button size="small" icon={<FlaskConical size={14} />} onClick={() => void check()}>
            {results.length ? 'Check again' : `Try ${candidates.length === 1 ? 'it' : `these ${candidates.length}`}`}
          </Button>
        )}
      </div>
    </div>
  );
}
