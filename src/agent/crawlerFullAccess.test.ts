import { describe, expect, it } from 'vitest';
import { DEFAULT_CRAWLER } from '@/shared/constants/defaults';
import { fullAccessDanger, isTestContact, mentionsProtected } from './crawler/risk';

const btn = (name: string, context = '', href?: string) => ({ name, context, ...(href ? { href } : {}) });
const me = ['Alex Owner'];

describe('a test site where it learns everything', () => {
  it('clicks what the careful mode leaves: saves, deletes, sends, Save & Add More', () => {
    for (const name of ['Save', 'Save & Add More', 'Delete', 'Deactivate', 'Send', 'Book appointment', 'Search NHI', 'Upload photo']) {
      expect(fullAccessDanger(btn(name, 'row 1 “jane doe”'), me)).toBeNull();
    }
  });

  it('never signs out, nor what could lock the user out', () => {
    expect(fullAccessDanger(btn('Sign out'), me)).toMatch(/signs you out/);
    expect(fullAccessDanger(btn('Profile', '', 'https://x.test/logout'), me)).toMatch(/signs you out/);
    expect(fullAccessDanger(btn('Change password'), me)).toMatch(/lock you out/);
    expect(fullAccessDanger(btn('Disable MFA'), me)).toMatch(/lock you out/);
    expect(fullAccessDanger(btn('Print'), me)).toMatch(/print window/);
    expect(fullAccessDanger(btn('Print report'), me)).toMatch(/print window/);
    expect(fullAccessDanger(btn('Print settings'), me)).toBeNull();
  });

  it('never deletes or changes the user’s own account — by its row, or the pop-up it is in', () => {
    expect(fullAccessDanger(btn('Deactivate', 'row 3 “Alex Owner · Manager”'), me)).toMatch(/your own user/);
    expect(fullAccessDanger(btn('Save'), me, 'Edit user Alex Owner')).toMatch(/your own user/);
    expect(fullAccessDanger(btn('Open', 'row 3 “Alex Owner”'), me)).toBeNull();
    // A report they only wrote or approved is not their account.
    const report = 'ACC32 Treatment Extension Request Approved Mr Alex Owner – 28/11/26';
    expect(fullAccessDanger(btn('Save draft'), me, `${report} Reason for request`, report)).toBeNull();
    expect(fullAccessDanger(btn('Save'), me, 'Edit provider Alex Owner Manager', 'Edit provider')).toMatch(/your own user/);
    expect(mentionsProtected('alex owner', me)).toBe(true);
    expect(mentionsProtected('anything', [])).toBe(false);
  });

  it('sends only to the test e-mail and phone', () => {
    expect(isTestContact(DEFAULT_CRAWLER.email, DEFAULT_CRAWLER)).toBe(true);
    expect(isTestContact('test+abc12@test.com', DEFAULT_CRAWLER)).toBe(true);
    expect(isTestContact(DEFAULT_CRAWLER.phone, DEFAULT_CRAWLER)).toBe(true);
    expect(isTestContact('jane.roe@gmail.com', DEFAULT_CRAWLER)).toBe(false);
    expect(isTestContact('+64 21 555 0242', DEFAULT_CRAWLER)).toBe(false);
  });
});

describe('one row of each kind', () => {
  it('reads past the record in a row button’s name', async () => {
    const { rowKindOf } = await import('./crawler/crawlRun');
    const a = rowKindOf('Open jane doe’s profile', 'row 1 “jane doe 36 External”');
    const b = rowKindOf('Open Mary Major’s profile', 'row 4 “Mary Major M 45”');
    expect(a).toBe(b);
    expect(rowKindOf('Add NHI for jane doe', 'row 1 “jane doe”')).toBe(rowKindOf('Add NHI for john roe', 'row 5 “john roe”'));
    expect(rowKindOf('Activate', 'row 2 “Old tag”')).not.toBe(rowKindOf('Deactivate', 'row 1 “New tag”'));
  });
});

