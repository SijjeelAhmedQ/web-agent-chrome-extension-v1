import { describe, expect, it } from 'vitest';
import { checkRequest, isCheckRequest, joinChecks, knowledgeScore, parseVerdict, pickForCheck, tidyFixed } from './crawler/knowledgeCheck';
import { pagePrompt } from './crawler/prompts';
import type { KnowledgeEntry, KnowledgeKind } from '@/shared/types/config';

const e = (id: string, kind: KnowledgeKind, title: string, extra: Partial<KnowledgeEntry> = {}): KnowledgeEntry => ({ id, kind, title, content: 'x', enabled: true, createdAt: 1, updatedAt: 1, ...extra });

describe('knowledge check', () => {
  it('is asked for in plain words', () => {
    for (const t of ['check this site’s knowledge'.replace('’', "'"), 'check the knowledge', 'Test the knowledge of this site', 'verify knowledge']) expect(isCheckRequest(t)).toBe(true);
    expect(isCheckRequest('check the invoices')).toBe(false);
  });

  it('picks by kind, never a workflow that changes things, oldest checked first', () => {
    const entries = [
      ...[1, 2, 3, 4].map((n) => e(`n${n}`, 'navigation', `How to reach P${n}`)),
      ...[1, 2, 3, 4].map((n) => e(`p${n}`, 'page', `P${n} page`)),
      e('r1', 'rule', 'Switches save at once'),
      e('r2', 'rule', 'Controls that change data'),
      e('w1', 'workflow', 'Find a practice member', { trigger: 'find jane' }),
      e('w2', 'workflow', 'Add a holiday', { trigger: 'add a holiday' }),
      e('off', 'page', 'Off page', { enabled: false }),
    ];
    const picked = pickForCheck(entries, { at: 5, items: [{ entryId: 'n1', title: '', kind: 'navigation', verdict: 'correct', note: '', at: 5 }] });
    const ids = picked.map((x) => x.id);
    expect(ids).toHaveLength(10);
    expect(ids).not.toContain('w2');
    expect(ids).not.toContain('r2');
    expect(ids).not.toContain('off');
    expect(ids.slice(0, 3)).not.toContain('n1');
  });

  it('asks to look only and to end with a verdict', () => {
    const r = checkRequest(e('x', 'rule', 'New practice member — required fields'));
    expect(r).toMatch(/never save/);
    expect(r).toMatch(/VERDICT: CORRECT/);
  });

  it('reads the verdict', () => {
    expect(parseVerdict('All there.\nVERDICT: CORRECT')).toEqual({ verdict: 'correct', note: 'All there.' });
    expect(parseVerdict('VERDICT: PARTLY — the Export button is gone')).toEqual({ verdict: 'partly', note: 'the Export button is gone' });
    expect(parseVerdict('**VERDICT: WRONG** - no such menu').verdict).toBe('wrong');
    expect(parseVerdict('I could not tell').verdict).toBe('unclear');
    expect(parseVerdict('VERDICT: UNCHECKED — the page showed nothing')).toEqual({ verdict: 'unclear', note: 'the page showed nothing' });
  });

  it('counts a PARTLY that only names parts not looked at as correct — never one that names a difference', () => {
    // Said on octans 2026-12-10: nothing seen differed.
    for (const n of [
      "the Status dropdown's option list was not checked (it was not opened), so that detail is unverified; everything else matches the live page.",
      'The table, top controls and row actions match, but the New booking link and QR code pop-ups were not opened, so their fields and buttons are unverified.',
    ])
      expect(parseVerdict(`VERDICT: PARTLY — ${n}`).verdict).toBe('correct');
    // Something seen to differ stays PARTLY.
    for (const n of [
      'the side-menu path is not confirmed: the menu shows "Reports" and "Analytics" links, but no item named "#15 Visit Timings Report" appears in the text read.',
      'the page is reached from the side menu under "Care", not "Overview" as the entry says; the page itself and its header controls and row buttons are as described.',
      'the entry\'s "ACC list status" column is labelled "ACC list" on the live page, and I did not open the Add/Edit form to confirm the Default side dropdown',
      'the "Add listing" text box and button, which the entry describes in the X-ray Listings section, were not found on the page when I looked.',
      'Step 2 says to click the report name, but the name is not a control; the "Run report" link in its row is what opens the report page.',
      // Said on octans 2026-12-11 — both were turned into correct before.
      'The "Resource & diary" menu group step does not match the live menu; the /diary address and the Diary link are correct, but I could not confirm reading or opening appointments.',
      'the side menu group is "Insurance", not "Clinical"; the ACC45 claims link and its address exist as described, but I did not open a claim.',
      'The "Filter by status" control is not a separate dropdown labelled that way; the status filter is the "Any status" control, and the drawer\'s sections and buttons were not checked.',
      'the page, address and filters match, but the entry\'s "Analytics", "Reports" and icon buttons are not on the page; the drawer was not checked.',
    ])
      expect(parseVerdict(`VERDICT: PARTLY — ${n}`).verdict).toBe('partly');
  });

  it('takes the live data a fix brought in out of the corrected entry — never what the entry already had', () => {
    const page = (content: string) => ({ kind: 'page' as const, content });
    // Said by Fix all on octans 2026-12-11.
    const t = (text: string, old: string) => {
      const r = tidyFixed(text, page(old));
      return 'text' in r ? r.text : r.reject;
    };
    expect(t('- "Practitioner" * (required): a dropdown. options: Jesse Cleave, Kamal Merai, Testing Provider, Anna Smith', '- "Practitioner" (required)')).toBe(
      `- "Practitioner" * (required): a dropdown. options: the practice's people (names are live data, not listed).`,
    );
    expect(t('The list holds about 33 staff, for example Bessie Swinney · Intern, Brian Dooley · Director, Hannah Gaskin · Manager and Todd Keenan · Intern.', '')).toContain('names are live data');
    // The site's own choices in Title Case are not people.
    expect(t('- "Category filter" (dropdown) — options: Case Approval Room, Chiropractic Equipment, Rooms, Test User.', '')).toContain('Case Approval Room');
    expect(t('open the saved run (for example RPT-000554).', 'open the saved run (e.g. RPT-000432).')).toBe('open the saved run (for example RPT-…).');
    expect(t('Shows the item codes as a table (37 item codes, grouped by state)', 'Shows the item codes as a table (36 item codes, grouped by state)')).toBe('Shows the item codes as a table (item codes, grouped by state)');
    // What the entry already said, and UI labels, stay.
    expect(t('Status options: Awaiting report, Reported, Cancelled, All', '')).toBe('Status options: Awaiting report, Reported, Cancelled, All');
    expect(t('options: Jesse Cleave, Kamal Merai, Anna Smith', 'options: Jesse Cleave, Kamal Merai, Anna Smith')).toBe('options: Jesse Cleave, Kamal Merai, Anna Smith');
    expect(t('"Rows per page": 10 per page, 25 per page, 50 per page', '"Rows per page": 10 per page')).toBe('"Rows per page": 10 per page, 25 per page, 50 per page');
    // A menu group of the entry denied: refused (octans 2026-12-11 — Document outbox is under Insurance).
    expect(
      tidyFixed('1. Open the side menu and click "Document outbox" (address /acc/outbox). It sits in the menu with "ACC45 claims", not under an "Insurance" group.\n2. Select the tab.', {
        kind: 'workflow',
        content: '1. Open the side menu group "Insurance".\n2. Click "Document outbox" (address /acc/outbox).',
      }),
    ).toHaveProperty('reject');
    // A path moved to a group it was seen under: used.
    expect(tidyFixed('Side menu: "Care" › "Practice members". Address: /patients', { kind: 'navigation', content: 'Side menu: "Overview" › "Practice members". Address: /patients' })).toHaveProperty('text');
    // A workflow written as a description: refused.
    expect(tidyFixed('The Practice members link is in the Care group. It opens the list.', { kind: 'workflow', content: '1. Open Care.\n2. Click "Practice members".' })).toHaveProperty('reject');
    expect(tidyFixed('1. Open Care.\n2. Click "Practice members".\n3. Search.', { kind: 'workflow', content: '1. Open Care.\n2. Click it.' })).toHaveProperty('text');
  });

  it('scores over every entry checked, newest verdict each', () => {
    const before = { at: 1, items: [{ entryId: 'a', title: 'a', kind: 'page' as const, verdict: 'wrong' as const, note: '' }, { entryId: 'gone', title: 'g', kind: 'page' as const, verdict: 'correct' as const, note: '' }] };
    const joined = joinChecks(before, [{ entryId: 'a', title: 'a', kind: 'page', verdict: 'correct', note: '' }, { entryId: 'b', title: 'b', kind: 'page', verdict: 'partly', note: '' }, { entryId: 'c', title: 'c', kind: 'page', verdict: 'unclear', note: '' }], [{ id: 'a' }, { id: 'b' }, { id: 'c' }], 9);
    expect(joined.items.map((i) => i.entryId).sort()).toEqual(['a', 'b', 'c']);
    expect(knowledgeScore(joined)).toBe(75);
    expect(knowledgeScore(undefined)).toBeNull();
  });

  it('shows the model the titles it should write under again', () => {
    const p = pagePrompt({ url: 'https://x/', title: 'X', template: '/', headings: [], text: '', controls: [], fields: [], clicks: [], dialogs: [] }, 8000, ['Sidebar navigation']);
    expect(String(p[1].content)).toContain('- Sidebar navigation');
    expect(String(pagePrompt({ url: 'https://x/', title: 'X', template: '/', headings: [], text: '', controls: [], fields: [], clicks: [], dialogs: [] }, 8000)[1].content)).not.toContain('already');
  });
});

describe('fixing an entry', () => {
  it('asks for the whole entry between markers, and reads it back', async () => {
    const { fixRequest, parseFixed } = await import('./crawler/knowledgeCheck');
    const r = fixRequest(e('t', 'rule', 'New tag — what its buttons do'), 'the form also requires Category *');
    expect(r).toContain('requires Category *');
    expect(r).toContain('<<<ENTRY');
    expect(parseFixed('Looked.\n<<<ENTRY\n- "Name" (required)\n- "Category" (required)\nENTRY>>>\nDone.')).toBe('- "Name" (required)\n- "Category" (required)');
    expect(parseFixed('no markers here')).toBeNull();
  });
});
