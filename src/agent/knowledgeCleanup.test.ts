import { describe, expect, it } from 'vitest';
import { cleanByCode, cleanWithModel, requiredTitle, withoutGibberish } from './crawler/cleanup';
import { pageTitle, recordNameOf, requiredFieldsText, templateName } from './crawler/crawlRun';
import { crawlTitle, genericTitle, gibberish, rowButtonName, withoutIds, withoutValues } from './crawler/generic';
import { addProposals, joinContent, MAX_ENTRY } from './crawler/merge';
import type { KnowledgeEntry } from '@/shared/types/config';
import type { ChatRequest, LlmClient } from './llm/types';

const entry = (id: string, title: string, content: string, extra: Partial<KnowledgeEntry> = {}): KnowledgeEntry => ({ id, kind: 'rule', title, content, enabled: true, createdAt: 1, updatedAt: 1, source: 'crawl', ...extra });

describe('generic names', () => {
  it('takes the record out of a pop-up title', () => {
    expect(genericTitle('Invoice INV-000055')).toBe('Invoice');
    expect(genericTitle('QR code — Richard Roe')).toBe('QR code');
    expect(genericTitle('Journey — e459e660-4209-4de3-82b6-dd342f6f6fe1')).toBe('Journey');
    expect(genericTitle('#13 Student CP Activity Report')).toBe('Student CP Activity Report');
    expect(genericTitle('Delete Ctdrqtg Gujn?')).toBe('Delete — confirmation');
    expect(genericTitle('Deregister Dr jane doe?')).toBe('Deregister — confirmation');
    expect(genericTitle('Reverse RCPT-000045')).toBe('Reverse — confirmation');
    expect(genericTitle('Ana FLOW1016A-Smith', { page: 'Practice members' })).toBe("Practice members — a record's pop-up");
    // A grid cell's pop-up, named after its row × column.
    expect(genericTitle('Adjustment × Receptionist Test 2', { page: 'Service mapping' })).toBe("Service mapping — a record's pop-up");
    expect(genericTitle('New Patient Adult × CP2', { page: 'Service mapping' })).toBe("Service mapping — a record's pop-up");
  });

  it('leaves a form’s own name as it is', () => {
    for (const t of ['New practice member', 'Book Appointment', 'ACC18 Medical Certificate', 'Delete this category?', 'Delete wing?', 'Approval Required', 'Send Test Message', 'NHI Search', 'Edit practice member'])
      expect(genericTitle(t)).toBe(t);
  });

  it('knows a record by the words of the list’s rows', () => {
    expect(genericTitle('Antony Keene', { page: 'Practice members', recordWords: new Set(['antony', 'keene', 'active']) })).toBe("Practice members — a record's pop-up");
  });

  it('takes the crawl’s own typed values out', () => {
    expect(genericTitle('Edit Qzkp Wing', { testValues: ['Qzkp'] })).toBe('Edit Wing');
    expect(withoutValues('Delete Qzkp Mwx?', ['Qzkp Mwx'], 'a test value')).toBe('Delete a test value?');
  });

  it('tells made-up words from real ones', () => {
    expect(gibberish('Ctdrqtg')).toBe(true);
    expect(gibberish('Cehcywy')).toBe(true);
    for (const w of ['Lengths', 'Strengths', 'Rhythm', 'Ctrl', 'https', 'xlsx', 'Search', 'Practice', 'Christchurch']) expect(gibberish(w)).toBe(false);
    expect(withoutGibberish('Removes “Ctdrqtg Gujn” from the list')).toBe('Removes “a test value” from the list');
  });

  it('names a page by its address, not the record it shows', () => {
    expect(templateName('/practice-members/:id')).toBe('Practice members');
    expect(recordNameOf({ template: '/practice-members/:id', title: 'OctansCare', headings: ['jane doe'], url: '' })).toBe('jane doe');
    expect(recordNameOf({ template: '/practice-members/:id', title: 'OctansCare', headings: ['Practice member details'], url: '' })).toBe('');
    expect(recordNameOf({ template: '/practice-members', title: 'x', headings: ['jane doe'], url: '' })).toBe('');
  });
});

