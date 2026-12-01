import type { CrawlerSettings } from '@/shared/types/config';
import type { ElementInfo } from '@/shared/types/page';
import { DEFAULT_ASK_WORDS, DEFAULT_SAME_SCREEN_WORDS } from '@/shared/constants/crawlerWords';

export { DEFAULT_ASK_WORDS, DEFAULT_SAME_SCREEN_WORDS };

/**
 * What the crawler never does on its own. It clicks everything else, but a control whose name has one of the
 * “ask before” words (Crawler settings — any language, any site), a form's submit button, or a sign-out link waits
 * for the user's OK. There is no switch to turn the asking off.
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A word list as one pattern: whole words, any case, any script (Unicode letters count as word characters). */
export function wordsPattern(words: string[], whole = false): RegExp | null {
  const list = words.map((w) => w.trim()).filter(Boolean).map((w) => escape(w).replace(/\s+/g, '\\s*-?\\s*'));
  if (!list.length) return null;
  const body = `(${list.join('|')})`;
  return whole ? new RegExp(`^${body}(?![\\p{L}\\p{N}])`, 'iu') : new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
}

/**
 * Controls that change a record's place or state without a word of the editable list — always asked about, whatever
 * the settings say (a list saved before these were added doesn't have them). “Move Tall Table 2 down” swapped two
 * stations' order on a real site while it was being learned.
 */
export const ALWAYS_ASK_WORDS = [
  'move', 'reorder', 're-order', 'sort order', 'move up', 'move down', 'drag', 'rank',
  'duplicate', 'clone', 'copy to', 'enable', 'activate', 'reactivate', 'assign', 'unassign', 'reassign',
  'pin', 'unpin', 'star', 'unstar', 'favourite', 'favorite', 'set as default', 'make default', 'set default', 'make primary', 'set primary',
  'check in', 'check out', 'start consult', 'end consult', 'arrive', 'mark',
];

/** A submit button that only searches or filters (looks, never saves). */
const LOOKS_ONLY = /^\s*(search|find|filter|apply( filters?)?|show results|look ?up)\s*$/i;

/** A table row's control that is only an arrow (↑ ↓ ▲ ▼): in a row it moves that record, it does not page the list. */
const ROW_ARROW = /^\s*[↑↓⇧⇩▲▼⬆⬇]+\s*$/;

/** Why clicking this needs the user's OK, or null when it is only looking around. */
export function dangerOf(el: Pick<ElementInfo, 'name' | 'role' | 'type' | 'href' | 'label' | 'context'>, askWords: string[] = DEFAULT_ASK_WORDS): string | null {
  const name = `${el.name ?? ''} ${el.label ?? ''}`.trim();
  // A reset button only empties the form in the browser; a search or filter form's submit only looks (OrangeHRM's
  // “Reset” and “Search” were left as “submits a form” — the list's filters never tried).
  if (el.type === 'reset' || /^\s*(reset|clear)( (filters?|search))?\s*$/i.test(name) && /\b(filter|search)/i.test(`${el.context ?? ''} ${el.label ?? ''}`)) return null;
  if (el.type === 'submit' && !LOOKS_ONLY.test(name)) return 'submits a form';
  if (el.href && /(log-?out|sign-?out|log-?off)/i.test(el.href)) return 'signs you out';
  if (ROW_ARROW.test(name) && /\brow \d+/i.test(el.context ?? '')) return 'moves this row (changes the order)';
  const hit = wordsPattern(askWords)?.exec(name) ?? wordsPattern(ALWAYS_ASK_WORDS)?.exec(name);
  return hit ? `may change data (“${hit[1]}”)` : null;
}

/** A page or pop-up about a person's account. */
const ACCOUNT = /\b(users?|staff|providers?|profile|account|employees?|practitioners?|team|login)\b/i;
const PRINTS = /^\s*print\b(?!\s*(settings|templates?|layout|options|history)\b)/i;
/** Ends the session: never clicked, on any site (the crawl would stop at the sign-in page). */
const SIGN_OUT = /\b(log\s*-?\s*out|sign\s*-?\s*out|log\s*-?\s*off|end session)\b/i;
/** Locks the user out of their own account: never clicked, on any site. */
const LOCKS_OUT = /\b(change|reset|update|set)\s+(your\s+)?password\b|\b(disable|remove|reset)\s+(mfa|2fa|two[- ]factor|authenticator)\b|\b(close|delete|deactivate)\s+(my\s+)?account\b/i;
/** Deletes, deactivates or takes away a record. */
export const DESTRUCTIVE = /\b(delete|remove|erase|destroy|trash|purge|wipe|deactivate|disable|archive|revoke|block|ban|suspend|terminate|void|merge|unassign)\b/i;
/** Sends something out of the site: an e-mail, an SMS, a message, an invitation, a reminder. */
export const SENDS = /\b(send|resend|invite|e-?mail|sms|text message|message|notify|remind|reminder|forward|reply|share)\b/i;

