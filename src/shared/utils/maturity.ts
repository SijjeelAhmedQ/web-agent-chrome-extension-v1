import type { CoverageSummary } from '@/shared/types/config';
import { matchesSite } from './index';

/**
 * Measured maturity of a site's agent, not guessed: how much of the site the crawl clicked (Coverage %), and how many
 * of the tasks run on it ended done (Task success %).
 */

/** A control left alone on purpose — it deletes, sends, signs out, or needs the user's OK — not one the crawl missed. */
export const SAFETY_REASON = /needs your OK|you said skip|delet|remov|sign(?:s|ed)? out|log(?:s|ged)? out|\bsends?\b|e-?mail|\bsms\b|invit|\bpay|your own|real person|irreversible|deactivat|archiv|void|refund|cancel/i;

/** The crawl's coverage as the knowledge base keeps it: counts only. */
export function coverageSummary(c: { seen: number; clicked: number; known?: number; left: { why: string; names: string[] }[] }, at = Date.now()): CoverageSummary {
  let held = 0;
  let missed = 0;
  for (const l of c.left) {
    if (SAFETY_REASON.test(l.why)) held += l.names.length;
    else missed += l.names.length;
  }
  return { seen: c.seen, clicked: c.clicked, known: c.known ?? 0, held, missed, at };
}

/**
 * Coverage %: the controls the crawl clicked (or knew from the same control clicked elsewhere) of those it could have
 * clicked — those held back for safety counted apart. Null before a crawl has seen anything.
 */
export function coveragePercent(s: CoverageSummary | undefined): number | null {
  if (!s) return null;
  const base = s.seen - s.held;
  if (base <= 0) return null;
  return Math.round(Math.min(1, (s.clicked + s.known) / base) * 100);
}

export interface TaskSuccess {
  done: number;
  failed: number;
  stopped: number;
  total: number;
  /** Done of all ended tasks; null when there are none yet. */
  percent: number | null;
}

/**
 * Task success %: of the tasks run on the site's addresses (not still running, not a team member's part), those that
 * ended done. A task the user stopped counts as not done — it is usually one that went wrong.
 */
export function taskSuccess(tasks: { url: string; status: string; parentId?: string }[], sites: string[]): TaskSuccess {
  let done = 0;
  let failed = 0;
  let stopped = 0;
  for (const t of tasks) {
    if (t.parentId || t.status === 'running' || !sites.length || !t.url || !matchesSite(t.url, sites)) continue;
    if (t.status === 'done') done++;
    else if (t.status === 'failed') failed++;
    else if (t.status === 'cancelled') stopped++;
  }
  const total = done + failed + stopped;
  return { done, failed, stopped, total, percent: total ? Math.round((done / total) * 100) : null };
}
