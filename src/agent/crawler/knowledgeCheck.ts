import type { KnowledgeCheck, KnowledgeCheckItem, KnowledgeEntry, KnowledgeKind } from '@/shared/types/config';

/**
 * Knowledge correct %: the site's agent takes a few entries of the knowledge base, one at a time, to the live site —
 * looking only — and says whether each is still right. Measured, not guessed; a wrong entry is shown to be turned off.
 */

/** Asking for it: “check the knowledge of this site”, “test this site's knowledge”, “verify the knowledge”. */
export const CHECK_REQUEST = /^(please\s+)?(check|test|verify|validate)\s+(the\s+|this\s+|my\s+)?(site'?s\s+|website'?s\s+)?knowledge(\s+(of|for|on)\s+(this|the)\s+(web\s?site|site|app))?[.!]?$/i;
export const isCheckRequest = (text: string) => CHECK_REQUEST.test(text.trim());

/** How many entries one check takes (each is one agent task — about a cent on a small model). */
export const CHECK_SIZE = 10;

/** Per kind, how many of the ten: the ways to pages and the pages first — what the agent leans on most. */
const SHARE: [KnowledgeKind, number][] = [
  ['navigation', 3],
  ['page', 3],
  ['rule', 2],
  ['workflow', 2],
];

/** A workflow that changes something can't be checked by looking: only those that open, find or show. */
const CHANGES = /\b(add|new|create|edit|update|change|delete|remove|save|book|send|pay|assign|cancel|deactivate|activate|approve|reject|submit|import|upload|reset|merge|print|email|sign|apply|mark|void|write off|lodge|issue|turn|toggle|switch|enable|disable)\b/i;
/** The crawl's own notes about the session or the agent's manners — nothing on a page to check them against. */
const NOT_ON_SITE = /^(controls that change data|session expires|site map and main menu)$/i;

/**
 * The entries to check this time: enabled ones, by kind (SHARE), those never checked or checked longest ago first, then
 * the newest. A kind with too few gives its places to the others.
 */
export function pickForCheck(entries: KnowledgeEntry[], last?: KnowledgeCheck, size = CHECK_SIZE, seed = Date.now()): KnowledgeEntry[] {
  const checkedAt = new Map((last?.items ?? []).map((i) => [i.entryId, i.at ?? last!.at]));
  const usable = entries.filter((e) => e.enabled && !NOT_ON_SITE.test(e.title.trim()) && (e.kind !== 'workflow' || !CHANGES.test(`${e.title} ${e.trigger ?? ''}`)));
  // Never checked first, then the longest ago; among equals a spread over the whole base (a hash with the seed) — the
  // newest alone are what the last crawl just wrote, and would read better than the knowledge is.
  const mix = (id: string) => {
    let h = seed % 2147483647;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 2147483647;
    return h;
  };
  const order = (a: KnowledgeEntry, b: KnowledgeEntry) => (checkedAt.get(a.id) ?? 0) - (checkedAt.get(b.id) ?? 0) || mix(a.id) - mix(b.id);
  const byKind = new Map<KnowledgeKind, KnowledgeEntry[]>(SHARE.map(([k]) => [k, usable.filter((e) => e.kind === k).sort(order)]));
  const out: KnowledgeEntry[] = [];
  for (const [k, n] of SHARE) out.push(...(byKind.get(k) ?? []).slice(0, Math.round((n * size) / CHECK_SIZE)));
  // Places a kind could not fill: the rest, in the same order.
  const rest = usable.filter((e) => !out.includes(e)).sort(order);
  return [...out, ...rest].slice(0, size);
}

