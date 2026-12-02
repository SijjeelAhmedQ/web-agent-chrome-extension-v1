import type { KnowledgeBase, KnowledgeEntry } from '@/shared/types/config';
import type { TaskRecord } from '@/shared/types/history';
import { uid } from '@/shared/utils';
import { parseArguments, stripThinking } from '../llm/parse';
import type { ChatMessage } from '../llm/types';
import { sameTopic } from '../crawler/merge';

/**
 * Learning from real use: the user corrects a task (“no, pick the provider from the form's own dropdown”) and the
 * next try works — what made the difference is written into the site's knowledge as a rule, so the agent gets it right
 * the first time next time. One small model call, only when a correction worked.
 */

/** A message that corrects the agent's last task rather than asking something new. */
const CORRECTION = /^(no\b|nope\b|not (that|this|like that|there)\b|wrong\b|that'?s (wrong|not (it|right))|incorrect\b|instead\b|actually\b|you should\b|you need to\b|you have to\b|you must\b|don'?t\b|do not\b|it'?s (in|under|on|at)\b|it is (in|under|on|at)\b|the (right|correct) (one|way|button|field|page|tab|menu) is\b|use the\b|try the\b|click (on )?the\b.*\b(instead|first)\b)/i;

/** How long after a task its correction may come (a message an hour later is a new request). */
const WITHIN_MS = 20 * 60_000;

export function isCorrection(text: string, previous: Pick<TaskRecord, 'endedAt' | 'startedAt'> | null | undefined, now = Date.now()): boolean {
  if (!previous) return false;
  const ended = previous.endedAt ?? previous.startedAt;
  return now - ended <= WITHIN_MS && CORRECTION.test(text.trim());
}

const steps = (t: TaskRecord, max: number) =>
  t.steps
    .filter((s) => s.tool !== 'read_page' && s.label)
    .slice(-max)
    .map((s) => `- ${s.label}${s.status === 'failed' ? ` (failed${s.error ? `: ${s.error.slice(0, 120)}` : ''})` : ''}`)
    .join('\n');

const LESSON_ROLE = `You keep the knowledge a browser agent uses on one website. The agent did a task, the user corrected it, and the next try worked. Write what the agent should know to get it right the first time next time — as one rule about how THIS SITE works.
Answer JSON only: {"title":"short title naming the page, form or task","content":"the rule, 1-4 short lines, exact control names in quotes"} — or {"none":true} when there is nothing about the site to learn (the user only changed their mind, gave a value that was missing, or asked for something else).
No people's names, records, ids or values the user typed; write the kind of thing ("the practice member", "a provider").`;

export function lessonPrompt(before: TaskRecord, correction: string, after: TaskRecord): ChatMessage[] {
  return [
    { role: 'system', content: LESSON_ROLE },
    {
      role: 'user',
      content: [
        `Site: ${before.site}`,
        `The request: ${before.request}`,
        `What the agent did first (${before.status}):\n${steps(before, 15) || '(no steps)'}${before.result ? `\nIts answer: ${before.result.slice(0, 500)}` : ''}${before.error ? `\nError: ${before.error.slice(0, 300)}` : ''}`,
        `The user then said: ${correction}`,
        `The next try (${after.status}):\n${steps(after, 20) || '(no steps)'}${after.result ? `\nIts answer: ${after.result.slice(0, 500)}` : ''}`,
      ].join('\n\n'),
    },
  ];
}

export function parseLesson(raw: string): { title: string; content: string } | null {
  const text = stripThinking(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const { value } = parseArguments(text.slice(start, end + 1));
  if (value.none === true) return null;
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 100) : '';
  const content = typeof value.content === 'string' ? value.content.trim().slice(0, 1200) : '';
  return title && content.length >= 10 ? { title, content } : null;
}

/**
 * The lesson into the knowledge base: into the rule on the same topic if a crawl or an earlier lesson wrote one (its
 * lines joined), never into one the user wrote (theirs holds — the lesson is left out), else a new rule “from a task”.
 * Returns null when nothing was changed.
 */
export function withLesson(kb: KnowledgeBase, lesson: { title: string; content: string }, now = Date.now()): { kb: KnowledgeBase; entry: KnowledgeEntry; updated: boolean } | null {
  const same = kb.entries.find((e) => e.kind === 'rule' && sameTopic(e.title, lesson.title));
  if (same && same.source !== 'crawl' && same.source !== 'task') return null;
  if (same) {
    const have = new Set(same.content.split('\n').map((l) => l.trim().toLowerCase()));
    const add = lesson.content.split('\n').filter((l) => l.trim() && !have.has(l.trim().toLowerCase()));
    if (!add.length) return null;
    const entry: KnowledgeEntry = { ...same, content: `${same.content.trim()}\n${add.join('\n')}`.slice(0, 4000), enabled: true, updatedAt: now };
    return { kb: { ...kb, entries: kb.entries.map((e) => (e.id === same.id ? entry : e)), updatedAt: now }, entry, updated: true };
  }
  const entry: KnowledgeEntry = { id: uid('kb_'), kind: 'rule', title: lesson.title, content: lesson.content, enabled: true, source: 'task', createdAt: now, updatedAt: now };
  return { kb: { ...kb, entries: [...kb.entries, entry], updatedAt: now }, entry, updated: false };
}
