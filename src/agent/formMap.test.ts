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
    noteField(forms, 'New practice member', { name: 'Provider *', kind: 'dropdown', options: ['Kamal Merai', 'Mercedes Allen'] });
    noteField(forms, 'New practice member', { name: 'Date of Birth *', kind: 'date', required: true, format: 'DD/MM/YYYY', tab: 'Profile' });
    noteField(forms, 'New practice member', { name: 'Insurance Name *', kind: 'dropdown', required: true, options: ['Southern Cross'], tab: 'Insurance' });
    const [s] = schemasOf(forms, 5);
    expect(s.name).toBe('New practice member');
    expect(s.tabs).toEqual(['Profile', 'Insurance']);
    const provider = s.fields.find((f) => f.name === 'Provider')!;
    expect(provider).toEqual({ name: 'Provider', kind: 'dropdown', required: true, options: ['Kamal Merai', 'Mercedes Allen'], tab: 'Profile' });
  });

  it('joins a crawl’s maps to the knowledge base’s, keeping fields not seen again', () => {
    const old = kb([{ name: 'New tag', fields: [{ name: 'Tag name', kind: 'text', required: true }, { name: 'Colour', kind: 'text', format: '#hex' }], at: 1 }]);
    const out = withForms(old, [{ name: 'New tag', fields: [{ name: 'Category', kind: 'dropdown', required: true, options: ['A', 'B'] }, { name: 'Tag name', kind: 'text', required: true }], at: 2 }]);
    expect(out.forms).toHaveLength(1);
    expect(out.forms![0].fields.map((f) => f.name).sort()).toEqual(['Category', 'Colour', 'Tag name']);
    expect(withForms(old, undefined)).toBe(old);
  });

  it('finds the map by the pop-up’s title, and writes it short for the agent', () => {
    const base = kb([{ name: 'New practice member', tabs: ['Profile', 'Insurance'], fields: [{ name: 'First Name', kind: 'text', required: true, tab: 'Profile' }, { name: 'Provider', kind: 'dropdown', required: true, options: ['Kamal Merai', 'Mercedes Allen'], tab: 'Profile' }, { name: 'Insurance Name', kind: 'dropdown', required: true, options: ['Southern Cross'], tab: 'Insurance' }, { name: 'NHI Number', kind: 'text', format: 'e.g. ZZZ0016', tab: 'Profile' }, { name: 'Comments', kind: 'textarea' }], at: 1 }]);
    const f = formFor(base, 'Practice membersNew practice member')!;
    expect(f.name).toBe('New practice member');
    expect(formFor(base, 'Edit practice member')).toBeUndefined();
    const t = formText(f);
    expect(t).toContain('Tabs: Profile, Insurance');
    expect(t).toContain('Profile tab: First Name; Provider (dropdown, Kamal Merai / Mercedes Allen)');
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