describe('a form’s required fields rule', () => {
  it('lists required fields first and keeps what earlier crawls found', () => {
    const before = ['intro', 'Fields:', '- "Provider" (required): saved empty, it said: “Choose the practice member\'s provider”', '- "NHI": "NHI already exists"', 'What it said when saved:', '- The server refused it: NHI already exists'].join('\n');
    const text = requiredFieldsText('New practice member', new Map([['first name', '- "First name" (required): marked required (*)'], ['nhi', '- "NHI": It said “Invalid NHI”']]), ['It said: “Please fix the errors”'], before);
    expect(text).toContain('“New practice member”');
    expect(text).toContain('- "Provider" (required)');
    expect(text).toContain('- "First name" (required)');
    expect(text).toContain('Invalid NHI');
    expect(text).not.toContain('"NHI already exists"\n');
    expect(text).toContain('- The server refused it: NHI already exists');
    expect(text.indexOf('"First name"')).toBeLessThan(text.indexOf('"NHI"'));
  });

  it('is empty when nothing is known', () => {
    expect(requiredFieldsText('X', new Map(), [])).toBe('');
  });
});

describe('a crawl updates, it does not add', () => {
  it('drops the model’s own requirements rules — the code writes them', () => {
    const out = addProposals([], [
      { kind: 'rule', title: 'New practice member requirements', content: 'NHI required', source: '/a' },
      { kind: 'rule', title: 'Required fields for practice members', content: 'Provider', source: '/a' },
      { kind: 'rule', title: 'New practice member — required fields', content: '- "NHI" (required)', source: '/a' },
    ]);
    expect(out.map((p) => p.title)).toEqual(['New practice member — required fields']);
  });

  it('writes into the entry the knowledge base has on the same topic, under its title', () => {
    const existing = [entry('kb_1', 'Practice members page', 'old', { kind: 'page' })];
    const out = addProposals([], [{ kind: 'page', title: 'Practice member page', content: 'new', source: '/a' }], existing);
    expect(out[0].title).toBe('Practice members page');
    expect(out[0].update).toBe(true);
  });

  it('stops joining at the longest an entry may be', () => {
    const long = 'x'.repeat(MAX_ENTRY - 10);
    expect(joinContent(long, 'a new line that does not fit').length).toBeLessThanOrEqual(MAX_ENTRY);
  });
});

describe('clean-up titles and groups', () => {
  it('names a form’s requirements the way the crawl does', () => {
    expect(requiredTitle('Void invoice requirements')).toBe('Void invoice — required fields');
    expect(requiredTitle('Void invoice — requirements')).toBe('Void invoice — required fields');
    expect(requiredTitle('Practice member form — required fields and rules')).toBe('Practice member form — required fields');
    expect(requiredTitle('Required fields for practice members')).toBe('Practice members — required fields');
    expect(requiredTitle('New practice member — required fields')).toBe('New practice member — required fields');
    expect(requiredTitle('Switches save at once')).toBe('Switches save at once');
  });

  it('never changes an entry from before entries had a source, and leaves out a group member about another form', async () => {
    const entries = [
      entry('a', 'New invoice requirements', 'Lines required'),
      entry('b', 'Invoice requirements', 'Payer required'),
      entry('c', 'Insurance policy requirements', 'Policy number required'),
      entry('old', 'Practice member form — Location, tabs and tags', 'the user’s', { source: undefined }),
    ];
    const seen: string[] = [];
    let mixed = false;
    const client: LlmClient = {
      listModels: async () => [],
      async chat(req: ChatRequest) {
        const user = String(req.messages[1].content);
        if (/grouping/.test(req.purpose ?? '')) {
          seen.push(user);
          return { content: JSON.stringify({ groups: [{ ids: ['a', 'b', 'c', 'old'], title: 'Invoice form — requirements' }], records: [], junk: [], names: [] }), toolCalls: [] } as never;
        }
        if (/Policy number/.test(user) && /Lines required/.test(user)) mixed = true;
        return { content: JSON.stringify({ content: 'What this form needs before it saves.' }), toolCalls: [] } as never;
      },
    };
    const r = await cleanWithModel(entries, { client, model: 'm' }, undefined, 9);
    expect(seen[0]).not.toContain('old |');
    expect(mixed).toBe(false);
    expect(r.entries.map((e) => e.title)).toEqual(['Invoice form — required fields', 'Insurance policy — required fields', 'Practice member form — Location, tabs and tags']);
    expect(r.entries[2]).toBe(entries[3]);
  });
});

