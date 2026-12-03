import { describe, expect, it } from 'vitest';
import { fieldKind, formFor, formText, noteField, schemasOf, withForms } from './crawler/formMap';
import type { FormField, KnowledgeBase } from '@/shared/types/config';
import type { ElementInfo } from '@/shared/types/page';
const el = (x: object) => x as Pick<ElementInfo, 'role' | 'type' | 'tag' | 'options' | 'picks'>;

const kb = (forms?: KnowledgeBase['forms']): KnowledgeBase => ({ id: 'k', name: 'x', sites: ['x.com'], startUrl: '', enabled: true, entries: [], neverClick: [], pages: [], createdAt: 1, updatedAt: 1, ...(forms ? { forms } : {}) });

describe('form maps', () => {
  it('knows a field’s kind', () => {
    expect(fieldKind(el({ role: 'textbox', type: 'date' }))).toBe('date');
    expect(fieldKind(el({ role: 'combobox' }))).toBe('dropdown');
    expect(fieldKind(el({ role: 'button', picks: true }))).toBe('dropdown');
    expect(fieldKind(el({ role: 'textbox' }), true)).toBe('dropdown');
    expect(fieldKind(el({ role: 'checkbox' }))).toBe('checkbox');
    expect(fieldKind(el({ role: 'textbox', tag: 'textarea' }))).toBe('textarea');
  });

  it('builds a map from readings, a later one filling in the choices', () => {
    const forms = new Map<string, Map<string, FormField>>();
    noteField(forms, 'New practice member', { name: 'First Name *', kind: 'text', required: true, tab: 'Profile' });
    noteField(forms, 'New practice member', { name: 'Provider *', kind: 'other', required: true, tab: 'Profile' });
    noteField(forms, 'New practice member', { name: 'Provider *', kind: 'dropdown', options: ['Sam Provider', 'Richard Roe'] });
    noteField(forms, 'New practice member', { name: 'Date of Birth *', kind: 'date', required: true, format: 'DD/MM/YYYY', tab: 'Profile' });
    noteField(forms, 'New practice member', { name: 'Insurance Name *', kind: 'dropdown', required: true, options: ['Southern Cross'], tab: 'Insurance' });
    const [s] = schemasOf(forms, 5);
    expect(s.name).toBe('New practice member');
    expect(s.tabs).toEqual(['Profile', 'Insurance']);
    const provider = s.fields.find((f) => f.name === 'Provider')!;
    expect(provider).toEqual({ name: 'Provider', kind: 'dropdown', required: true, options: ['Sam Provider', 'Richard Roe'], tab: 'Profile' });
  });

  it('joins a crawl’s maps to the knowledge base’s, keeping fields not seen again', () => {
    const old = kb([{ name: 'New tag', fields: [{ name: 'Tag name', kind: 'text', required: true }, { name: 'Colour', kind: 'text', format: '#hex' }], at: 1 }]);
    const out = withForms(old, [{ name: 'New tag', fields: [{ name: 'Category', kind: 'dropdown', required: true, options: ['A', 'B'] }, { name: 'Tag name', kind: 'text', required: true }], at: 2 }]);
    expect(out.forms).toHaveLength(1);
    expect(out.forms![0].fields.map((f) => f.name).sort()).toEqual(['Category', 'Colour', 'Tag name']);
    expect(withForms(old, undefined)).toBe(old);
  });

  it('finds the map by the pop-up’s title, and writes it short for the agent', () => {
    const base = kb([{ name: 'New practice member', tabs: ['Profile', 'Insurance'], fields: [{ name: 'First Name', kind: 'text', required: true, tab: 'Profile' }, { name: 'Provider', kind: 'dropdown', required: true, options: ['Sam Provider', 'Richard Roe'], tab: 'Profile' }, { name: 'Insurance Name', kind: 'dropdown', required: true, options: ['Southern Cross'], tab: 'Insurance' }, { name: 'NHI Number', kind: 'text', format: 'e.g. ZZZ0016', tab: 'Profile' }, { name: 'Comments', kind: 'textarea' }], at: 1 }]);
    const f = formFor(base, 'Practice membersNew practice member')!;
    expect(f.name).toBe('New practice member');
    expect(formFor(base, 'Edit practice member')).toBeUndefined();
    const t = formText(f);
    expect(t).toContain('Tabs: Profile, Insurance');
    expect(t).toContain('Profile tab: First Name; Provider (dropdown, Sam Provider / Richard Roe)');
    expect(t).toContain('Insurance tab: Insurance Name (dropdown, Southern Cross)');
    expect(t).toContain('NHI Number (e.g. ZZZ0016)');
    expect(t).not.toContain('Comments');
  });
});