/** The task the agent gets for one entry: look only, check it, end with a verdict line. */
export function checkRequest(e: KnowledgeEntry): string {
  const what =
    e.kind === 'navigation'
      ? 'Follow this way to the page and see whether it gets there.'
      : e.kind === 'workflow'
        ? 'Do these steps — they only open, find or show things — and see whether they work as written.'
        : e.kind === 'page'
          ? 'Open this page and compare it with what is written: its sections, columns, filters, buttons and pop-ups.'
          : 'Go where this applies and see whether the site behaves as written. Open a form to read it if needed, but close it with Cancel or × — never save.';
  return [
    `Check one entry of this site's knowledge against the live site. Only look: never save, send, delete or change anything; decline anything that asks to.`,
    what,
    `--- Knowledge (${e.kind}): ${e.title}${e.trigger ? `\nExample request: ${e.trigger}` : ''}\n${e.content.slice(0, 3500)}\n---`,
    `How to judge: what matters is whether an agent following it would get the task right — the way there, the names of menus, buttons, tabs, fields and columns, required fields, formats, what a button does. Live data is not knowledge: counts ("Practice members (77)"), dates, records and names in lists change every day — ignore them. Something the entry leaves out, or that you did not get to check, is not wrong.`,
    `NOT reasons for PARTLY or WRONG: a number or count that differs, a switch or tick box that is on instead of off (or the reverse), a date, a record in a list, a status — all of these are the site's data, which changes. Also not: a part you could not open or see.`,
    `PARTLY and WRONG need something you SAW on the live site that differs from the entry — name it (“the menu group is Care, not Overview”, “the button is Run report”). A part you did not open, read or get to is never PARTLY: when everything you did see matches, the verdict is CORRECT — say in the sentences what you did not open.`,
    // octans 2026-12-11: “the sidebar has no Analytics group” — it was there, folded, far below the screen.
    `The side menu is long: a page read shows only part of it, and its groups can be folded. A menu group or link you did not see is not missing — follow the path with open_menu (e.g. ["Analytics", "Reports"]) or look for it with find_element before you call it wrong. A page that shows few or no controls may still be loading: read it again once before giving up on it.`,
    `Answer in two or three sentences, then end with exactly one line: "VERDICT: CORRECT", "VERDICT: PARTLY — <what is wrong>", "VERDICT: WRONG — <what is wrong>" or "VERDICT: UNCHECKED — <why>". CORRECT: what it says holds. PARTLY: it holds, but a control, field, tab, step or path it names is wrong or gone. WRONG: following it fails or misleads (the way there doesn't exist, the main control isn't there). UNCHECKED: you could not get to what it describes.`,
  ].join('\n');
}

/**
 * The task that corrects an entry a check found wrong: look at the live site again (only look), then write the whole
 * entry anew between markers — what was right kept, the wrong part fixed.
 */
