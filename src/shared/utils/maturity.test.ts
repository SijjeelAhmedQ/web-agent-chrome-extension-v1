import { describe, expect, it } from 'vitest';
import { coveragePercent, coverageSummary, taskSuccess } from './maturity';

describe('maturity', () => {
  it('coverage: clicked or known of what could be clicked, safety apart', () => {
    const s = coverageSummary(
      {
        seen: 120,
        clicked: 80,
        known: 10,
        left: [
          { why: 'deletes a record — needs your OK', names: ['Delete', 'Remove'] },
          { why: 'signs out', names: ['Sign out'] },
          { why: 'over the 40 clicks of one page (Crawler settings → Clicks per page)', names: ['a', 'b', 'c'] },
        ],
      },
      5,
    );
    expect(s).toEqual({ seen: 120, clicked: 80, known: 10, held: 3, missed: 3, at: 5 });
    expect(coveragePercent(s)).toBe(77); // 90 of 117
    expect(coveragePercent(undefined)).toBeNull();
    expect(coveragePercent({ ...s, seen: 0, held: 0 })).toBeNull();
  });

  it('task success: done of the ended tasks on the site', () => {
    const tasks = [
      { url: 'https://app.example.com/a', status: 'done' },
      { url: 'https://app.example.com/b', status: 'done' },
      { url: 'https://app.example.com/c', status: 'failed' },
      { url: 'https://app.example.com/d', status: 'cancelled' },
      { url: 'https://app.example.com/e', status: 'running' },
      { url: 'https://app.example.com/f', status: 'done', parentId: 'x' },
      { url: 'https://other.com/', status: 'done' },
    ];
    expect(taskSuccess(tasks, ['app.example.com'])).toEqual({ done: 2, failed: 1, stopped: 1, total: 4, percent: 50 });
    expect(taskSuccess(tasks, ['nothing.com']).percent).toBeNull();
  });
});