describe('edit pop-ups named after their record', () => {
  it('are named after their page', async () => {
    const { editFormName } = await import('./crawler/crawlRun');
    expect(editFormName('Edit — Red Flag (Person need assistance)', 'Tags')).toBe('Edit — Tags');
    expect(editFormName('Edit', 'Tags')).toBe('Edit — Tags');
    expect(editFormName('Edit practice member', 'Practice members')).toBe('Edit practice member');
    expect(editFormName('New tag', 'Tags')).toBe('New tag');
  });
});

describe('names out of the knowledge', () => {
  it('a record named before the screen, a doctor anywhere', async () => {
    const { genericTitle } = await import('./crawler/generic');
    expect(genericTitle('john roe — X-ray order')).toBe('X-ray order');
    expect(genericTitle('FSMITHApproved Dr Todd Keene')).not.toMatch(/Todd|Keene/);
    expect(genericTitle('QR code — Richard Roe')).toBe('QR code');
  });
  it('a dropdown of people keeps no choices', () => {
    const forms = new Map<string, Map<string, FormField>>();
    noteField(forms, 'New practice member', { name: 'Provider', kind: 'dropdown', options: ['Jesse Cleave', 'Sam Provider', 'Todd Keene', 'Testing Mentor'] });
    noteField(forms, 'New practice member', { name: 'Gender', kind: 'dropdown', options: ['Male', 'Female', 'Prefer not to say'] });
    const [s] = schemasOf(forms, 1);
    expect(s.fields.find((f) => f.name === 'Provider')!.options).toBeUndefined();
    expect(s.fields.find((f) => f.name === 'Provider')!.format).toMatch(/person or record/);
    expect(s.fields.find((f) => f.name === 'Gender')!.options).toEqual(['Male', 'Female', 'Prefer not to say']);
  });
});

describe('what is a list of people', () => {
  it('only a field about people, a title before names, or the list’s own records', async () => {
    const { namesList } = await import('./crawler/generic');
    expect(namesList(['Jesse Cleave', 'Sam Provider', 'Todd Keene'], undefined, 'Provider')).toBe(true);
    expect(namesList(['Red Flag', 'Yellow Flag', 'Comms', 'File'], undefined, 'Category')).toBe(false);
    expect(namesList(['Annual Leave', 'Sick Leave', 'Bereavement Leave'], undefined, 'Leave type')).toBe(false);
    expect(namesList(['Dr Ann Lee', 'Dr Bo Kim'], undefined, 'Assigned')).toBe(true);
    expect(namesList(['mary major', 'john roe'], new Set(['mary', 'major', 'john', 'roe']), 'Pick')).toBe(true);
    // A Category list whose choices are also words of the Tags list's rows: kinds, not people.
    const rows = new Set(['red', 'flag', 'comms', 'clinical', 'alert']);
    expect(namesList(['Red Flag', 'Comms', 'Clinical Alert'], rows, 'Category')).toBe(false);
    expect(namesList(['Red Flag', 'Comms', 'Clinical Alert'], rows, 'Filter by category')).toBe(false);
    expect(namesList(['Jesse Cleave', 'Todd Keene'], undefined, 'Provider type')).toBe(true);
  });
  it('a file is not a page', async () => {
    const { isFileUrl } = await import('./crawler/crawlRun');
    for (const u of ['blob:https://x.com/1a2b', 'https://x.com/reports/r1.pdf', 'https://x.com/export.csv?d=1', 'data:application/pdf;base64,AA', 'https://x.com/api/files/2ad-40/content', 'https://x.com/files/9/download?x=1']) expect(isFileUrl(u)).toBe(true);
    for (const u of ['https://x.com/patients', 'https://x.com/reports/1', 'https://x.com/content', 'https://x.com/document-builder/templates']) expect(isFileUrl(u)).toBe(false);
  });
});

describe('a server message keeps its words', () => {
  it('“on file” is not a name', async () => {
    const { withoutNames } = await import('./crawler/generic');
    const rows = new Set(['on', 'file', 'red', 'flag', 'mary', 'major']);
    expect(withoutNames('That NHI is already on file for Mary Major. Open that record instead.', rows)).toBe('That NHI is already on file for <name>. Open that record instead.');
  });
});