export function fixRequest(e: KnowledgeEntry, found: string): string {
  return [
    `An entry of this site's knowledge was checked on the live site and found not right: ${found || 'something in it does not match the site'}.`,
    `Look at the live site where it applies and correct it. Only look: never save, send, delete or change anything; if you open a form, close it with Cancel or ×.`,
    `The side menu is long and its groups can be folded: a group or link the page read does not show may still be there — try the entry's path with open_menu or find_element before you change it.`,
    // octans 2026-12-11: “Document outbox … not under an Insurance group” — it is under Insurance.
    `Change a menu group or path only when you saw the item under another group yourself (the group's label above it). If you could not see which group it is in, keep the entry's group as it is.`,
    `--- Knowledge (${e.kind}): ${e.title}${e.trigger ? `\nExample request: ${e.trigger}` : ''}\n${e.content.slice(0, 3500)}\n---`,
    `Then write the corrected entry in full, in the same style: keep everything that is right, fix or remove what is wrong, add what is missing (a required field, a control). If the check was mistaken and the entry is right, write it unchanged.`,
    e.kind === 'workflow'
      ? `It is a workflow: keep it as numbered steps (1. 2. 3. …), one action each — not a description of the page.`
      : e.kind === 'navigation'
        ? `It is a way to a page: keep it short — the menu path, the address, and how to get there; not a description of the whole page.`
        : '',
    `Never write the site's live data — it changes and misleads: no people's names (a dropdown of practitioners or a list of recipients is "a list of the practice's practitioners", not their names; a member's tags are not the page's), no records or their numbers (RPT-000554, INV-…), no counts ("37 item codes", "about 33 staff", "lists 15 reports"), no dates.`,
    `Your final answer must hold it, between a line "<<<ENTRY" and a line "ENTRY>>>", with nothing else between them — not "see above". Leave out the title line: only the entry's text.`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The corrected entry from the agent's answer; null when it gave none (or one too short to be the entry). */
export function parseFixed(answer: string | undefined): string | null {
  const m = (answer ?? '').match(/<<<ENTRY\s*\n([\s\S]*?)\n\s*ENTRY>>>/);
  const text = m?.[1]?.trim();
  return text && text.length >= 20 ? text.slice(0, 4000) : null;
}

/**
 * A corrected entry, before it replaces the old one: the live data the fix brought in taken out — only what the old
 * entry did not already say. Fix all on octans (2026-12-11, 22 entries) wrote practitioners' and staff names
 * (“options: Jesse Cleave, Kamal Merai, …”, “Bessie Swinney · Intern”), RPT-000554, “37 item codes” where the old
 * said 36, and turned a workflow's steps into a page description. `reject` when the fix should not be used.
 */
export function tidyFixed(text: string, old: Pick<KnowledgeEntry, 'kind' | 'content'>): { text: string } | { reject: string } {
  const had = old.content;
  // A workflow is its steps: written as a description, it no longer says what to do.
  const steps = (s: string) => (s.match(/^\s*\d+[.)]\s/gm) ?? []).length;
  if (old.kind === 'workflow' && steps(had) >= 2 && steps(text) < 2) return { reject: 'the fix wrote the workflow without its numbered steps' };
  // A menu group of the old entry denied (“not under an "Insurance" group”): the fixer did not see the folded group —
  // the side menu has it (octans 2026-12-11, Document outbox). Kept as it was.
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const groups = [...had.matchAll(/["“]([^"”\n]{2,40})["”]\s*(?:›|>|→)|\bgroup ["“]([^"”\n]{2,40})["”]/g)].map((m) => m[1] ?? m[2]);
  const denied = groups.find((g) => new RegExp(`\\bnot (?:under|in) (?:an? |the )?(?:side[- ]menu )?(?:group )?["“]?${esc(g)}\\b`, 'i').test(text));
  if (denied) return { reject: `the fix says the page is not under “${denied}” — a folded menu group it could not see; the entry's path is kept` };
  let out = text;
  // Record numbers: “RPT-000554”, “INV-000041”, “CRIT-12”.
  out = out.replace(/\b([A-Z]{2,5})-\d{2,}\b/g, (m, p: string) => (had.includes(m) ? m : `${p}-…`));
  // A count the old entry gave as another number: “37 item codes” where it said “36 item codes” — the site's data.
  out = out.replace(/\b(\d+)(\s+)([a-z][a-z]+(?:\s[a-z]+)?)\b/g, (m, n: string, _sp: string, words: string) => {
    if (had.includes(m)) return m;
    const before = had.match(new RegExp(`\\b(\\d+)\\s+${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
    // Not a list of values (“10 per page, 25 per page”): the old number is still in the new text.
    return before && before[1] !== n && !text.includes(before[0]) ? `${words}` : m;
  });
  // People in a list: “Name Surname” or “Name Surname · Role”, unquoted, three or more, new in this fix.
  const PERSON = /^(?:[A-Z][a-z'’-]+)(?:\s[A-Z][a-z'’-]+){1,2}(?:\s·\s[A-Z][\w ]{1,20})?\.{0,3}…?$/;
  out = out
    .split('\n')
    .map((line) => {
      // After the last “options:”, “for example” … of the line.
      const m = line.match(/^(.*\b(?:options|for example|e\.g\.|such as|includes?|recipients?)\b:?\s*)(.+)$/i);
      if (!m) return line;
      const items = m[2].split(/,\s*|\s+and\s+/).map((s) => s.replace(/[.;]\s*$/, '').trim());
      const people = items.filter((s) => PERSON.test(s) && !had.includes(s.split(' · ')[0]));
      // Title-case choices are often the site's own (“Case Approval Room”, “Report of Findings”): names only in a list
      // about people, or written “Name · Role”.
      const aboutPeople = /\b(practitioners?|providers?|recipients?|staff|interns?|mentors?|clinicians?|doctors?|people|persons?|assignees?|owners?|members?)\b/i.test(m[1]);
      const withRole = people.filter((s) => s.includes(' · ')).length >= 3;
      if (!(aboutPeople || withRole) || people.length < 3 || people.length < items.length / 2) return line;
      return `${m[1].replace(/\s*$/, '')} the practice's people (names are live data, not listed).`;
    })
    .join('\n');
  return { text: out };
}

/** The verdict in the agent's answer; 'unclear' when it gave none (or the task failed). */
export function parseVerdict(answer: string | undefined): Pick<KnowledgeCheckItem, 'verdict' | 'note'> {
  const m = (answer ?? '').match(/VERDICT:\s*\**\s*(CORRECT|PARTLY|PARTIAL(?:LY)?|WRONG|INCORRECT|UNCHECKED|NOT CHECKED)\b\**\s*(?:[—–:-]+\s*)?(.*)$/im);
  if (!m) return { verdict: 'unclear', note: (answer ?? '').replace(/\s+/g, ' ').trim().slice(0, 240) };
  const word = m[1].toUpperCase();
  // Could not get there: no verdict on the knowledge — left out of the %.
  if (word === 'UNCHECKED' || word === 'NOT CHECKED') return { verdict: 'unclear', note: (m[2] || 'Could not get to it.').replace(/\s+/g, ' ').trim().slice(0, 240) };
  const verdict = word === 'CORRECT' ? 'correct' : word.startsWith('PARTI') || word === 'PARTLY' ? 'partly' : 'wrong';
  const note = (m[2] || (answer ?? '').slice(0, m.index).trim()).replace(/\s+/g, ' ').trim().slice(0, 240);
  // “PARTLY — the Status dropdown was not opened, so that detail is unverified; everything else matches”: nothing seen
  // differs — only a part not looked at, which the check's own rule says is not wrong (6 of 16 PARTLY on octans).
  if (verdict === 'partly' && onlyUnchecked(note)) return { verdict: 'correct', note: `Matches; not checked: ${note}`.slice(0, 240) };
  return { verdict, note };
}

/** Saying only that something was not opened or verified — no control, path or label seen to differ. */
const UNCHECKED_WORDS = /\b(not (been )?(opened|checked|verified|confirmed|read|tested|clicked|reached)|unverified|unconfirmed|could not (be )?(verif|confirm|check|open|see)|did not (open|check|verify|confirm|click|read))/i;
// “The "Resource & diary" menu group step does not match the live menu”, “the side menu group is "Insurance", not
// "Clinical"”: a difference seen — PARTLY stays (both were turned into correct on octans, 2026-12-11).
const DIFFERS_WORDS = /\b(differ|instead|rather than|(does not|doesn'?t|do not|don'?t|not) match|mismatch|not ["“]|is ["“]|(is|are) not on the (page|site|form|live)|not a separate|labell?ed that way|out of date|does not exist|doesn'?t exist|not exist|no (item|button|link|tab|field|column|menu|control|form|section|page)|not found|not there|missing|gone|wrong|is labell?ed|is called|is named|shows? “|shows? "|live (page|form|site) (has|shows)|not under|under “|under ")/i;
export const onlyUnchecked = (note: string) => UNCHECKED_WORDS.test(note) && !DIFFERS_WORDS.test(note);

/**
 * A new check joined to the ones before: each entry's newest verdict, only entries the knowledge base still has — so
 * the % grows over all that was ever checked, not only the last ten. At most 300.
 */
export function joinChecks(before: KnowledgeCheck | undefined, items: KnowledgeCheckItem[], entries: Pick<KnowledgeEntry, 'id'>[], now = Date.now()): KnowledgeCheck {
  const have = new Set(entries.map((e) => e.id));
  const all = new Map<string, KnowledgeCheckItem>();
  for (const i of before?.items ?? []) if (have.has(i.entryId)) all.set(i.entryId, { ...i, at: i.at ?? before!.at });
  for (const i of items) all.set(i.entryId, { ...i, at: i.at ?? now });
  return { at: now, items: [...all.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 300) };
}

/** Knowledge correct %: correct entries count whole, partly right half; unclear ones (no verdict) are left out. */
export function knowledgeScore(check: Pick<KnowledgeCheck, 'items'> | undefined): number | null {
  const judged = (check?.items ?? []).filter((i) => i.verdict !== 'unclear');
  if (!judged.length) return null;
  const points = judged.reduce((n, i) => n + (i.verdict === 'correct' ? 1 : i.verdict === 'partly' ? 0.5 : 0), 0);
  return Math.round((points / judged.length) * 100);
}
