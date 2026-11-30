import { describe, expect, it } from 'vitest';
import { knowledgeSection } from './planner/siteKnowledge';
import { namesField } from './runtime/clickGuard';

const entry = (kind: string, title: string, content = 'x '.repeat(400)) => ({ id: title, kind, title, content, enabled: true, createdAt: 0, updatedAt: 0 });

describe('a learned site’s knowledge, many entries', () => {
  const knowledge = [
    entry('navigation', 'Site map and main menu', 'Menu: Dashboard (/), Public holidays (/roster/holidays)'),
    ...Array.from({ length: 60 }, (_, i) => entry('rule', `Form ${i} — what its buttons do`)),
    ...Array.from({ length: 20 }, (_, i) => entry('navigation', `How to reach page ${i}`)),
    ...Array.from({ length: 5 }, (_, i) => entry('workflow', `Do thing ${i}`)),
  ];
  const profile = { id: 's', name: 'site', hosts: ['site.test'], knowledge } as never;

  it('counts the forms’ own rules and the ways to pages, and names the workflows', () => {
    const { text } = knowledgeSection([profile], 'add a member', 2_000);
    expect(text).not.toContain('“Form 12 — what its buttons do”');
    expect(text).toMatch(/60 rules, one per form/);
    expect(text).not.toContain('“How to reach page 3”');
    expect(text).toContain('“Do thing 3”');
    expect(text.length).toBeLessThan(3_500);
  });

  it('keeps the site map, by its name when it doesn’t fit', () => {
    const { text } = knowledgeSection([profile], 'add a member', 600);
    expect(text).toMatch(/Site map and main menu/);
  });
});

describe('a filled field overwritten', () => {
  it('is the right one when the request names it', () => {
    expect(namesField('edit jane add location -33.0000,33.888', 'First Name *')).toBe(false);
    expect(namesField('edit jane add location -33.0000,33.888', 'Location')).toBe(true);
    expect(namesField('change his name to John', 'First Name *')).toBe(true);
    expect(namesField('update the phone to 021 555', 'Mobile number*')).toBe(true);
  });
});

describe('an answer that asks the user to pick', () => {
  it('counts the choices it lists', async () => {
    const { listedChoices, asksUser } = await import('./runtime/followUp');
    const answer = 'I found three rows named jane doe. Which one should I edit?\n\n1. **jane doe**, DOB 12/11/1990\n2. **jane doe**, DOB 11/11/2000\n3. **jane doe**, DOB 04/11/2026';
    expect(listedChoices(answer)).toBe(3);
    expect(asksUser(answer)).toBe(true);
    // The question first, a long list after it (the answer the user saw): still a pick.
    const long = `Which one should I edit to add the location?\n\n${Array.from({ length: 8 }, (_, i) => `${i + 1}. **jane doe**, DOB 12/11/1990, +64 3 0894 60061, someone${i}@example.org, no address`).join('\n')}\n\nRows 1 to 3 are the three records named jane doe. The list shows 70 members, and I have only read the first page.`;
    expect(long.includes('?') && listedChoices(long) >= 2).toBe(true);
    expect(listedChoices('The location is saved.')).toBe(0);
  });
});

describe('the pick dialog made from such an answer', () => {
  it('has the question and only the rows the request named', async () => {
    const { choicesIn } = await import('./runtime/followUp');
    const answer = [
      'I found eight "jane doe" or similarly named rows, so I haven\'t opened any record yet. Which one should I edit to add the location -23.000,45.9999?',
      '',
      '1. **jane doe**, DOB 12/11/1990, [a@b.org](mailto:a@b.org) (Test Test row, no NHI)',
      '2. **jane doe**, DOB 11/11/2000, c@d.org, no address',
      '3. **jane doe**, DOB 04/11/2026 (under 16), e@f.org, no address',
      '4. **Mary Major**, DOB 11/11/1981, g@h.org',
      '',
      'Rows 1 to 3 are the three records named jane doe.',
    ].join('\n');
    const pick = choicesIn(answer, 'edit jane doe practice member add location -23.000,45.9999');
    expect(pick?.question).toBe('Which one should I edit to add the location -23.000,45.9999?');
    expect(pick?.options).toEqual([
      'jane doe, DOB 12/11/1990, a@b.org (Test Test row, no NHI)',
      'jane doe, DOB 11/11/2000, c@d.org, no address',
      'jane doe, DOB 04/11/2026 (under 16), e@f.org, no address',
    ]);
    expect(choicesIn('Saved. Anything else?', 'x')).toBeNull();
  });
});

describe('the pick dialog’s question', () => {
  it('is the question only, not the rows its buttons already are', async () => {
    const { questionOnly } = await import('./runtime/askUser');
    const { choicesIn, listedChoices } = await import('./runtime/followUp');
    const q = 'Which practice member should I edit to add the location -23.000,45.9999? Several rows match: (1) jane doe, DOB 12/11/1990; (2) jane doe, DOB 11/11/2000; (3) jane doe, DOB 04/11/2026; (4) Mary Major, DOB 11/11/1981.';
    expect(questionOnly(q, ['a', 'b'])).toBe('Which practice member should I edit to add the location -23.000,45.9999?');
    expect(questionOnly('What is the phone number?', [])).toBe('What is the phone number?');
    expect(listedChoices(q)).toBe(4);
    expect(choicesIn(q, 'edit jane doe add location')?.options).toEqual(['jane doe, DOB 12/11/1990', 'jane doe, DOB 11/11/2000', 'jane doe, DOB 04/11/2026']);
  });
});

