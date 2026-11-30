import type { StepRecord, TaskRecord } from '@/shared/types/history';

/**
 * A task as it goes to the cloud: what was asked, done and answered, without who it was about. Out: an e-mail, a phone
 * number, a date (of birth), an NHI, a record's id in an address, and the names the task shows as people — a name with a
 * date of birth beside it, a name whose profile was opened, a name the user picked among several. Not at all: what the
 * agent read off the pages (a step's result and arguments) and the developer's error detail — patients' data, all of it.
 */

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?<![\w/.-])\+?\d[\d ()-]{6,}\d(?![\w/.])/g;
const DATE = /\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/g;
const NHI = /\b[A-Z]{3}\d{4}\b|\b[A-Z]{3}\d{2}[A-Z]{2}\b/g;
const RECORD_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ADDRESS_PART = /\b(House No\.?|House number|Street number|Postal Code|Post ?code|Zip(?: code)?|Floor \/ Building|Unit|Apartment|Suburb \/ Town|Street|Suburb|City|Town)\s*[:=]?\s*["“][^"”]{1,60}["”]/gi;
/** Coordinates the user gave (“-33.0000,33.888”): where someone lives. */
const COORDS = /-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+/g;

const WORD = "[\\p{L}][\\p{L}'’.-]*";
const NAME = `${WORD}(?:\\s+${WORD}){0,3}`;
/** Where a text shows a person: the words before a date of birth, a profile, an age. */
const PERSON = [
  new RegExp(`(${NAME})\\s*[,(—–-]?\\s*(?:DOB|D\\.O\\.B|date of birth|born)\\b`, 'giu'),
  new RegExp(`\\b(?:open|opened|opening)\\s+(${NAME})[’']s\\s+(?:profile|record|file)`, 'giu'),
  new RegExp(`\\b(?:named|called|for|of|on)\\s+(${NAME})\\s*\\((?:DOB|[^)]*@)`, 'giu'),
  new RegExp(`(${NAME})\\s*[,—–-]\\s*\\d{1,3}\\s*(?:y|yrs|years)?\\b\\s*[,·]`, 'giu'),
];
/** Words that are never a name on their own (they come before a DOB in “Edit practice member, DOB”). */
const NOT_NAMES = new Set(['the', 'a', 'an', 'row', 'record', 'member', 'practice', 'patient', 'with', 'and', 'or', 'edit', 'open', 'add', 'one', 'which', 'this', 'that', 'his', 'her', 'their', 'is', 'on', 'in', 'of', 'for', 'to', 'mr', 'mrs', 'ms', 'dr']);

/** A list of people: “rows named "jane doe"”, “such as jane doe, Mary Major and john roe”, “names are …”. */
const PEOPLE_LIST = /\b(?:names? (?:are|is|like)|such as|rows? named(?: like)?|named(?: like)?|starting with|called)\s+["“]?([^.;:\n?!]+)/giu;
/** Whose a record is, as a server says it: “on file for …”, “belongs to …”, “already registered to …”. */
const OWNER = /\b(?:on file for|belongs to|registered to|assigned to|record of)\s+([\p{L}][\p{L}\d'’.-]*(?:\s+[\p{L}][\p{L}\d'’.-]*){0,2})/giu;
/**
 * A value typed into, chosen in, or said for a field of a person or a place: “Typing “Omar Test” into “Full name””,
 * “Choosing “Sam Mentor” in “Provider””, “Full name **Omar Test**”, an address typed into “Street”.
 */
const PERSON_FIELD = "(?:full name|first name|last name|given name|surname|family name|preferred name|name|patient|member|client|provider|practitioner|mentor|intern|staff|doctor|address|street|suburb|city|town|road|care of)";
const INTO_FIELD = new RegExp(`(?:Typing|Choosing|Picking|Selecting)\\s+[“"]([^”"]{2,80})[”"]\\s+(?:into|in)\\s+[“"][^”"]*\\b${PERSON_FIELD}\\b[^”"]*[”"]`, 'giu');
const SAID_FOR_FIELD = new RegExp(`\\b(?:full name|first name|last name|surname|patient name|member name)\\s*[:=]?\\s*[*"“]{0,3}([\\p{L}][\\p{L}'’.-]*(?:\\s+[\\p{L}][\\p{L}'’.-]*){0,2})`, 'giu');
/** A name typed into a list's search (“Typing “jane doe” into “Search practice members””). */
const SEARCHED = /Typing\s+[“"]([^”"]{2,60})[”"]\s+into\s+[“"][^”"]*(?:search|find)[^”"]*[”"]/giu;

/** Words of the screens and of plain English: never part of a name in a list. */
const COMMON = new Set(
  (
    'already exists exist found form forms name names first last full other others required field fields still needs need close variant similar different ' +
    'not yet added new old page pages station stations list lists row rows record records member members patient patients practice email emails phone mobile ' +
    'number date dob address location saved save open edit delete search results result one two three few some many all any each every more less ' +
    'this that these those here there what which who whom whose your you they them their our we us his her its it is are was were be been being ' +
    'has have had do does did can could will would should may might must shall about after before over under above below between into onto from ' +
    'with without within and or but if then than so such as at by for in of on to up out off again first second third test tests testing token bench ' +
    'team teams provider providers user users staff manager director mentor intern clinic wing wings tag tags invoice invoices item items code codes ' +
    'report reports task tasks message messages note notes file files tab tabs button buttons link links menu dashboard settings setup home view ' +
    'active inactive pending approved draft sent failed done yes no ok none empty unknown similar variant ' +
    'ethnicity gender sex age title nhi occupation pronouns status type kind funding source referral consent insurance policy expiry country code postal region'
  ).split(/\s+/),
);

/** The people a set of texts shows (by the clues above) — each name, as written, longest first. */
export function namesIn(texts: string[]): string[] {
  const found = new Set<string>();
  // A name from a list: two or three words, none of them a common or screen word (“already exists”, “Last Name”).
  const add = (raw: string) => {
    const words = raw.replace(/["“”*…]/g, '').trim().split(/\s+/).filter(Boolean);
    if (words.length < 1 || words.length > 3 || words.some((w) => /\d|@|\[/.test(w))) return;
    if (words.some((w) => COMMON.has(w.toLowerCase()) || NOT_NAMES.has(w.toLowerCase()))) return;
    found.add(words.join(' '));
  };
  for (const text of texts) {
    // A server's word on a record (“That NHI is already on file for Ana QA1002A-Test”): the whole name, digits too.
    for (const m of text.matchAll(OWNER)) {
      const words = m[1].replace(/[.,;:!?"”]+$/, '').split(/\s+/);
      if (words.length && !words.some((w) => COMMON.has(w.toLowerCase()) || NOT_NAMES.has(w.toLowerCase()))) found.add(words.join(' '));
    }
    for (const m of text.matchAll(PEOPLE_LIST)) for (const item of m[1].split(/,\s*|\s+(?:and|or)\s+/)) add(item.replace(/\s+(?:or (?:a )?(?:close|similar) .*|and others?)$/i, ''));
    for (const m of text.matchAll(SEARCHED)) add(m[1]);
    // Typed into or chosen in a person's or a place's field: the whole value, whatever its words (an address too).
    for (const m of text.matchAll(INTO_FIELD)) {
      const v = m[1].trim();
      if (v.length >= 2 && !/^(test|none|n\/a|-)$/i.test(v) && !v.includes('[')) found.add(v);
    }
    for (const m of text.matchAll(SAID_FOR_FIELD)) add(m[1]);
  }
  for (const text of texts) {
    for (const re of PERSON) {
      for (const m of text.matchAll(re)) {
        const words = m[1].trim().split(/\s+/);
        // Only the words that read as a name: from the end back, until a word that isn't one.
        const name: string[] = [];
        for (let i = words.length - 1; i >= 0 && name.length < 3; i--) {
          const w = words[i].replace(/[’'].*$/, '');
          if (NOT_NAMES.has(w.toLowerCase()) || COMMON.has(w.toLowerCase()) || w.length < 2) break;
          name.unshift(w);
        }
        if (name.length) found.add(name.join(' '));
      }
    }
  }
  // Never a scrap (“d”, “Ar”) or a lone common word (“first”): taken out everywhere, it would break the text.
  const real = (n: string) => {
    const words = n.split(/\s+/);
    if (n.length < 3 || words.some((w) => w.replace(/[^\p{L}\d]/gu, '').length < 2)) return false;
    return !(words.length === 1 && (COMMON.has(n.toLowerCase()) || NOT_NAMES.has(n.toLowerCase())));
  };
  return [...found].filter(real).sort((a, b) => b.length - a.length);
}

/** A text with the people and their details taken out. */
export function redact(text: string | undefined, names: string[]): string {
  if (!text) return text ?? '';
  let s = text
    // The rest of an address given for its fields (House No. "12", Postal Code "1011", Floor / Building "Unit 3").
    .replace(ADDRESS_PART, (_m, field: string) => `${field} "[address]"`)
    .replace(EMAIL, '[email]').replace(RECORD_ID, '[id]').replace(NHI, '[NHI]').replace(COORDS, '[location]').replace(DATE, '[date]').replace(PHONE, '[phone]');
  for (const n of names) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Not inside a mark already made (“[name]”, “[email]”).
    s = s.replace(new RegExp(`(?<![\\p{L}\\[])${esc}(?![\\p{L}\\]])`, 'giu'), '[name]');
    // Each word of a two-word name alone too (“jane” after “jane doe”).
    for (const part of n.split(/\s+/).filter((p) => p.length >= 3 && !NOT_NAMES.has(p.toLowerCase()))) {
      const e = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`(?<![\\p{L}\\[])${e}(?![\\p{L}\\]])`, 'giu'), '[name]');
    }
  }
  return s.replace(/\[name\](\s+\[name\])+/g, '[name]');
}

/** The cloud's copy of a task: nothing read off a page, no one named. */
/** Everything a task says in words — where its people are looked for. */
export const taskTexts = (task: TaskRecord): string[] => [
  task.request,
  task.result ?? '',
  task.title,
  ...task.steps.map((s) => `${s.label} ${s.note ?? ''}`),
  ...(task.checklist ?? []).map((c) => c.text),
  ...(task.calls ?? []).map((c) => c.did ?? ''),
];

/**
 * The cloud's copy of a task. `known`: people found in the other tasks too (a name shown with a date of birth in one
 * task is taken out of every one).
 */
export function redactTask(task: TaskRecord, known: string[] = []): TaskRecord {
  const names = [...new Set([...namesIn(taskTexts(task)), ...known])].sort((a, b) => b.length - a.length);
  const r = (t: string | undefined) => redact(t, names);
  const steps: StepRecord[] = task.steps.map((s) => ({ id: s.id, label: r(s.label), status: s.status, tool: s.tool, startedAt: s.startedAt, ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}), ...(s.note ? { note: r(s.note) } : {}), ...(s.error ? { error: r(s.error) } : {}) }));
  const { errorDetail: _detail, ...rest } = task;
  return {
    ...rest,
    request: r(task.request),
    title: r(task.title),
    url: task.url.replace(/[?#].*$/, '').replace(RECORD_ID, '[id]'),
    ...(task.result !== undefined ? { result: r(task.result) } : {}),
    ...(task.error !== undefined ? { error: r(task.error) } : {}),
    steps,
    ...(task.checklist ? { checklist: task.checklist.map((c) => ({ ...c, text: r(c.text), ...(c.note ? { note: r(c.note) } : {}) })) } : {}),
    ...(task.calls ? { calls: task.calls.map((c) => ({ ...c, ...(c.did ? { did: r(c.did) } : {}) })) } : {}),
  };
}