describe('clean-up', () => {
  it('joins a pop-up’s rule kept once per record, and never touches the user’s entries', () => {
    const entries = [
      entry('a', 'Invoice INV-000055 — what its buttons do', 'What each button of “Invoice INV-000055” did when the crawl tried it:\n- “Print”: opens a print view\n- “Email”: asks first', { updatedAt: 1 }),
      entry('b', 'Invoice INV-000056 — what its buttons do', 'What each button of “Invoice INV-000056” did when the crawl tried it:\n- “Print”: opens a PDF\n- “Void”: asks first', { updatedAt: 2 }),
      entry('c', 'Delete Ctdrqtg Gujn? — what its buttons do', 'What each button of “Delete Ctdrqtg Gujn?” did:\n- “Delete”: deleted Ctdrqtg Gujn', { updatedAt: 3 }),
      entry('h', 'Invoice INV-000001 — what its buttons do', 'mine', { source: 'hand' }),
    ];
    const r = cleanByCode(entries, 99);
    expect(r.entries.map((e) => e.title)).toEqual(['Invoice — what its buttons do', 'Delete — confirmation — what its buttons do', 'Invoice INV-000001 — what its buttons do']);
    const inv = r.entries[0];
    expect(inv.content).toContain('“Invoice”');
    expect(inv.content).toContain('- “Print”: opens a PDF');
    expect(inv.content).toContain('- “Email”');
    expect(inv.content).toContain('- “Void”');
    expect(r.entries[1].content).not.toMatch(/Ctdrqtg/);
    expect(r.entries[2]).toBe(entries[3]);
    expect(r.changes.some((c) => c.what === 'merged' && c.title === 'Invoice — what its buttons do')).toBe(true);
  });

  it('merges the model’s groups, makes record entries general and takes names out', async () => {
    const entries = [
      entry('r1', 'Practice member requirements', 'NHI required', { updatedAt: 1 }),
      entry('r2', 'New practice member requirements', 'Provider required for jane doe', { updatedAt: 2 }),
      entry('p1', 'jane doe page', 'Shows jane doe details', { kind: 'page' }),
      entry('j1', 'Wing Cehcywy Upkd', 'test wing', {}),
      entry('m1', 'Practice member form requirements', 'the user’s', { source: 'md' }),
    ];
    const calls: string[] = [];
    const client: LlmClient = {
      listModels: async () => [],
      async chat(req: ChatRequest) {
        const user = String(req.messages[1].content);
        calls.push(req.purpose ?? '');
        if (/grouping rule/.test(req.purpose ?? ''))
          return { content: JSON.stringify({ groups: [{ ids: ['r1', 'r2', 'm1'], title: 'New practice member — required fields', user: 'Practice member form requirements' }], records: [], junk: [{ id: 'j1', why: 'test wing' }], names: ['jane doe'] }), toolCalls: [] } as never;
        if (/grouping page/.test(req.purpose ?? '')) return { content: JSON.stringify({ groups: [], records: [{ id: 'p1', title: 'Practice member record page' }], junk: [], names: [] }), toolCalls: [] } as never;
        if (/required fields/.test(user)) {
          expect(user).toContain("The user's own entry");
          return { content: JSON.stringify({ title: 'x', content: 'NHI and Provider are required; Provider for jane doe' }), toolCalls: [] } as never;
        }
        return { content: JSON.stringify({ title: 'x', content: 'Shows the practice member’s details and tabs' }), toolCalls: [] } as never;
      },
    };
    const r = await cleanWithModel(entries, { client, model: 'm' }, undefined, 50);
    const titles = r.entries.map((e) => e.title);
    expect(titles).toEqual(['New practice member — required fields', 'Practice member record page', 'Practice member form requirements']);
    expect(r.entries[0].id).toBe('r2');
    expect(r.entries[0].content).toBe('NHI and Provider are required; Provider for a person');
    expect(r.entries[2].content).toBe('the user’s');
    expect(r.changes.map((c) => c.what).sort()).toEqual(['merged', 'names', 'removed', 'renamed']);
    expect(calls.filter((c) => /grouping/.test(c))).toHaveLength(2);
  });
});