describe('a pop-up’s buttons for each item of a list in it', () => {
  it('are one kind each; buttons that only start alike are not', async () => {
    const { itemSeries } = await import('./crawler/crawlRun');
    const tags = ['PM Referral', 'QA1002A Spring', 'Walk in', 'Transfer'];
    const labels = [...tags.flatMap((t) => [`Remove ${t}`, `Pin ${t} after the name`]), 'Add note', 'Add file', 'Save', 'Save & Add More'];
    const s = itemSeries(labels);
    expect(s.get('Remove PM Referral')).toBe(s.get('Remove Walk in'));
    expect(s.get('Pin Transfer after the name')).toBe(s.get('Pin QA1002A Spring after the name'));
    expect(s.get('Remove PM Referral')).not.toBe(s.get('Pin PM Referral after the name'));
    expect(s.has('Add note')).toBe(false);
    expect(s.has('Save')).toBe(false);
    expect(s.has('Save & Add More')).toBe(false);
  });
});

describe('a search that found nothing with the test value', () => {
  it('is searched again with a value the site shows, shaped like the field’s example', async () => {
    const { valueLike } = await import('./crawler/crawlRun');
    const pages = ['jane doe · NHI ZZZ0016 · 36 External', 'Booked 12:00'];
    expect(valueLike('NHI number e.g. ABC1235', pages)).toBe('ZZZ0016');
    expect(valueLike('NHI number e.g. ABC1235', ['ABC1235 only the example'])).toBeNull();
    expect(valueLike('Search by name', pages)).toBeNull();
    // The site's own example before one the crawl typed and had refused.
    expect(valueLike('e.g. ABC1235', ['fixed “NHI Number” → CMJ0478', 'Not a valid NHI: 7 characters (e.g. ZZZ0016)'])).toBe('ZZZ0016');
  });
});

describe('a save refused for a field named by one common word', () => {
  it('“already exists on that date” names the “Date” field', async () => {
    const { mentions } = await import('./crawler/crawlRun');
    expect(mentions('A holiday already exists on that date for this location', 'Date *')).toBe(true);
    expect(mentions('A holiday already exists on that date for this location', 'Location')).toBe(true);
    expect(mentions('Holiday name is required', 'Date')).toBe(false);
  });
});

describe('each form’s own button rule', () => {
  it('stays its own, not joined into the page’s', async () => {
    const { addProposals } = await import('./crawler/merge');
    const rule = (title: string, content: string) => ({ kind: 'rule' as const, title, content, source: 'x' });
    const out = addProposals([], [rule('Practice members page — what its buttons do', '- “Reset”'), rule('Edit practice member — what its buttons do', '- “Search NHI”'), rule('New practice member — what its buttons do', '- “Save”')]);
    expect(out.map((p) => p.title)).toEqual(['Practice members page — what its buttons do', 'Edit practice member — what its buttons do', 'New practice member — what its buttons do']);
  });
});

describe('the same form, opened from another row', () => {
  it('is known by its fields, not a framework’s made-up ids', async () => {
    const { madeUpId } = await import('./crawler/crawlRun');
    expect(madeUpId('mantine-ul5hxrzr8')).toBe(true);
    expect(madeUpId('mantine-g9mkjfbot')).toBe(true);
    expect(madeUpId('radix-:r3:')).toBe(true);
    expect(madeUpId('First Name')).toBe(false);
    expect(madeUpId('Date of Birth')).toBe(false);
  });
});

describe('a button that sends at once', () => {
  it('is known by its name starting with the sending', async () => {
    const { SENDS_NOW } = await import('./crawler/crawlRun');
    for (const n of ['Email invoice', 'Email receipt', 'Send Message', 'Resend invite — email the login invitation again', 'Notify practice member', 'SMS reminder']) expect(SENDS_NOW.test(n)).toBe(true);
    for (const n of ['Staff messages', 'New message', 'Open Messages', 'Email settings', 'Save', 'Practice member reminder settings']) expect(SENDS_NOW.test(n)).toBe(false);
  });
});