/** The text names one of the user's protected names (their own account). */
export const mentionsProtected = (text: string, names: string[] = []) => {
  const t = text.toLowerCase();
  return names.some((n) => n.trim().length > 1 && t.includes(n.trim().toLowerCase()));
};

/**
 * On a test site where it learns everything: the only controls it leaves alone, and why. A sign-out, a control that
 * could lock the user out, and anything that deletes or changes a record of the user's own account (by `where`: the
 * control's row, its pop-up, the page). Null: click it.
 */
export function fullAccessDanger(el: Pick<ElementInfo, 'name' | 'href' | 'label' | 'context'>, protectedNames: string[], where = '', title = where): string | null {
  const name = `${el.name ?? ''} ${el.label ?? ''}`.trim();
  if (SIGN_OUT.test(name) || (el.href && /(log-?out|sign-?out|log-?off)/i.test(el.href))) return 'signs you out (the crawl would stop)';
  if (LOCKS_OUT.test(name)) return 'could lock you out of your account';
  // The browser's own print window: the page waits on it until someone closes it — the crawl stood still 24 minutes.
  if (PRINTS.test(name)) return 'opens the browser’s print window (the crawl would wait on it)';
  // The user's own account: its row, or a pop-up or page about a user (“Edit provider”, “Staff · Alex Owner”) that
  // names them — not a record they only appear on (a report they wrote: “Approved Mr Alex Owner”).
  const theirs = mentionsProtected(el.context ?? '', protectedNames) || (mentionsProtected(where, protectedNames) && ACCOUNT.test(title));
  if (theirs && (DESTRUCTIVE.test(name) || /\b(edit|save|update|change)\b/i.test(name))) return 'your own user — never changed';
  return null;
}

/** A value the crawl typed itself (its test e-mail or phone, or one it made unique): safe to send to. */
export function isTestContact(value: string, s: Pick<CrawlerSettings, 'email' | 'phone'>): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return true;
  const digits = (x: string) => x.replace(/\D/g, '');
  return v === s.email.toLowerCase() || /^test\+[a-z0-9]+@test\.com$/.test(v) || /@(test|example)\.(com|org|net)$/.test(v) || (digits(v).length >= 6 && (digits(v) === digits(s.phone) || digits(v).endsWith(digits(s.phone).slice(-6))));
}

/** A control that only pages through the same list or calendar, or folds a panel. */
export function isSameScreen(label: string, words: string[] = DEFAULT_SAME_SCREEN_WORDS): boolean {
  const t = label.trim();
  if (/^[«»‹›<>←→↑↓]+$/.test(t) || /^\d+$/.test(t)) return true;
  return !!wordsPattern(words, true)?.test(t);
}

const TEXT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);