describe('a question about what a form needs', () => {
  it('is told from a task', async () => {
    const { asksFormNeeds } = await import('./runtime/agentRun');
    for (const q of ['What is required for adding a new practice member?', 'Which fields are mandatory on the New invoice form?', 'what do I need to fill to create a booking?', 'List the required fields of the Add holiday form'])
      expect(asksFormNeeds(q)).toBe(true);
    for (const q of ['Add a new practice member named Jane Doe', 'Open the practice members page', 'Is NHI required?x', 'Search for required documents']) expect(asksFormNeeds(q)).toBe(false);
  });
});

describe('names in what a form said', () => {
  it('takes people’s names out, keeps the message', async () => {
    const { withoutNames } = await import('./crawler/generic');
    expect(withoutNames('That NHI is already on file for Mary Major. Open that record instead.')).toBe('That NHI is already on file for <name>. Open that record instead.');
    expect(withoutNames('That NHI is already on file for Ana QA1002A-Smith.')).toBe('That NHI is already on file for <name>.');
    expect(withoutNames('Ethnicity is required for health reporting.')).toBe('Ethnicity is required for health reporting.');
    expect(withoutNames('Choose the insurer')).toBe('Choose the insurer');
    expect(withoutNames('Booked with mary major today', new Set(['mary', 'major']))).toBe('Booked with <name> today');
  });

  it('knows a lower-case name after a dash', () => {
    expect(genericTitle('Audit — john roe')).toBe('Audit');
    expect(genericTitle('Edit — unsaved changes')).toBe('Edit — unsaved changes');
  });
});

describe('crawl titles: the kind of screen, never one record (octans 2026-12-11, 25 deleted by hand)', () => {
  it('gives every file one viewer rule', () => {
    for (const f of ['FSMITH v1.pdf', 'Statement ( December ).pdf', 'Informed Consent (IC-ROF) v1.pdf', 'Chiropractic Narrative Report v3.pdf'])
      expect(crawlTitle('rule', `${f} — what its buttons do`)).toBe("A document's viewer — what its buttons do");
  });
  it('takes a count or a status glued to the name out', () => {
    expect(crawlTitle('rule', 'Appointments Calendar7 total — what its buttons do')).toBe('Appointments Calendar — what its buttons do');
    expect(crawlTitle('rule', 'Initial ROF #1Approved — what its buttons do')).toBe('Initial ROF — what its buttons do');
  });
  it('names a record’s page by its kind', () => {
    expect(crawlTitle('page', 'RPT-000432 · Pre-Shift Appointment Report page')).toBe("Pre-Shift Appointment Report — a record's page");
    expect(crawlTitle('page', 'sajeel ahmad page')).toBe('A record page');
    expect(crawlTitle('navigation', 'Reach sajeel ahmad record page')).toBe('Reach a record page');
  });
  it('makes the testers’ records and cut titles a record’s pop-up', () => {
    for (const f of ['Test', 'Demo Online Member', 'Tablet — the practice member', 'SAM clean-up)']) expect(crawlTitle('rule', `${f} — field formats`)).toBe("A record's pop-up — field formats");
  });
  it('leaves the site’s own names as they are', () => {
    for (const [kind, t] of [
      ['page', 'Attendance People page'],
      ['navigation', 'Reach Attendance Terminals page'],
      ['page', '#12 Care Plan Utilisation Report page'],
      ['page', 'ACC45 claims page'],
      ['rule', 'Edit practice member — what its buttons do'],
      ['rule', 'New invoice — required fields'],
      ['rule', 'Report of Findings (ROF) form — field formats'],
      ['workflow', 'Run a report'],
      ['navigation', 'How to reach the Practice members page'],
    ])
      expect(crawlTitle(kind, t)).toBe(t);
  });
  it('joins the files into one entry as the crawl proposes them, the file’s name out of the text', () => {
    const p = addProposals([], [
      { kind: 'rule', title: 'FSMITH v1.pdf — what its buttons do', content: 'What each button of “FSMITH v1.pdf” did:\n- “Print”: opens print', source: 'x' },
      { kind: 'rule', title: 'Statement ( December ).pdf — what its buttons do', content: 'What each button of “Statement ( December ).pdf” did:\n- “Download”: no change', source: 'x' },
    ]);
    expect(p.map((e) => e.title)).toEqual(["A document's viewer — what its buttons do"]);
    expect(p[0].content).not.toMatch(/FSMITH|Statement/);
  });
});

