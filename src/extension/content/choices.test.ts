import { describe, expect, it } from 'vitest';
import { choicesOf } from './choices';

describe('a dropdown’s choices', () => {
  it('says the list is the field’s own when the field names it (aria-controls)', async () => {
    // OctansCare's New tag: “Category” is a button that names its list; the page's “Filter by category” has the same choices.
    document.body.innerHTML = `
      <div role="listbox" id="filter-list"><div role="option">Red Flag</div><div role="option">Comms</div></div>
      <button id="categoryId" aria-haspopup="listbox" aria-controls="cat-list">Red Flag</button>
      <div role="listbox" id="cat-list"><div role="option">Red Flag</div><div role="option">Comms</div></div>`;
    const r = await choicesOf(document.getElementById('categoryId')!);
    expect(r).toEqual({ options: ['Red Flag', 'Comms'], own: true });
  });

  it('does not call a list showing on the page the field’s own', async () => {
    document.body.innerHTML = `
      <input id="f" aria-label="Category">
      <div role="listbox"><div role="option">Red Flag</div></div>`;
    for (const e of Array.from(document.querySelectorAll('*'))) {
      (e as HTMLElement).getBoundingClientRect = () => ({ width: 40, height: 20, top: 0, left: 0, right: 40, bottom: 20, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      (e as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => true;
    }
    const r = await choicesOf(document.getElementById('f')!);
    expect(r.own).toBe(false);
  });
});
