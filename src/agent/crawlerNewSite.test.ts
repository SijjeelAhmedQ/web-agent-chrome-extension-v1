import { describe, expect, it } from 'vitest';
import { looksLikeSelect } from '@/extension/content/elements';
import { dangerOf } from './crawler/risk';
import type { ElementInfo } from '@/shared/types/page';

/** What a second site (OrangeHRM's demo) showed the crawler got wrong — fixed for every site, not for that one. */
const el = (over: Partial<ElementInfo>): ElementInfo => ({ id: 1, role: 'button', name: '', tag: 'button', inViewport: true, ...over });

describe('a list’s search and reset only look', () => {
  it('a reset button and a search form’s submit are clicked; a save is still asked about', () => {
    expect(dangerOf(el({ name: 'Reset', type: 'reset' }))).toBeNull();
    expect(dangerOf(el({ name: 'Reset', context: 'Employee Information filter' }))).toBeNull();
    expect(dangerOf(el({ name: 'Search', type: 'submit' }))).toBeNull();
    expect(dangerOf(el({ name: 'Save', type: 'submit' }))).not.toBeNull();
    expect(dangerOf(el({ name: 'Reset password' }))).not.toBeNull();
    expect(dangerOf(el({ name: 'Reset' }))).not.toBeNull();
  });
});

describe('a select drawn without ARIA', () => {
  it('“-- Select --” beside a caret is a dropdown; a heading that says “Select” is not', () => {
    document.body.innerHTML = `
      <div class="oxd-select-wrapper"><div class="oxd-select-text"><div id="sel" class="oxd-select-text-input" tabindex="0">-- Select --</div><div class="oxd-select-text--after"><i class="oxd-icon bi-caret-down-fill oxd-select-text--arrow"></i></div></div></div>
      <div><p id="p">Select a gadget from the list below to see its details and history.</p></div>
      <div><span id="plain">Select</span></div>`;
    expect(looksLikeSelect(document.getElementById('sel')!)).toBe(true);
    // Its wrapper (which holds the caret too) is the same select, not another.
    expect(looksLikeSelect(document.querySelector('.oxd-select-text')!)).toBe(false);
    expect(looksLikeSelect(document.getElementById('p')!)).toBe(false);
    expect(looksLikeSelect(document.getElementById('plain')!)).toBe(false);
  });
});
