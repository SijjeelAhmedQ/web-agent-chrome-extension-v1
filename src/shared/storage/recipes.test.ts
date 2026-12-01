import { describe, expect, it } from 'vitest';
import type { ElementInfo } from '../types/page';
import { findTarget, recipeKey, targetOf } from './recipes';

const el = (id: number, role: string, name: string, context?: string): ElementInfo => ({ id, role, name, tag: 'button', inViewport: true, ...(context ? { context } : {}) });

describe('replay of a request done before', () => {
  it('the same request, whatever its case, spacing and end punctuation — on the same site only', () => {
    expect(recipeKey('A.com', 'Open  the Stations page.')).toBe(recipeKey('a.com', 'open the stations page'));
    expect(recipeKey('a.com', 'open stations')).not.toBe(recipeKey('b.com', 'open stations'));
    expect(recipeKey('a.com', 'open stations')).not.toBe(recipeKey('a.com', 'open wings'));
  });

  it('finds the control again by role and name — by place when several share them; never guesses', () => {
    const page = [el(1, 'link', 'Stations', 'sidebar'), el(2, 'button', 'Edit', 'row 1 “Tall table”'), el(3, 'button', 'Edit', 'row 2 “Short table”'), el(4, 'button', 'Save')];
    expect(findTarget({ role: 'link', name: 'stations' }, page)?.id).toBe(1);
    expect(findTarget(targetOf(page[2])!, page)?.id).toBe(3);
    expect(findTarget({ role: 'button', name: 'Edit' }, page)).toBeNull();
    expect(findTarget({ role: 'button', name: 'Delete' }, page)).toBeNull();
    expect(findTarget({ role: 'link', name: 'Save' }, page)).toBeNull();
  });
});