/** The dummy value for a field (forms are filled to see what they ask, never submitted), or null to leave it. */
export function dummyFor(el: ElementInfo, s: CrawlerSettings): string | null {
  if (!TEXT_ROLES.has(el.role) || el.disabled || el.readonly) return null;
  // A searchable select: typed text only filters its list (and is thrown away when nothing matches) — its options are read instead.
  if (el.picks) return null;
  if (el.value && el.value.trim()) return null;
  // The field shows an example of what it takes — in it (“e.g. ABC1235”) or in its help under it (“Use latitude,
  // longitude, e.g. -36.8485,174.7633”): that is the test value, not a word it would refuse.
  const example = exampleIn(el.placeholder ?? '') ?? exampleIn(el.hint ?? '') ?? sampleValue(el.placeholder ?? '');
  if (example && el.type !== 'password') return example;
  const words = `${el.name} ${el.label ?? ''} ${el.placeholder ?? ''}`.toLowerCase();
  // Coordinates asked for by name or help (“Location — latitude,longitude”): a real pair, never a word — OctansCare's
  // Location field refused “Test” on every crawl.
  if (/latitude|longitude|\blat\b[^a-z]{0,3}\b(long|lng|lon)\b|co-?ordinates|\bgps\b|geo ?location/.test(`${words} ${(el.hint ?? '').toLowerCase()}`)) return '-36.8485,174.7633';
  const type = (el.type ?? '').toLowerCase();
  // The field's type says it first (any language); then its words.
  if (type === 'email' || /e-?mail/.test(words)) return s.email;
  if (type === 'password' || /password|passcode|\bpin\b/.test(words)) return s.password;
  if (type === 'tel' || /phone|mobile|cell|contact no|\btel\b/.test(words)) return s.phone;
  // A colour: a colour code (a word like “Test” is refused).
  if (type === 'color' || /\bcolou?r\b|\bhex\b/.test(words) || /^#[0-9a-f]{3,8}$/i.test(el.placeholder ?? '')) return '#2563EB';
  if (type === 'number' || el.role === 'spinbutton') return s.number;
  if (['date', 'datetime-local', 'month', 'week', 'time'].includes(type) || /\bdate\b|dob|birth/.test(words)) return null; // date pickers: left alone
  if (el.role === 'combobox') return null; // dropdowns: their options are read, not chosen
  if (/\b(first|last|full|sur|user)?\s*name\b/.test(words)) return s.name;
  if (/\b(age|qty|quantity|amount|count|number)\b/.test(words)) return s.number;
  return s.text;
}

/**
 * What a field takes, as the field itself shows it: coordinates (“latitude,longitude, e.g. -36.861476,174.765594”),
 * a date pattern (“DD/MM/YYYY”), its example (“e.g. ABC1235”), or help that states a format. Null when it shows none.
 */
export function fieldFormat(el: Pick<ElementInfo, 'name' | 'label' | 'placeholder' | 'hint'>): string | null {
  const ph = (el.placeholder ?? '').trim();
  const hint = (el.hint ?? '').trim();
  const words = `${el.name ?? ''} ${el.label ?? ''} ${ph} ${hint}`.toLowerCase();
  const example = exampleIn(ph) ?? exampleIn(hint) ?? sampleValue(ph);
  const pair = /^-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+$/.test(example ?? '');
  if (pair || /latitude|longitude|co-?ordinates|\bgps\b|geo ?location/.test(words)) return `latitude,longitude${example ? `, e.g. ${example}` : ''}`;
  const date = `${ph} ${hint}`.match(/\b(?:dd|mm|yyyy|yy)(?:\s*[/.\-]\s*(?:dd|mm|yyyy|yy)){1,2}\b/i)?.[0];
  if (date) return date.toUpperCase().replace(/\s+/g, '');
  if (example) return `e.g. ${example}`;
  if (hint && hint.length <= 160 && /\b(format|digits?|characters?|letters?|must|only)\b/i.test(hint)) return hint;
  return null;
}

/** A pop-up's own name from its title (“Practice membersNew practice member” → “New practice member”), else the page's. */
export function formName(popupTitle: string, pageTitle: string): string {
  const parts = popupTitle.replace(/(\p{Ll})(\p{Lu})/gu, '$1 › $2').split(/\s*[›>]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length) return parts[parts.length - 1];
  return pageTitle.split(/\s+[·|–—-]\s+/)[0].trim() || 'Page';
}

/** Controls' names from the crawl's keys for them (“/patients|reset”, “*invite user”): each once, readable. */
export function controlNames(keys: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys) {
    const name = k.replace(/^\*/, '').replace(/^.*\|/, '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name.charAt(0).toUpperCase() + name.slice(1));
  }
  return out;
}

/**
 * The controls the saved rule already lists, then this crawl's new ones: a short crawl adds to the list and never
 * shortens it (a 1-page “Update it” would otherwise drop the other pages' Deactivate, Save and Sign out).
 * Null when the crawl found nothing new, so no “update” is proposed.
 */
export function mergedControls(oldContent: string | undefined, found: string[]): string[] | null {
  const before = oldContent ? controlNames([...oldContent.matchAll(/“([^”]+)”/g)].map((m) => m[1])) : [];
  const out = [...before];
  const seen = new Set(before.map((n) => n.toLowerCase()));
  for (const n of found) {
    if (seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return !out.length || (oldContent && out.length === before.length) ? null : out;
}

/**
 * A placeholder that is itself a sample value, with no “e.g.” before it: “-36.8485, 174.7633”, “021 555 0100”,
 * “ABC1235”. Digits and the marks values have, and no word of four letters or more — “Search 50 items” is not one.
 */
export function sampleValue(placeholder: string): string | null {
  const t = placeholder.trim();
  if (!t || t.length > 40 || !/\d/.test(t)) return null;
  if (!/^[\p{L}\d\s.,:;+\-–/()#@_]+$/u.test(t) || /\p{L}{4,}/u.test(t)) return null;
  return t;
}

/**
 * The example a field or a message gives of a valid value — “e.g. ABC1235”, “for example -36.8485,174.7633”,
 * “eg: 021 555 0100” — or null. A form's own example passes its check where a generic test value may not.
 */
export function exampleIn(text: string): string | null {
  const m = /\b(?:e\.\s?g\.?|eg|for example|example|such as|z\.\s?b\.?|p\.\s?ej\.?|ex\.?)(?![a-z])\s*[:,]?\s*([^\s][^;|]*?)\s*(?:[;|)]|\.\s|\.$|$)/i.exec(text);
  const v = m?.[1]?.replace(/^["“']|["”']$/g, '').trim();
  return v && v.length <= 60 ? v : null;
}
