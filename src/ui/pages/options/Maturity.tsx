import { Gauge } from 'lucide-react';
import { useMemo } from 'react';
import type { KnowledgeBase } from '@/shared/types/config';
import { coveragePercent, taskSuccess } from '@/shared/utils/maturity';
import { useAppSelector } from '@/store';
import { knowledgeScore } from '@/agent/crawler/knowledgeCheck';

/** The site's measured numbers: Coverage % from its last crawl, Task success % from the tasks run on it. */
function useMaturity(sites: string[], kb?: KnowledgeBase) {
  const tasks = useAppSelector((s) => s.history.tasks);
  const tasksOk = useMemo(() => taskSuccess(tasks, sites), [tasks, sites]);
  return { coverage: coveragePercent(kb?.coverage), tasks: tasksOk, knowledge: knowledgeScore(kb?.check) };
}

const tone = (p: number | null) => (p === null ? '' : p >= 85 ? 'is-good' : p >= 60 ? 'is-fair' : 'is-low');

/** “Maturity” on a site's Knowledge tab: three measured numbers, each with what it is made of. */
export function MaturityTiles({ sites, kb }: { sites: string[]; kb?: KnowledgeBase }) {
  const { coverage, tasks, knowledge } = useMaturity(sites, kb);
  const c = kb?.coverage;
  return (
    <div className="maturity" aria-label="Maturity">
      <div className="maturity-tile">
        <span className="maturity-label">Coverage</span>
        <strong className={`maturity-value ${tone(coverage)}`}>{coverage === null ? '—' : `${coverage}%`}</strong>
        <span className="maturity-detail">
          {c
            ? `${c.clicked + c.known} of ${c.seen - c.held} controls tried${c.held ? ` · ${c.held} held back for safety` : ''}${c.missed ? ` · ${c.missed} missed` : ''} · crawl of ${new Date(c.at).toLocaleDateString()}`
            : 'Measured by the next crawl of this site.'}
        </span>
      </div>
      <div className="maturity-tile">
        <span className="maturity-label">Knowledge correct</span>
        <strong className={`maturity-value ${tone(knowledge)}`}>{knowledge === null ? '—' : `${knowledge}%`}</strong>
        <span className="maturity-detail">
          {kb?.check?.items.length
            ? `${kb.check.items.filter((i) => i.verdict === 'correct').length} correct, ${kb.check.items.filter((i) => i.verdict === 'partly').length} partly, ${kb.check.items.filter((i) => i.verdict === 'wrong').length} wrong of ${kb.check.items.length} checked on the site · ${new Date(kb.check.at).toLocaleDateString()}`
            : 'Type “check this site’s knowledge” in the side panel on the site.'}
        </span>
      </div>
      <div className="maturity-tile">
        <span className="maturity-label">Task success</span>
        <strong className={`maturity-value ${tone(tasks.percent)}`}>{tasks.percent === null ? '—' : `${tasks.percent}%`}</strong>
        <span className="maturity-detail">
          {tasks.total
            ? `${tasks.done} of ${tasks.total} tasks done${tasks.failed ? ` · ${tasks.failed} failed` : ''}${tasks.stopped ? ` · ${tasks.stopped} stopped` : ''} (Activity)`
            : 'No tasks on this site in Activity yet.'}
        </span>
      </div>
    </div>
  );
}

/** The same two numbers, small, on a site's row in the Sites list. */
export function MaturityPill({ sites, kb }: { sites: string[]; kb?: KnowledgeBase }) {
  const { coverage, tasks, knowledge } = useMaturity(sites, kb);
  if (coverage === null && tasks.percent === null && knowledge === null) return null;
  const pct = (p: number | null) => (p === null ? '—' : `${p}%`);
  return (
    <span
      className="pill"
      title={`Coverage ${coverage === null ? 'not measured' : `${coverage}%`} · Knowledge correct ${knowledge === null ? 'not checked' : `${knowledge}%`} · Task success ${tasks.percent === null ? 'no tasks yet' : `${tasks.percent}% of ${tasks.total}`}`}
    >
      <Gauge size={11} /> {pct(coverage)} · {pct(knowledge)} · {pct(tasks.percent)}
    </span>
  );
}
