import { describe, expect, it } from 'vitest';
import type { ElementInfo } from '../types/page';
import { findTarget, recipeKey, targetOf, templateOf, valuesFor, withValues, type Recipe, type RecipeStep } from './recipes';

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

describe('the same request with other values', () => {
  const steps: RecipeStep[] = [
    { tool: 'click', args: {}, target: { role: 'button', name: 'New practice member' }, label: 'Clicking “New practice member”' },
    { tool: 'type', args: { text: 'Jane' }, target: { role: 'textbox', name: 'First name' }, label: 'Typing “Jane”' },
    { tool: 'type', args: { text: 'Doe' }, target: { role: 'textbox', name: 'Last name' }, label: 'Typing “Doe”' },
    { tool: 'select_option', args: { option: 'Female' }, target: { role: 'combobox', name: 'Gender' }, label: 'Choosing “Female”' },
    { tool: 'click', args: {}, target: { role: 'link', name: 'Open Jane Doe’s profile' }, label: 'Clicking “Open Jane Doe’s profile”' },
    { tool: 'click', args: {}, target: { role: 'button', name: 'Save' }, label: 'Clicking “Save”' },
  ];
  const request = 'Add a new practice member Jane Doe, gender Female.';
  const recipe: Recipe = { key: 'k', site: 'a.com', startPath: '/', request, steps, at: 0, uses: 0, fails: 0 };

  it('the typed and chosen values are the slots; the rest must be said the same', () => {
    const t = templateOf(request, steps)!;
    expect(t.template).toEqual(['add', 'a', 'new', 'practice', 'member', '{1}', '{2}', 'gender', '{0}']);
    expect(t.slots).toEqual(['Female', 'Jane', 'Doe']);
    expect(valuesFor(t.template, 'add a new practice member John Roe, gender Male')).toEqual(['Male', 'John', 'Roe']);
    expect(valuesFor(t.template, 'delete practice member John Roe, gender Male')).toBeNull();
  });

  it('swaps the values into what is typed, chosen, and the controls named after them — keeping their case', () => {
    const t = templateOf(request, steps)!;
    const out = withValues(recipe, t.slots, valuesFor(t.template, 'Add a new practice member John Roe, gender Male')!);
    expect(out.steps.filter((s) => s.tool === 'type').map((s) => s.args.text)).toEqual(['John', 'Roe']);
    expect(out.steps.find((s) => s.tool === 'select_option')?.args.option).toBe('Male');
    expect(out.steps[4].target?.name).toBe('Open John Roe’s profile');
    expect(out.steps[5].target?.name).toBe('Save');
  });

  it('a button’s name is never a slot, and a request of mostly values is too general', () => {
    expect(templateOf('open wings and save', [{ tool: 'click', args: {}, target: { role: 'button', name: 'Save' }, label: 'Save' }])).toBeNull();
    expect(templateOf('Jane Doe', [{ tool: 'type', args: { text: 'Jane Doe' }, label: 't' }])).toBeNull();
  });
});