describe('choices named in the question', () => {
  it('make the pick dialog too (Ethnicity)', async () => {
    const { choicesIn, listedChoices } = await import('./runtime/followUp');
    const answer = "The location is entered, but the save was refused: the form still requires **Ethnicity**. I'm not going to pick an ethnicity on your behalf, so the form remains open and unsaved.\n\nWhich Ethnicity should I set for jane doe (options: New Zealand European, Māori, Samoan, Cook Islands Māori, Tongan, Niuean, Chinese, Indian, Other)? Once you tell me, I'll add it and save the location **-33.0000,33.888**.";
    expect(listedChoices(answer)).toBe(9);
    const pick = choicesIn(answer, 'edit jane doe practice member add location -33.0000,33.888');
    expect(pick?.question).toBe('Which Ethnicity should I set for jane doe?');
    expect(pick?.options).toEqual(['New Zealand European', 'Māori', 'Samoan', 'Cook Islands Māori', 'Tongan', 'Niuean', 'Chinese', 'Indian', 'Other']);
  });
});

describe('a pick among records of one name', () => {
  it('is known by what tells them apart', async () => {
    const { whatTellsApart } = await import('./runtime/clickGuard');
    const said = 'edit jane doe add location -33.0000,33.888\njane doe, DOB 11/11/2000 (jane.roe@gmail.com)';
    const marks = whatTellsApart(said);
    expect(marks).toContain('11/11/2000');
    expect(marks).toContain('jane.roe@gmail.com');
    const rows = ['jane doe F 36 External Add NHI 12/11/1990 · a@b.org', 'jane doe ? 26 Add NHI 11/11/2000 · 03 0894 60061 jane.roe@gmail.com', 'jane doe ? 0 Under 16 Add NHI 04/11/2026 · c@d.org'];
    expect(rows.filter((r) => marks.some((m) => r.includes(m)))).toHaveLength(1);
  });
});

describe('choices the answer names in its own words', () => {
  it('“Options on the form include … and Other.” make the dialog too', async () => {
    const { choicesIn } = await import('./runtime/followUp');
    const answer = 'The save was refused: the form still requires Ethnicity ("Ethnicity is required for health reporting"), so the Location change has not been saved yet. The form is still open.\n\nTo finish, I need an Ethnicity for this member. Which one should I use? Options on the form include New Zealand European, Māori, Samoan, Cook Islands Māori, Tongan, Niuean, Chinese, Indian, and Other.';
    const pick = choicesIn(answer, 'edit jane doe practice member add location -33.0000,33.888');
    expect(pick?.question).toBe('Which one should I use?');
    expect(pick?.options).toEqual(['New Zealand European', 'Māori', 'Samoan', 'Cook Islands Māori', 'Tongan', 'Niuean', 'Chinese', 'Indian', 'Other']);
  });
});

describe('the same way to a page, worded differently', () => {
  it('is one entry: the newest, or the user’s own', async () => {
    const { withoutDuplicates, entryKey } = await import('@/shared/utils/knowledgeKeys');
    expect(entryKey('navigation', 'How to reach the Diagnoses page')).toBe(entryKey('navigation', 'Reach Diagnoses'));
    expect(entryKey('navigation', 'How to reach the Critique page')).not.toBe(entryKey('navigation', 'How to reach the Critique tab'));
    expect(entryKey('rule', 'Add holiday requirements')).not.toBe(entryKey('rule', 'Add holiday — field formats'));
    const e = (title: string, updatedAt: number, source?: 'md') => ({ kind: 'navigation' as const, title, updatedAt, source });
    const kept = withoutDuplicates([e('How to reach Diagnoses', 1), e('How to reach the Diagnoses page', 5), e('Reach Roster define', 9, 'md'), e('How to reach Roster define', 10)]);
    expect(kept.map((x) => x.title)).toEqual(['How to reach the Diagnoses page', 'Reach Roster define']);
  });
});

describe('a request only about the page on screen', () => {
  it('gets this page’s entry only', async () => {
    const { ABOUT_THIS_PAGE, knowledgeSection } = await import('./planner/siteKnowledge');
    for (const r of ['Summarize this page.', 'summarize this page', 'Explain this screen', 'What is on this page?', 'Can you describe the current page']) expect(ABOUT_THIS_PAGE.test(r)).toBe(true);
    for (const r of ['Summarize this page and add a tag', 'summarize all the activities', 'open the tags page', 'edit jane doe']) expect(ABOUT_THIS_PAGE.test(r)).toBe(false);
    const knowledge = [
      { id: 'p1', kind: 'page', title: 'Tags page', content: 'Address: /tags. Lists the tags.', enabled: true, createdAt: 0, updatedAt: 0 },
      { id: 'r1', kind: 'rule', title: 'Tags are deactivated', content: 'x '.repeat(500), enabled: true, createdAt: 0, updatedAt: 0 },
      { id: 'w1', kind: 'workflow', title: 'Add a tag', content: 'y '.repeat(500), enabled: true, createdAt: 0, updatedAt: 0 },
    ];
    const profile = { id: 's', name: 'site', hosts: ['site.test'], knowledge } as never;
    const { text } = knowledgeSection([profile], 'Summarize this page.', 16_000, false, 'https://site.test/tags');
    expect(text).toContain('Lists the tags');
    expect(text).not.toContain('x x x');
    expect(text.length).toBeLessThan(500);
  });
});
