import { describe, expect, it } from 'vitest';
import { isCorrection, lessonPrompt, parseLesson, withLesson } from './runtime/lessons';
import type { KnowledgeBase, KnowledgeEntry } from '@/shared/types/config';
import type { TaskRecord } from '@/shared/types/history';

const task = (over: Partial<TaskRecord> = {}): TaskRecord => ({ id: 't', request: 'add a practice member', agentId: 'a', agentName: 'A', url: 'https://x.com/p', site: 'x.com', title: '', status: 'done', startedAt: 1000, endedAt: 2000, steps: [], ...over });
const kb = (entries: KnowledgeEntry[]): KnowledgeBase => ({ id: 'k', name: 'x', sites: ['x.com'], startUrl: 'https://x.com/', enabled: true, entries, neverClick: [], pages: [], createdAt: 1, updatedAt: 1 });
const rule = (title: string, source: KnowledgeEntry['source'], content = 'old line'): KnowledgeEntry => ({ id: title, kind: 'rule', title, content, enabled: true, createdAt: 1, updatedAt: 1, source });

describe('learning from a correction', () => {
  it('tells a correction from a new request, soon after the task', () => {
    const prev = task();
    for (const t of ['No, pick the provider from the form’s own dropdown', 'use the Search button instead', "That's wrong — it's under Billing", 'You need to open the Insurance tab first', 'Actually the date goes in DD/MM/YYYY'])
      expect(isCorrection(t, prev, 3000)).toBe(true);
    for (const t of ['Open the invoices page', 'Add a new holiday', 'What is required for a new tag?']) expect(isCorrection(t, prev, 3000)).toBe(false);
    expect(isCorrection('No, use the other one', prev, 2000 + 60 * 60_000)).toBe(false);
    expect(isCorrection('No', null)).toBe(false);
  });

  it('gives the model both tries and the correction', () => {
    const p = lessonPrompt(task({ status: 'failed', steps: [{ id: '1', label: 'Choosing “Brian” in “Provider” filter', status: 'done', tool: 'select_option', startedAt: 1 }] }), 'no, use the form’s Provider', task({ steps: [{ id: '2', label: 'Choosing in “Provider *”', status: 'done', tool: 'select_option', startedAt: 1 }] }));
    const text = String(p[1].content);
    expect(text).toContain('Provider” filter');
    expect(text).toContain('no, use the form’s Provider');
    expect(text).toContain('“Provider *”');
  });

  it('reads the lesson, or none', () => {
    expect(parseLesson('{"title":"Practice member form — Provider","content":"Choose the provider in the form\'s own \\"Provider *\\" dropdown, not the list filter."}')?.title).toBe('Practice member form — Provider');
    expect(parseLesson('{"none":true}')).toBeNull();
    expect(parseLesson('nothing')).toBeNull();
  });

  it('joins the rule on the same topic, never changes the user’s, else adds one from a task', () => {
    const lesson = { title: 'Practice member form — Provider', content: 'Use the form\'s own "Provider *" dropdown.' };
    const joined = withLesson(kb([rule('Practice member form Provider', 'crawl')]), lesson, 9)!;
    expect(joined.updated).toBe(true);
    expect(joined.entry.content).toBe('old line\nUse the form\'s own "Provider *" dropdown.');
    expect(withLesson(kb([rule('Practice member form Provider', 'hand')]), lesson)).toBeNull();
    const added = withLesson(kb([rule('Something else', 'crawl')]), lesson, 9)!;
    expect(added.updated).toBe(false);
    expect(added.entry.source).toBe('task');
    expect(added.kb.entries).toHaveLength(2);
    expect(withLesson(joined.kb, lesson)).toBeNull();
  });
});