describe('a record page whose title is only the app’s name (octans: 37 of 162 pages were “OctansCare Chiro”)', () => {
  const u = 'https://x.example.com/patients/5ca03fe1-44d8-4c07-ac03-2d5ae7c9fd55';
  it('is named by its address and tab', () => {
    expect(pageTitle('OctansCare Chiro', u)).toBe('Patients — a record');
    expect(pageTitle('OctansCare Chiro', `${u}?tab=xrayRequests`)).toBe('Patients — a record, X-ray requests tab');
    expect(pageTitle('OctansCare Chiro', `${u}?tab=caseNarrative&appointmentId=8acc`)).toBe('Patients — a record, Case narrative tab');
    expect(pageTitle('OctansCare Chiro › Add tags', u)).toBe('Patients — a record › Add tags');
  });
  it('keeps a title that names the page, and a page without an id', () => {
    expect(pageTitle('Approvals · Octans', 'https://x.example.com/approvals/5ca03fe1-44d8-4c07-ac03-2d5ae7c9fd55')).toBe('Approvals · Octans');
    expect(pageTitle('OctansCare Chiro', 'https://x.example.com/')).toBe('OctansCare Chiro');
    expect(pageTitle('Practice members · Octans', 'https://x.example.com/patients')).toBe('Practice members · Octans');
  });
});

describe('what a button did: never one record’s ids or a person’s name (octans 2026-12-11, about 35 rules)', () => {
  it('a member’s, a run’s and a journey’s ids become <id>', () => {
    expect(withoutIds('opens the page /patients/5ca03fe1-44d8-4c07-ac03-2d5ae7c9fd55?tab=imaging&formId=f3ace7ba-fc3f-4410-85c5-a167e401641c&open=mxhjqsq0 (“OctansCare Chiro”)')).toBe(
      'opens the page /patients/<id>?tab=imaging&formId=<id> (“OctansCare Chiro”)',
    );
    expect(withoutIds('opens the page /reports/runs/72dbcb0e-2ae0-49e9-b6ec-4609fc9d94ba (“Report run · Octans”)')).toBe('opens the page /reports/runs/<id> (“Report run · Octans”)');
    expect(withoutIds('opens the pop-up “Audit logJourney — 4d92db52-f3db-474b-b30e-bfebff93d327”')).toBe('opens the pop-up “Audit logJourney — <id>”');
  });
  it('a record’s number keeps its kind only', () => {
    expect(withoutIds('shows “CritiqueSpinal Exam · CRIT-2026-CP1-000001Approval Required”')).toBe('shows “CritiqueSpinal Exam · CRIT-…Approval Required”');
    expect(withoutIds('RPT-000550 · 11/12/2026')).toBe('RPT-… · 11/12/2026');
  });
  it('a page’s own words and short codes stay', () => {
    for (const s of ['opens the page /reports/care_plan_utilisation', 'ACC45 claims', 'opens the page /roster?tab=leave', 'PS+1 / PS+2 look-ahead', 'GST-registered']) expect(withoutIds(s)).toBe(s);
  });
  it('a row’s button named after its person is one line for every row', () => {
    expect(rowButtonName('Open talha asghar’s profile')).toBe('Open <name>’s profile');
    expect(rowButtonName("Open Chandler Bing's profile")).toBe('Open <name>’s profile');
    expect(rowButtonName('Open <name>’s profile')).toBe('Open <name>’s profile');
    expect(rowButtonName('Add NHI for yohan blake')).toBe('Add NHI for <name>');
    expect(rowButtonName('Add NHI for <name>')).toBe('Add NHI for <name>');
    expect(rowButtonName('Copy NHI RRY4703')).toBe('Copy NHI <value>');
    expect(rowButtonName('Add NHI for Chandler Bing')).toBe('Add NHI for <name>');
    expect(rowButtonName('Edit mapping — Report of Finding × INTCP')).toBe('Edit mapping — Report of Finding × INTCP');
    expect(rowButtonName('New Patient Visit stage for PROMIS-29+2 Profile v2.1')).toBe('New Patient Visit stage for PROMIS-29+2 Profile v2.1');
    expect(rowButtonName('Report of Findings (ROF)')).toBe('Report of Findings (ROF)');
    expect(rowButtonName('Open notes')).toBe('Open notes');
    expect(rowButtonName('Edit practice member')).toBe('Edit practice member');
    expect(rowButtonName('Copy the link')).toBe('Copy the link');
    expect(rowButtonName('View journey')).toBe('View journey');
  });
});
