import { describe, expect, it } from 'vitest';
import type { TaskRecord } from '@/shared/types/history';
import { namesIn, redactTask } from './redact';

const task = (over: Partial<TaskRecord>): TaskRecord =>
  ({ id: 't', request: '', agentId: 'a', agentName: 'A', url: 'https://site.test/patients/0ee0d44c-109e-49a2-afc7-bb49133edadc?tab=x', site: 'site.test', title: '', status: 'done', startedAt: 1, steps: [], ...over }) as TaskRecord;

describe('a task as it goes to the cloud', () => {
  it('takes out the people and their details, and keeps what was done', () => {
    const t = task({
      request: 'edit jane doe practice member add location -33.0000,33.888',
      result: 'The Location for jane doe (DOB 11/11/2000, jane.roe@gmail.com, 021 555 0242, NHI ZZZ0016) is saved.',
      steps: [
        { id: 's1', label: 'Asking you: Which one? [You said: jane doe, DOB 11/11/2000]', status: 'done', tool: 'ask_user', startedAt: 1, result: 'page text with jane doe and 50 other patients', args: { id: 3 } },
        { id: 's2', label: 'Typing “Omar Test” into “Full name”', status: 'done', tool: 'type', startedAt: 2 },
      ],
      errorDetail: 'stack with jane doe',
    });
    const r = redactTask(t);
    const all = JSON.stringify(r);
    for (const leak of ['jane', 'doe', 'Omar Test', '11/11/2000', 'jane.roe@gmail.com', '021 555 0242', 'ZZZ0016', '-33.0000', '0ee0d44c', 'page text', 'stack']) expect(all).not.toContain(leak);
    expect(r.request).toBe('edit [name] practice member add location [location]');
    expect(r.steps[0]).not.toHaveProperty('result');
    expect(r.steps[0]).not.toHaveProperty('args');
    expect(r.url).toBe('https://site.test/patients/[id]');
  });

  it('never takes a common word or a scrap for a name', () => {
    expect(namesIn(['The form still needs Ethnicity, DOB', 'Other similar names are Mary Major, already exists and rows'])).toEqual(['Mary Major']);
    expect(namesIn(['Typing “first” into “Full name”'])).toEqual([]);
    expect(namesIn(['Typing “d” into “Full name”'])).toEqual([]);
  });
});

describe('an address given field by field', () => {
  it('goes without its parts', async () => {
    const { redact } = await import('./redact');
    expect(redact('House No. "12", Floor / Building "Unit 3", Street "Example Road", Postal Code "1011", Country "New Zealand"', [])).toBe(
      'House No. "[address]", Floor / Building "[address]", Street "[address]", Postal Code "[address]", Country "New Zealand"',
    );
  });
});
