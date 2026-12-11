import { BrowserController, PageError } from '@/extension/browser/controller';
import { describeCall } from '@/extension/browser/netWatch';
import { crawlerSettings } from '@/shared/constants/defaults';
import { recordCall } from '@/shared/storage/costLedger';
import type { AgentConfig, AppConfig, CrawledPage, CrawlerSettings, CrawlHint, FormField, FormSchema, KnowledgeBase, KnowledgeEntry, ProviderConfig } from '@/shared/types/config';
import type { ClickResult } from '@/extension/messaging/protocol';
import type { DialogInfo, ElementInfo, PageSnapshot } from '@/shared/types/page';
import { sleep, uid } from '@/shared/utils';
import { createClient } from '../llm';
import type { LlmClient } from '../llm/types';
import { contextWindowOf, resolveProvider } from '../runtime/agentRun';
import { meteredClient } from '../runtime/costLog';
import { saveCrawl, type SavedCrawl } from './savedCrawl';
import { modelHelp, viewLine, type HelpPage, type HelpStep } from './modelHelp';
import { addProposals, entryKey, hostOf, OWN_RULE, type ProposedEntry } from './merge';
import { fieldKind, fieldName, noteField, schemasOf } from './formMap';
import { genericTitle, gibberish, hasScreenWord, rowButtonName, rowWords, withoutIds, withoutNames, withoutValues } from './generic';
import { budgetFor, pagePrompt, parseWritten, sitePrompt, type PageCapture } from './prompts';
import { controlNames, dangerOf, fullAccessDanger, isTestContact, mentionsProtected, mergedControls, dummyFor, exampleIn, fieldFormat, formName, isSameScreen, sampleValue, SENDS } from './risk';
import { isLoginUrl, isLogoutUrl, normalizeUrl, pageOfScreen, pageTitle, sameSite, templateName, templateOf } from './urls';
export { pageTitle, templateName };

/**
 * The Knowledge Gather Agent: explores one website in the user's own tab — in front of them — and writes its
 * knowledge base. Code decides where to go (every link and every control of every kind of page, breadth first);
 * the model only writes what each page is, page by page while exploring goes on, then the site's navigation and
 * workflows at the end. Nothing is saved: the user reviews the entries and saves them.
 *
 * - Clicks everything, but a control that deletes, sends, saves, pays, submits or signs out waits for the user's OK.
 * - Fills forms with dummy values (the e-mail from the settings) and never submits them.
 * - Stays on the site's host; a tab another site opens is offered for a crawl of its own.
 * - A page limit (50), then asks: 25 more each time.
 * - Session gone (the login page shows): stops, asks the user to sign in, and carries on from there.
 */

/** explored: the whole site was read and is shown to the user; the model writes when they say so. */
export type CrawlPhase = 'exploring' | 'paused' | 'explored' | 'writing' | 'review' | 'cancelled' | 'failed';

export type CrawlPrompt =
  | { id: string; kind: 'approval'; name: string; why: string; page: string }
  | { id: string; kind: 'limit'; count: number; more: number }
  | { id: string; kind: 'session'; url: string; first: boolean }
  | { id: string; kind: 'model'; error: string }
  | { id: string; kind: 'budget'; spent: number; limit: number };

type NewPrompt = CrawlPrompt extends infer P ? (P extends CrawlPrompt ? Omit<P, 'id'> : never) : never;

export type CrawlAnswer = 'allow' | 'skip' | 'skip-all' | 'more' | 'finish' | 'resume' | 'retry';

export interface OtherSite {
  host: string;
  url: string;
  tabId: number | null;
}

export interface CrawlState {
  id: string;
  phase: CrawlPhase;
  host: string;
  siteName: string;
  startUrl: string;
  model: string;
  pagesDone: number;
  limit: number;
  queued: number;
  doing: string;
  current: { url: string; title: string } | null;
  log: { at: number; text: string; tone?: 'warn' | 'ok' }[];
  proposals: ProposedEntry[];
  neverClick: string[];
  pages: CrawledPage[];
  prompts: CrawlPrompt[];
  writing: { done: number; total: number };
  /** Dollars the model has cost writing so far (as the server reports them). */
  spent: number;
  /** What was read on each page and screen (headings, controls, fields, clicks, pop-ups, text). */
  captures: PageCapture[];
  otherSites: OtherSite[];
  error?: string;
  startedAt: number;
  /** Minutes spent exploring (time it waited for the user not counted), and the limit (0: none). */
  minutes: number;
  timeLimit: number;
  /** Entries from earlier crawls this one could not find (a page gone, controls not there any more): in the review. */
  stale?: StaleEntry[];
  /** What the model worked out where the code got stuck (kept with the knowledge base for the next crawl). */
  hints?: CrawlHint[];
  /** Each pop-up form's map, written by code (kept with the knowledge base). */
  forms?: FormSchema[];
  /** What was seen and clicked, and what was left and why — so nothing is left without saying (at the end). */
  coverage?: CrawlCoverage;
}

/** An entry of the knowledge base this crawl could not find again — shown in the review; `remove`: the user's tick. */
export interface StaleEntry {
  entryId: string;
  title: string;
  kind: KnowledgeEntry['kind'];
  why: string;
  remove: boolean;
}

export interface CrawlCoverage {
  /** Controls seen on pages and in pop-ups. */
  seen: number;
  clicked: number;
  /** Not clicked because the same control was clicked already (another page, another tab, one of a series). */
  known?: number;
  /** What was not clicked, by why. */
  left: { why: string; names: string[] }[];
}

export interface CrawlOptions {
  config: AppConfig;
  agent: AgentConfig;
  windowId: number;
  tabId: number | null;
  /** Where to start; empty → the page the tab is on. */
  startUrl: string;
  /** The gathered knowledge base of this site so far (entries there are marked as updates). */
  existing?: KnowledgeBase;
  /** Overrides of the crawler settings for this crawl (page limit, model). */
  overrides?: Partial<CrawlerSettings>;
  /** The knowledge base what is learned is saved into as it goes (kept with the crawl, for opening it again). */
  base?: KnowledgeBase | null;
  mode?: 'update' | 'replace';
  onState: (state: CrawlState) => void;
}

export interface Target {
  url: string;
  from?: { url: string; title: string; via: string };
  /** A page the knowledge base has from an earlier crawl: opened again to see it is still there. */
  known?: boolean;
}

/** Where exploring was — enough to carry on after the panel closed or the extension reloaded. */
export interface ExploreState {
  queue: Target[];
  /** The page being read when it was kept (read again on carrying on). */
  visiting: Target | null;
  seenUrls: string[];
  templates: string[];
  clickedNames: [string, string][];
  skipAll: string[];
  screens: string[];
  labelPages: [string, number][];
  pagesWithControls: number;
  anyOutcome: [string, string][];
  siblingClicks: [string, { template: string; outcome: string }][];
  clickedKinds: [string, string][];
  filledPopups: string[];
  savedForms: string[];
  partOfPage: string[];
  loginPage: string;
  limit: number;
  /** Exploring time used so far. */
  usedMs: number;
  /** What each form's and page's buttons did, the fields' formats, what changes data, what was typed, and the count —
   *  kept too, or a crawl carried on writes its rules from the pages after the pause only. */
  buttonLines?: [string, [string, string][]][];
  formats?: [string, [string, string][]][];
  changesData?: string[];
  typed?: string[];
  popupTried?: [string, string[]][];
  coverage?: { seen: number; clicked: number; known: number; left: [string, string[]][] };
}

const MAX_LOG = 80;
const MAX_CONTROLS = 260;
/** Fields filled on one page or pop-up — all of a usual form. */
const MAX_FIELDS = 80;
/** A pop-up with no title being filled: a pop-up over it can't be told from it, so none is closed. */
const UNTITLED = '(an untitled pop-up)';
const CLICKABLE = new Set(['button', 'tab', 'menuitem', 'clickable', 'link', 'treeitem', 'switch']);
/** Phases whose crawl is kept in storage (until its knowledge is saved or the user discards it). */
const KEPT_PHASES = new Set<CrawlPhase>(['exploring', 'paused', 'explored', 'writing', 'review']);
const captureKey = (c: Pick<PageCapture, 'url' | 'title'>) => `${c.url}|${c.title}`;
/** Dropdowns opened on one page or pop-up to read their choices. */
const MAX_DROPDOWNS = 40;
/** A pop-up that changes a record already there (any language the words are added in): never saved with test values. */
// A word on its own, or one a title runs into its heading without a space (“Practice membersEdit practice member”).
/** A form whose save does something in the world (books, pays, sends): never saved with test values. */
export const REAL_EFFECT_FORM = { test: (t: string) => /\b(book|booking|appointment|pay|payment|invoice|charge|refund|order|send|message|e-?mail|sms|invite|invitation|notify|remind)/i.test(t.replace(/([a-z])([A-Z])/g, '$1 $2')) };
export const EDIT_FORM = { test: (title: string) => /\b(edit|update|change|modify|rename|reset|move|transfer|merge|delete|remove|deactivate|void|cancel)\b/i.test(title.replace(/([a-z])([A-Z])/g, '$1 $2')) };
/** A pop-up form's finishing button (any of these words first). */
const SAVE_BUTTON = /^(save|create|add|register|submit|book|confirm|update|apply|done|start|record|send|ok)\b/i;

/** A choice that is no choice: “Choose…”, “Select a provider”, “All”, “None”, “—”. */
export const PLACEHOLDER_CHOICE = /^(choose|select|please|pick|--|—|-|none|all|any|no\b|n\/a)/i;

/** The field already shows a real choice (not its placeholder). */
const hasChoice = (e: Pick<ElementInfo, 'value'>) => !!e.value?.trim() && !PLACEHOLDER_CHOICE.test(e.value.trim());

/** A date field: a native date input, a field whose mask says it (“DD/MM/YYYY”), or one named a date. */
export const isDateField = (e: Pick<ElementInfo, 'role' | 'type' | 'name' | 'label' | 'placeholder'>) =>
  ['date', 'datetime-local', 'month', 'week'].includes((e.type ?? '').toLowerCase()) ||
  /\b(dd|mm)\s*[/.-]\s*(mm|dd)\b|\byyyy\s*-\s*mm\b/i.test(e.placeholder ?? '') ||
  ((e.role === 'textbox' || e.role === 'button' || e.role === 'combobox') && /\b(date|dob|birth(day| date)?|date range)\b/i.test(`${e.name} ${e.label ?? ''}`));

/** A time field (“Start time”, “Ends”, a native time input, an “hh:mm” mask) — not a date one. */
export const isTimeField = (e: Pick<ElementInfo, 'role' | 'type' | 'name' | 'label' | 'placeholder'>) =>
  !isDateField(e) &&
  ((e.type ?? '').toLowerCase() === 'time' ||
    /\bhh\s*:\s*mm\b|--\s*:\s*--/i.test(e.placeholder ?? '') ||
    (['textbox', 'button', 'combobox'].includes(e.role) && /\btime\b|^\s*(start|end|starts|ends|start at|ends at)\s*\*?\s*$/i.test(`${e.label || e.name}`)));

/** A test time the way the field takes it: 10:30 (an end 11:00), with AM/PM when its mask shows one. */
export function timeFor(e: Pick<ElementInfo, 'type' | 'name' | 'label' | 'placeholder'>, second = false): string {
  const end = second || /\b(end|ends|finish|to|until)\b/i.test(`${e.name} ${e.label ?? ''}`);
  const t = end ? '11:00' : '10:30';
  return (e.type ?? '').toLowerCase() !== 'time' && /\b(am|pm|a|p)\b|aa|tt/i.test(e.placeholder ?? '') ? `${t} AM` : t;
}

/** Two dates in one field (“From – To”). */
export const isDateRange = (e: Pick<ElementInfo, 'name' | 'label' | 'placeholder'>) => /range|\bfrom\b.*\bto\b|\s[–-]\s/i.test(`${e.name} ${e.label ?? ''} ${e.placeholder ?? ''}`);

/** A date written the way the field asks: its mask (DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD), else ISO for a native input. */
export function formatDate(d: Date, e: Pick<ElementInfo, 'type' | 'placeholder'>): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const [y, m, day] = [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate())];
  const type = (e.type ?? '').toLowerCase();
  if (type === 'date') return `${y}-${m}-${day}`;
  if (type === 'datetime-local') return `${y}-${m}-${day}T09:00`;
  if (type === 'month') return `${y}-${m}`;
  const mask = (e.placeholder ?? '').toUpperCase();
  const sep = /[/.-]/.exec(mask)?.[0] ?? '/';
  if (/^YYYY/.test(mask)) return `${y}${sep}${m}${sep}${day}`;
  if (/^MM/.test(mask)) return `${m}${sep}${day}${sep}${y}`;
  return `${day}${sep}${m}${sep}${y}`;
}

/** The message names this field: its whole label, or a telling word of it (“NHI” of “NHI Number”). */
export function mentions(message: string, label: string): boolean {
  const m = message.toLowerCase();
  const l = label.replace(/[*:]/g, '').trim().toLowerCase();
  if (l.length > 2 && m.includes(l)) return true;
  const words = l.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w));
  // A field named by one common word (“Date”): that word, whole (“already exists on that date”).
  if (!words.length && /^[\p{L}]{3,}$/u.test(l)) words.push(l);
  return words.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(m));
}
const GENERIC_WORDS = new Set(['number', 'name', 'date', 'field', 'the', 'and', 'for', 'type', 'code', 'select', 'choose', 'enter', 'your', 'new', 'add', 'value']);

/** Words of a message that reports a problem (not a field's help text). */
export const ERROR_WORDS = /required|must|invalid|wrong|already|exist|duplicate|taken|unique|not valid|cannot|can't|enter|choose|select|missing|format|should|too (short|long)|at least|no more than|error|failed/i;
/** An error that says a field must be given at all (not how): “required”, “Choose the provider”, “Please enter…”. */
export const REQUIRED_WORDS = /required|left empty|marked required|\b(choose|select|enter|pick|provide|add)\b|missing|can(?:no|')t be (?:empty|blank)|must (?:be (?:given|filled|chosen|selected)|have)|is empty|at least one/i;

const normTitleOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * A form's “required fields” rule: its fields (this crawl's, then an earlier crawl's it did not see again) and what the
 * form or the server said when saved. '' when nothing is known.
 */
export function requiredFieldsText(form: string, fields: Map<string, string>, said: Iterable<string>, before?: string): string {
  const lines = new Map(fields);
  const saidLines = new Set([...said].map((s) => `- ${s}`));
  if (before) {
    let inSaid = false;
    for (const l of before.split('\n')) {
      if (/^What it said when saved/i.test(l)) inSaid = true;
      const field = l.match(/^- "([^"]+)"/)?.[1];
      if (field && !inSaid) {
        if (!lines.has(field.toLowerCase())) lines.set(field.toLowerCase(), l);
      } else if (inSaid && l.startsWith('- ') && saidLines.size < 12) saidLines.add(l);
    }
  }
  if (!lines.size && !saidLines.size) return '';
  const sorted = [...lines.values()].sort((a, b) => Number(b.includes('(required)')) - Number(a.includes('(required)')));
  return [
    `What “${form}” needs before it saves — from its * marks and what it said when the crawl saved it. Open the form to see its fields now (on every tab); this lists what saving showed.`,
    ...(sorted.length ? ['Fields:', ...sorted] : []),
    ...(saidLines.size ? ['What it said when saved:', ...saidLines] : []),
  ].join('\n');
}

/**
 * The record a page shows, when its address is one record's (“/practice-members/:id”) and its title or first heading
 * is not the page's own kind — its name (“jane doe”). '' for any other page.
 */
export function recordNameOf(p: Pick<PageCapture, 'template' | 'title' | 'headings' | 'url'>): string {
  if (!/\/:\w+/.test(p.template || '')) return '';
  const kind = templateName(p.template).toLowerCase();
  // The first heading only: a document's title is mostly the site's own name (“OctansCare”).
  const name = (p.headings[0] ?? '').split(/\s+[·|–—-]\s+/)[0].trim();
  if (name && name.length <= 60 && !hasScreenWord(name) && !name.toLowerCase().includes(kind.replace(/s$/, '')) && name.split(/\s+/).length <= 5) return name;
  return '';
}

/**
 * An edit pop-up named after the record it edits (“Edit — Red Flag (Person need assistance)”, or only “Edit”): named
 * after its page instead (“Edit — Tags”) — one form, not one per record. “Edit practice member” names its kind: kept.
 */
export function editFormName(name: string, page: string): string {
  const m = name.match(/^(edit|view|details?|update)(?:\s+[—–-]\s+.*)?$/i);
  if (!m) return name;
  const verb = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
  return page ? `${verb} — ${page}` : verb;
}

/** An address that is a file, not a page: a PDF, an export, an image, a blob or data URL, a server's API / file
 *  address (“/api/files/<id>/content” was crawled as a page, and its screenshot sent to the model). */
export const isFileUrl = (url: string) =>
  /^(blob|data):/i.test(url.trim()) ||
  /\.(pdf|csv|xlsx?|docx?|pptx?|zip|png|jpe?g|gif|txt|xml|json)(?:[?#]|$)/i.test(url.trim()) ||
  /^https?:\/\/[^/]+\/api\//i.test(url.trim()) ||
  /\/files?\/[^/?#]+\/(content|download|raw)(?:[/?#]|$)/i.test(url.trim()) ||
  /^chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\//i.test(url.trim());

/** A page's kind from its address pattern: “/practice-members/:id” → “Practice members”. */
/**
 * Another value in the same shape — letters stay letters (upper or lower), digits stay digits, the rest stays — for a
 * value the form says is taken (“ABC1235” → “QZK4821”). I and O are left out (codes often do not use them).
 */
export function uniqueLike(v: string): string {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const r = (n: number) => Math.floor(Math.random() * n);
  const out = v.replace(/[A-Za-z0-9]/g, (c) => (/\d/.test(c) ? String(r(10)) : /[A-Z]/.test(c) ? L[r(L.length)] : L[r(L.length)].toLowerCase()));
  return out === v ? `${v}${r(10)}` : out;
}

/**
 * The kind of a control that comes in a series told apart by a time, date or number — “Book 12:15 in Bessie Swinney”
 * → “book #”, “Monday 2 November · No coverage” → “monday # november · no coverage”-like kinds share a first word and
 * a number. Null for a control without a number in its name.
 */
export function sameKindOf(label: string): string | null {
  const l = label.toLowerCase().trim();
  const at = l.search(/\d/);
  if (at < 0) return null;
  // Its words before the first number, with the number itself made general: “book #”, “edit mapping — adjustment × #”.
  const head = l.slice(0, at).replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/g, '#day').trim();
  return `${head || '#'} #`;
}

/** A box that searches or filters the page's list (a search box, or a field in its toolbar), not a form's field. */
export const isListFilter = (e: Pick<ElementInfo, 'role' | 'name' | 'label' | 'placeholder' | 'context' | 'inBlockingPopup'>) =>
  !e.inBlockingPopup && (e.role === 'searchbox' || /\b(search|filter|find)\b/i.test(`${e.name} ${e.label ?? ''} ${e.placeholder ?? ''}`) || /^bar\b/.test(e.context ?? ''));

/** A field that opens a list to choose from: a combobox, or a text box that says it opens one (not a button that folds a panel). */
export const isDropdown = (e: Pick<ElementInfo, 'role' | 'expanded' | 'readonly' | 'disabled' | 'options' | 'picks'>) =>
  !e.disabled && !e.options?.length && (e.role === 'combobox' || !!e.picks || (e.expanded !== undefined && (e.role === 'textbox' || e.role === 'searchbox')));

/** A control of this pop-up (by the pop-up the page put it in, or its title) — never one of the page behind it. */
const popupHas = (top: DialogInfo, e: ElementInfo) => !!e.inBlockingPopup || (!!top.title && (e.inDialog === top.title || !!e.context?.includes(top.title)));

/**
 * Opens a pop-up again to try its next button; null when it can't. `fill`: its fields filled again too — only for a
 * save (filling a form of 25 fields again before every button kept one page's drawers for twenty minutes).
 */
type Reopen = (fill?: boolean) => Promise<{ top: DialogInfo; inside: PageSnapshot } | null>;
/**
 * A row's control without the record in its name: “Open jane doe’s profile” and “Open Mary Major’s profile” are one
 * kind (“open #’s profile”) — every row was tried, seven drawers opened for the same thing.
 */
export function rowKindOf(label: string, context: string): string {
  const quoted = context.match(/“([^”]*)”/)?.[1] ?? context;
  const words = new Set(quoted.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2));
  return label
    .toLowerCase()
    .split(/(\s+)/)
    .map((w) => {
      const bare = w.replace(/[’']s$/, '').replace(/[^\p{L}\p{N}]/gu, '');
      return bare && words.has(bare) ? w.replace(bare, '#') : w;
    })
    .join('')
    .replace(/\d+/g, '#');
}

/** A name a framework made up (“mantine-ul5hxrzr8”, “radix-:r3:”, “input-17”): not the field's own. */
export const madeUpId = (name: string) => /^(mantine|radix|headlessui|mui|chakra|react-select|rc|input|field|ant)[-_:][\w:-]*\d[\w:-]*$/i.test(name.trim());

/**
 * A pop-up's buttons, one for each item of a list in it (“Remove PM Referral”, “Pin PM Referral after the name”,
 * “Remove Walk in”…), by their kind (“remove #”, “pin # after the name”): an item's name shows in buttons of two kinds,
 * or a kind has five or more. “Add note” and “Add file” are not a series.
 */
export function itemSeries(labels: string[]): Map<string, string> {
  const words = labels.map((l) => l.trim().split(/\s+/));
  const pairs: { i: number; kind: string; item: string }[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < words.length; j++) {
      if (i === j) continue;
      const a = words[i];
      const b = words[j];
      let p = 0;
      while (p < a.length && p < b.length && a[p].toLowerCase() === b[p].toLowerCase()) p++;
      let q = 0;
      while (q < a.length - p && q < b.length - p && a[a.length - 1 - q].toLowerCase() === b[b.length - 1 - q].toLowerCase()) q++;
      if (!p || a.length - p - q < 1 || b.length - p - q < 1) continue;
      const kind = [...a.slice(0, p), '#', ...a.slice(a.length - q)].join(' ').toLowerCase();
      pairs.push({ i, kind, item: a.slice(p, a.length - q).join(' ').toLowerCase() });
    }
  }
  const members = new Map<string, Set<number>>();
  const items = new Map<string, Set<string>>();
  for (const { i, kind, item } of pairs) {
    if (!members.has(kind)) members.set(kind, new Set());
    members.get(kind)!.add(i);
    if (!items.has(item)) items.set(item, new Set());
    items.get(item)!.add(kind);
  }
  const out = new Map<string, string>();
  for (const { i, kind, item } of pairs) {
    if (out.has(labels[i])) continue;
    const many = (members.get(kind)?.size ?? 0) >= 5;
    const twoKinds = (items.get(item)?.size ?? 0) >= 2;
    if (many || twoKinds) out.set(labels[i], kind);
  }
  return out;
}

/** A question over a form that lets it go ahead (“Create anyway”, “Continue”, “Yes, save”) — and ones that hold it back. */
const GO_AHEAD = /\b(continue|anyway|proceed|go ahead|yes|confirm|create|save|add|ok|submit)\b/i;
const HOLD_BACK = /\b(cancel|back|close|no|open|view|use (this|existing)|merge|discard|keep editing)\b/i;

/** A form asking for one of a group (“Select at least one appointment day”, “Choose a day”). */
const AT_LEAST_ONE = /\b(at least one|(select|choose|pick|tick) (a|an|one)\b)/i;
const ASK_WORDS = new Set(['select', 'least', 'one', 'choose', 'pick', 'tick', 'please', 'the', 'and']);

/** A button that sends at once — its name starts with the sending (“Email invoice”, “Send Message”, “Resend invite”). */
export const SENDS_NOW = /^(send|resend|re-send|e-?mail|sms|text|invite|notify|remind|forward|share)\b(?!.*\b(settings|templates?|log|history)\b)/i;

/** Roles a form's error is never fixed in by typing. */
const NOT_A_FIELD = new Set(['button', 'link', 'tab', 'menuitem', 'clickable', 'treeitem']);

/** A button that takes a search's result into the form. */
const TAKES_RESULT = /^(use|select|choose|pick|link|apply|add)\b(?!.*\b(all|filter)\b)/i;

/** What a search says when it found nothing. */
const NOTHING_FOUND = /\bno (matching|results?|records?|matches)\b|\bnot found\b|\bnothing (was )?found\b|\b0 results\b/i;

/**
 * A value the site shows that looks like a field's example (“e.g. ABC1235” → an NHI such as “ZZZ0016” seen on a page):
 * the same letters and digits in the same places. Only an example with a digit — a name has no shape to go by.
 */
export function valueLike(example: string, texts: (string | undefined)[]): string | null {
  const sample = example.match(/\b(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{4,}\b/)?.[0];
  if (!sample) return null;
  const shape = sample.replace(/[A-Z]/g, '[A-Z]').replace(/[a-z]/g, '[a-z]').replace(/\d/g, '\\d');
  // The site's own example first (“Not a valid NHI … e.g. ZZZ0016”) — not one the crawl once typed and was refused.
  const given = new RegExp(`\\b(?:e\\.\\s?g\\.?|for example|such as)\\s*[:,]?\\s*(${shape})(?![A-Za-z0-9-])`, 'i');
  for (const t of texts) {
    const m = t?.match(given)?.[1];
    if (m && m !== sample) return m;
  }
  const re = new RegExp(`(?<![A-Za-z0-9-])${shape}(?![A-Za-z0-9-])`, 'g');
  for (const t of texts) for (const m of t?.match(re) ?? []) if (m !== sample) return m;
  return null;
}

/** A pop-up's button that only closes it. */
const CLOSE_BUTTON = /^(close|cancel|dismiss|×|✕|x|back)$/i;
/** A button that saves the form it is in: Save, Create, Add…, “Save & Add More”. */
const isSaveButton = (e: Pick<ElementInfo, 'role' | 'name'>) => e.role === 'button' && (SAVE_BUTTON.test(e.name.trim()) || /\bsave\b/i.test(e.name));

/** A pop-up form's own finishing button (Save, Create, Add…). */
const saveButtonIn = (top: DialogInfo, snap: PageSnapshot) => snap.elements.find((e) => e.role === 'button' && !e.disabled && popupHas(top, e) && SAVE_BUTTON.test(e.name.trim()));

export class CrawlRun {
  private readonly abort = new AbortController();
  /** Pop-up forms already read and filled (title and fields): another button opening one is only noted. */
  private readonly filledPopups = new Set<string>();
  /** A series of controls told apart by a number (calendar slots): the first one tried on each kind of page. */
  private readonly clickedKinds = new Map<string, string>();
  /** Pages written up so far (url | title). */
  private written = new Set<string>();
  private keepTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pop-up forms already saved with test values (by title): once each. */
  private readonly savedForms = new Set<string>();
  /** The spending limit now (raised each time the user lets it spend more). */
  private spendCap = 0;
  private writingStopped = false;
  private readonly s: CrawlerSettings;
  private readonly browser: BrowserController;
  private state: CrawlState;
  private resolvers = new Map<string, (a: CrawlAnswer) => void>();
  private paused = false;
  private resumeWait: (() => void) | null = null;
  private stopping = false;
  private queue: Target[] = [];
  private seenUrls = new Set<string>();
  private templates = new Set<string>();
  /** Controls clicked anywhere and what they did — a menu on every page is tried once. */
  private clickedNames = new Map<string, string>();
  /** Each form's field formats (form → field → line), written as a rule of its own at the end. */
  private formats = new Map<string, Map<string, string>>();
  /**
   * Each form's required fields (form → field → why: its * mark, the error an empty or test save showed) and what the
   * form or the server said when it was saved — written by the code as one “<Form> — required fields” rule, the same
   * title every crawl (the model wrote “… requirements” anew each time: 12 entries for one form).
   */
  private required = new Map<string, { fields: Map<string, string>; said: Set<string> }>();
  /** Each pop-up form's map (form → field → its kind, required, choices, format, tab), kept with the knowledge base. */
  private formFields = new Map<string, Map<string, FormField>>();
  /** Pop-ups (title|tab) where filling the form again did not bring a missing button back: not filled again for the next. */
  private refillUseless = new Set<string>();
  /** Words of the records the pages list (their table rows): a pop-up named only by them is one record's. */
  private recordWords = new Set<string>();
  /** Each page's place in the site's side menu, read from the page (“Care › Practice members”), by its address. */
  private menuPaths = new Map<string, string>();
  private skipAll = new Set<string>();
  /** Screens seen (title and headings without dates): one seen again is not a new page. */
  private screens = new Set<string>();
  /** On how many pages each control (by its label) was seen, of how many pages — the ones every page has are the site's own frame. */
  private labelPages = new Map<string, number>();
  private pagesWithControls = 0;
  /** What a control (not a table row's) did, the last time it was clicked anywhere. */
  private anyOutcome = new Map<string, string>();
  /** Pages the knowledge base has that are gone now (template → why). */
  private gone = new Map<string, string>();
  /** Where on its page (its context) a control was first clicked: the same name elsewhere on a page isn't the frame's. */
  private sharedWhere = new Map<string, string>();
  /** Controls of the first page explored (the frame is on it). */
  private firstLabels = new Set<string>();
  /** Values it typed itself: a form that holds only these may be sent. */
  private typed = new Set<string>();
  /** Controls that delete, save, send or sign out, wherever seen (pop-ups too): the chat agent asks before them. */
  private changesData = new Set<string>();
  /** What each pop-up's buttons did (pop-up → button → what it did): written as a rule of its own at the end. */
  private popupButtonLines = new Map<string, Map<string, string>>();
  /** Buttons of each pop-up already tried (pop-up title → names): once each, whichever tab or opening. */
  private popupTried = new Map<string, Set<string>>();
  /** Every control seen and clicked, and what was left and why: the coverage report. */
  private cov = { seen: 0, clicked: 0, known: 0, left: new Map<string, Set<string>>() };
  /** Pop-ups being explored now (the one a page's button opened, and those opened from it): going back to one is not a new one. */
  private exploring = new Set<string>();

  /**
   * A test site the user lets it learn everything on (Crawler settings): every button, pop-up and nested pop-up,
   * every form saved, deletes and sends tried — never a sign-out or the user's own account.
   */
  private get full(): boolean {
    return !!this.state.host && (this.s.fullAccessSites ?? []).some((h) => h.trim() && hostOf(withScheme(h.trim())) === this.state.host);
  }

  /** How far it goes: on a test site, everything. */
  /** On a test site a pop-up opened from a pop-up is explored down to six levels (an invoice's “ACC paid” and “Write off” were the fourth, left). */
  private get lim() {
    return this.full ? { tabs: 30, menu: 50, clicks: Math.max(this.s.clicksPerPage, 400), depth: 6, fields: 300, dropdowns: 150 } : { tabs: 6, menu: 10, clicks: this.s.clicksPerPage, depth: 1, fields: MAX_FIELDS, dropdowns: MAX_DROPDOWNS };
  }

  /** A control left alone, and why: in the coverage report. */
  private leftAlone(why: string, name: string) {
    const set = this.cov.left.get(why) ?? new Set<string>();
    set.add(name);
    this.cov.left.set(why, set);
  }

  /**
   * Why this control is left alone here, or null to click it. On a test site only a sign-out, what could lock the user
   * out and the user's own account; a row's “send” (to a real person) too. Elsewhere: what deletes, saves, sends…
   */
  private dangerHere(el: ElementInfo, where = '', title = where): string | null {
    // Whatever is done with it, the chat agent asks before it: in “Controls that change data”.
    if (dangerOf(el, this.s.askWords)) this.changesData.add(labelOf(el).trim());
    const own = fullAccessDanger(el, this.s.protectedNames ?? [], where, title);
    if (own) return own;
    if (!this.full) return dangerOf(el, this.s.askWords);
    if (rowOf(el) && SENDS.test(labelOf(el)) && !mentionsProtected(`${el.context ?? ''}`, [this.s.name])) return 'sends to a real person (a row of real data)';
    // “Email invoice” in a real member's invoice (the server refused it — luck, not a guard): a button that sends is
    // pressed only where the test e-mail or phone shows — sends go only to those.
    if (SENDS_NOW.test(labelOf(el).trim()) && !this.testContactIn(where)) return 'sends to a real person (no test e-mail or phone here)';
    return null;
  }

  /** The test e-mail or phone (or one the crawl typed) in this text. */
  private testContactIn(text: string): boolean {
    const contacts = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\+?\d[\d ]{6,}\d/g) ?? [];
    return contacts.some((c) => isTestContact(c, this.s) || this.typed.has(c.trim()));
  }

  /**
   * A control of the site's frame — a header's or a sidebar's, on (nearly) every page: what it does was learned the
   * first time, and it is not clicked again on every page.
   */
  private siteWide(label: string): boolean {
    const n = this.labelPages.get(label.toLowerCase()) ?? 0;
    return n >= 2 && n >= this.pagesWithControls * 0.6;
  }

  /** The controls of the page being explored, by id: a pop-up's are the ones that were not there. */
  private pageIds = new Set<number>();
  /** Pop-ups still there after their page was opened again (a chat widget, a banner): part of that page. */
  private partOfPage = new Set<string>();
  /** Controls tried on one tab of a page (by the page, name, kind and place): the same on its other tabs. */
  private siblingClicks = new Map<string, { template: string; outcome: string }>();

  /** The kind of page this site signs in on (seen at the start). */
  private loginPage = '';
  /** Pages for the model to write up; null: no more pages. */
  private writeQueue: (PageCapture | null)[] = [];
  /** How each page was reached, for the site map. */
  private vias = new Map<string, string>();
  private writer: Promise<void> | null = null;
  private notes: string[] = [];
  private client: LlmClient | null = null;
  private model = '';
  private budget = 24_000;
  private signedInAt = Date.now();

  constructor(private readonly o: CrawlOptions) {
    this.s = { ...crawlerSettings(o.config.settings), ...(o.overrides ?? {}) };
    this.spendCap = this.s.spendLimit;
    this.browser = new BrowserController(o.windowId, o.tabId);
    // Its test values are its own: pages it typed into are left without asking.
    this.browser.leaveMode = 'always';
    this.state = {
      id: uid('crawl_'),
      phase: 'exploring',
      host: '',
      siteName: '',
      startUrl: o.startUrl,
      model: '',
      pagesDone: 0,
      limit: this.s.pageLimit,
      queued: 0,
      doing: 'Starting…',
      current: null,
      log: [],
      proposals: [],
      neverClick: [],
      pages: [],
      prompts: [],
      writing: { done: 0, total: 0 },
      spent: 0,
      captures: [],
      otherSites: [],
      startedAt: Date.now(),
      minutes: 0,
      timeLimit: this.s.timeLimit,
    };
  }

  // ---------- Time

  /** When exploring began, and how long it has waited for the user since (paused, or a question open). */
  private exploreStart = 0;
  private waitedMs = 0;

  private exploredMs(): number {
    return this.exploreStart ? Math.max(0, Date.now() - this.exploreStart - this.waitedMs) : 0;
  }

  /** The time limit is reached: exploring stops and what was learned is written. */
  private timeUp(): boolean {
    return this.s.timeLimit > 0 && this.exploredMs() >= this.s.timeLimit * 60_000;
  }

  private tick() {
    const minutes = Math.floor(this.exploredMs() / 60_000);
    if (minutes !== this.state.minutes) this.set({ minutes });
  }

  // ---------- Controls from the UI

  get snapshot(): CrawlState {
    return this.state;
  }

  pause() {
    if (this.state.phase !== 'exploring') return;
    this.paused = true;
    this.set({ phase: 'paused', doing: 'Paused — you can use the tab. Press Resume to carry on.' });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.set({ phase: 'exploring' });
    this.resumeWait?.();
    this.resumeWait = null;
  }

  /** Stops exploring; what was seen is still written, then reviewed. */
  stop() {
    this.stopping = true;
    if (this.paused) this.resume();
    for (const p of this.state.prompts) this.answer(p.id, p.kind === 'approval' ? 'skip' : 'finish');
  }

  /** Stops everything; nothing more is written. */
  cancel() {
    this.stopping = true;
    this.abort.abort(new Error('cancelled'));
    for (const [id, r] of this.resolvers) {
      r('finish');
      this.resolvers.delete(id);
    }
    this.resumeWait?.();
    this.goWrite?.();
    this.set({ phase: 'cancelled', prompts: [], doing: 'Cancelled.' });
    void this.browser.setPresence(false);
  }

  answer(promptId: string, answer: CrawlAnswer) {
    const r = this.resolvers.get(promptId);
    if (!r) return;
    this.resolvers.delete(promptId);
    this.set({ prompts: this.state.prompts.filter((p) => p.id !== promptId) });
    r(answer);
  }

  /** The user's edits in the review. */
  setProposals(proposals: ProposedEntry[]) {
    this.set({ proposals });
  }

  setStale(stale: StaleEntry[]) {
    this.set({ stale });
  }

  setNeverClick(neverClick: string[]) {
    this.set({ neverClick });
  }

  // ---------- The run

  async start(): Promise<CrawlState> {
    // 1. Explore the whole site (and, only when the settings say so, write while exploring).
    return this.exploreThenWrite(() => this.exploreSite());
  }

  private async exploreThenWrite(exploring: () => Promise<void>): Promise<CrawlState> {
    try {
      await exploring();
    } catch (err) {
      if (this.abort.signal.aborted) return this.state;
      const message = err instanceof Error ? err.message : String(err);
      await this.browser.setPresence(false);
      this.set({ error: message, doing: message, prompts: [] });
      this.log(message, 'warn');
      if (!this.state.captures.length) {
        this.set({ phase: 'failed' });
        return this.state;
      }
    }
    if (this.abort.signal.aborted) return this.state;
    // 2. What was read is shown first; the model writes when the user says so.
    if (!this.s.writeWhileExploring) {
      await this.browser.setPresence(false);
      this.set({ phase: 'explored', current: null, prompts: [], doing: `Explored ${this.state.pagesDone} pages. Read what was seen, then write the knowledge base.` });
      this.log(`Explored ${this.state.pagesDone} pages — nothing written yet.`, 'ok');
      await new Promise<void>((resolve) => (this.goWrite = resolve));
      if (this.abort.signal.aborted) return this.state;
      this.writeQueue.push(...this.state.captures);
      this.writer = this.writeLoop();
      this.set({ writing: { done: 0, total: this.state.captures.length } });
    }
    return this.finishWriting();
  }

  /** 3. Write: the pages, then the site map and workflows; then the review. */
  private async finishWriting(): Promise<CrawlState> {
    try {
      this.set({ phase: 'writing', doing: 'Writing the knowledge…', current: null });
      this.writeQueue.push(null);
      await this.writer;
      if (this.abort.signal.aborted) return this.state;
      await this.writeSite();
      this.addCrawlRules();
      this.findStale();
      this.set({ phase: 'review', doing: 'Review what was learned, then save.', prompts: [] });
      this.log(`Done: ${this.state.pagesDone} pages, ${this.state.proposals.length} knowledge entries to review.`, 'ok');
    } catch (err) {
      if (this.abort.signal.aborted) return this.state;
      const message = err instanceof Error ? err.message : String(err);
      this.set({ phase: this.state.proposals.length ? 'review' : 'failed', error: message, doing: message, prompts: [] });
      this.log(message, 'warn');
    }
    return this.state;
  }

  /** After exploring: the user read what was seen and asks for the knowledge base to be written. */
  write() {
    this.goWrite?.();
    this.goWrite = null;
  }

  private goWrite: (() => void) | null = null;

  private async exploreSite() {
    {
      this.setupModel();
      let tab = await this.browser.currentTab();
      const start = this.o.startUrl.trim() ? normalizeUrl(withScheme(this.o.startUrl.trim())) : normalizeUrl(tab.url ?? '');
      if (!start) throw new Error('Open the website in this tab (or type its address) first.');
      const host = hostOf(start);
      this.set({ host, siteName: this.o.existing?.name || host, startUrl: start, model: this.model });
      this.log(`Learning ${host} with ${this.model}. Page limit ${this.state.limit}.`);
      if (normalizeUrl(tab.url ?? '') !== start) tab = await this.browser.navigate(start, this.abort.signal);
      await this.browser.setPresence(true);
      if (isLoginUrl(tab.url ?? '') || (await this.looksSignedOut())) {
        // This site's sign-in page, learned here: coming back to it later means the session ended.
        this.loginPage = templateOf(normalizeUrl(tab.url ?? '') ?? start);
        await this.waitForLogin(tab.url ?? start, true);
      }
      this.signedInAt = Date.now();
      this.enqueue({ url: normalizeUrl((await this.browser.currentTab()).url ?? start) ?? start });
      // Updating: the pages learned before are opened again too — one that is gone is shown in the review.
      if (this.o.mode !== 'replace') for (const p of this.o.existing?.pages ?? []) if (sameSite(p.url, host)) this.enqueue({ url: p.url, known: true });
      if (this.s.writeWhileExploring) this.writer = this.writeLoop();
      await this.explore();
      this.log(this.stopping ? 'Exploring stopped.' : 'Every page found has been visited.', 'ok');
      await this.browser.setPresence(false);
    }
  }

  private setupModel() {
    const { config, agent } = this.o;
    let provider: ProviderConfig | undefined;
    let model = '';
    if (this.s.providerId) provider = config.providers.find((p) => p.id === this.s.providerId);
    if (provider) model = this.s.model.trim() || provider.defaultModel.trim();
    else {
      const r = resolveProvider(agent, config, this.o.startUrl);
      provider = r.provider;
      model = this.s.model.trim() || r.model;
    }
    if (!model) throw new Error(`Choose which model to use with ${provider.name}.`);
    this.model = model;
    this.budget = budgetFor(contextWindowOf(provider));
    // Writing needs no thinking: it is off, which keeps the cost down.
    this.client = meteredClient(createClient({ ...provider, thinking: 'off' }), 'worker', () => '', (call) => {
      if (call.cost) this.set({ spent: this.state.spent + call.cost });
      void recordCall(call, this.state.host || 'crawl', this.state.id).catch(() => undefined);
    });
  }

  /**
   * A file the site opens late (a “blob:” PDF a preview opens after the click is over) came to the front, the crawl's
   * tab was hidden behind it, and its pop-ups opened empty: 15 pages lost their forms. While exploring, any file tab
   * the crawl's tab opens is closed and the crawl's tab is brought back to the front.
   */
  private guardFileTabs(): () => void {
    if (typeof chrome === 'undefined' || !chrome.tabs?.onCreated) return () => undefined;
    const close = (t: chrome.tabs.Tab) => {
      const agent = this.browser.currentTabId;
      if (agent === null || t.id === undefined || t.id === agent) return;
      const url = t.url || t.pendingUrl || '';
      if (!url || !isFileUrl(url)) return;
      // Only the crawl's own files: opened by its tab, or (no opener known) a file of the site being crawled.
      if (t.openerTabId !== agent && !(t.openerTabId === undefined && this.state.host && url.includes(this.state.host))) return;
      void chrome.tabs.remove(t.id).catch(() => undefined);
      void chrome.tabs.update(agent, { active: true }).catch(() => undefined);
      this.log(`A file opened in a new tab (${url.slice(0, 60)}) — closed, so the crawl's tab stays in front.`);
    };
    const created = (t: chrome.tabs.Tab) => close(t);
    const updated = (_id: number, info: { url?: string }, t: chrome.tabs.Tab) => {
      if (info.url) close(t);
    };
    chrome.tabs.onCreated.addListener(created);
    chrome.tabs.onUpdated.addListener(updated);
    return () => {
      chrome.tabs.onCreated.removeListener(created);
      chrome.tabs.onUpdated.removeListener(updated);
    };
  }

  private async explore() {
    const unguard = this.guardFileTabs();
    try {
      await this.exploreLoop();
    } finally {
      unguard();
    }
  }

  private async exploreLoop() {
    if (!this.exploreStart) this.exploreStart = Date.now();
    while (!this.stopping) {
      await this.gate();
      this.tick();
      if (this.timeUp()) {
        this.log(`Time limit reached (${this.s.timeLimit} min) — writing what was learned.`, 'ok');
        break;
      }
      const target = this.queue.shift();
      if (!target) {
        this.set({ queued: 0 });
        break;
      }
      const template = templateOf(target.url);
      if (this.templates.has(template)) {
        this.set({ queued: this.queue.length });
        continue;
      }
      // Kept with the crawl while it is read: opened again after a crash, this page is read again first.
      this.visiting = target;
      this.set({ queued: this.queue.length });
      if (!(await this.roomForPage())) break;
      this.templates.add(template);
      try {
        await this.visit(target);
      } catch (err) {
        if (this.abort.signal.aborted) return;
        this.log(`Could not read ${pathOf(target.url)}: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
      this.visiting = null;
      this.keep(true);
    }
  }

  /** The calls to the server an action made, and what it answered: written into the page's knowledge (once each). */
  private noteApi(capture: PageCapture, lines: string[], by: string) {
    if (!lines.length) return;
    capture.api ??= [];
    for (const l of lines) {
      const line = `${by}: ${l}`;
      if (!capture.api.includes(line)) capture.api.push(line);
    }
    if (capture.api.length > 40) capture.api.splice(0, capture.api.length - 40);
  }

  /** The page being read now (kept with the crawl, so a crash doesn't lose it). */
  private visiting: Target | null = null;

  /** Where exploring is, for keeping with the crawl. */
  private exploreState(): ExploreState {
    return {
      queue: this.queue,
      visiting: this.visiting,
      seenUrls: [...this.seenUrls],
      templates: [...this.templates],
      clickedNames: [...this.clickedNames],
      skipAll: [...this.skipAll],
      screens: [...this.screens],
      labelPages: [...this.labelPages],
      pagesWithControls: this.pagesWithControls,
      anyOutcome: [...this.anyOutcome],
      siblingClicks: [...this.siblingClicks],
      clickedKinds: [...this.clickedKinds],
      filledPopups: [...this.filledPopups],
      savedForms: [...this.savedForms],
      partOfPage: [...this.partOfPage],
      loginPage: this.loginPage,
      limit: this.state.limit,
      usedMs: this.exploredMs(),
      buttonLines: [...this.popupButtonLines].map(([k, v]) => [k, [...v]]),
      formats: [...this.formats].map(([k, v]) => [k, [...v]]),
      changesData: [...this.changesData],
      typed: [...this.typed],
      popupTried: [...this.popupTried].map(([k, v]) => [k, [...v]]),
      coverage: { seen: this.cov.seen, clicked: this.cov.clicked, known: this.cov.known, left: [...this.cov.left].map(([k, v]) => [k, [...v]]) },
    };
  }

  /** Exploring as it was kept: carried on from there (the page being read then is read again). */
  private takeExploreState(e: ExploreState, captured: Set<string>) {
    const visiting = e.visiting;
    const templates = new Set(e.templates);
    // The page it was reading when it stopped, unless it was finished: back at the front of the queue.
    if (visiting && !captured.has(visiting.url)) templates.delete(templateOf(visiting.url));
    this.queue = visiting && !captured.has(visiting.url) ? [visiting, ...e.queue] : [...e.queue];
    this.seenUrls = new Set(e.seenUrls);
    this.templates = templates;
    this.clickedNames = new Map(e.clickedNames);
    this.skipAll = new Set(e.skipAll);
    this.screens = new Set(e.screens);
    this.labelPages = new Map(e.labelPages);
    this.pagesWithControls = e.pagesWithControls;
    this.anyOutcome = new Map(e.anyOutcome);
    this.siblingClicks = new Map(e.siblingClicks);
    for (const [k, v] of e.clickedKinds) this.clickedKinds.set(k, v);
    for (const f of e.filledPopups) this.filledPopups.add(f);
    for (const f of e.savedForms) this.savedForms.add(f);
    this.partOfPage = new Set(e.partOfPage);
    this.loginPage = e.loginPage;
    this.popupButtonLines = new Map((e.buttonLines ?? []).map(([k, v]) => [k, new Map(v)]));
    this.formats = new Map((e.formats ?? []).map(([k, v]) => [k, new Map(v)]));
    this.changesData = new Set(e.changesData ?? []);
    this.typed = new Set(e.typed ?? []);
    this.popupTried = new Map((e.popupTried ?? []).map(([k, v]) => [k, new Set(v)]));
    if (e.coverage) this.cov = { ...e.coverage, left: new Map(e.coverage.left.map(([k, v]) => [k, new Set(v)])) };
    this.exploreStart = Date.now() - e.usedMs;
    this.waitedMs = 0;
    this.set({ limit: e.limit, queued: this.queue.length, minutes: Math.floor(e.usedMs / 60_000) });
  }

  /** Under the limit, or the user said “carry on”. */
  private async roomForPage(): Promise<boolean> {
    if (this.state.pagesDone < this.state.limit) return true;
    // Running on its own: the page limit is where it stops.
    const answer = this.s.unattended ? 'finish' : await this.ask({ kind: 'limit', count: this.state.pagesDone, more: this.s.extendBy });
    if (answer !== 'more') {
      this.log(`Stopped at the page limit (${this.state.pagesDone} pages).`);
      return false;
    }
    this.set({ limit: this.state.limit + this.s.extendBy });
    this.log(`Carrying on: ${this.s.extendBy} more pages (limit ${this.state.limit}).`);
    return true;
  }

  private async visit(target: Target): Promise<void> {
    this.set({ doing: `Opening ${pathOf(target.url)}`, current: { url: target.url, title: '' } });
    let tab = await this.browser.currentTab();
    if (normalizeUrl(tab.url ?? '') !== target.url) tab = await this.browser.navigate(target.url, this.abort.signal);
    await sleep(600, this.abort.signal);
    tab = await this.browser.currentTab();
    const url = normalizeUrl(tab.url ?? '') ?? target.url;
    if (!sameSite(url, this.state.host)) {
      this.log(`${pathOf(target.url)} goes to another site (${hostOf(url)}) — not followed.`);
      if (target.known) this.gone.set(templateOf(target.url), `it now goes to another site (${hostOf(url)})`);
      return;
    }
    if (await this.sessionGone(url, target.url)) {
      await this.waitForLogin(url, false);
      return this.visit(target);
    }
    if (url !== target.url) {
      // A page learned before that now opens another (the site took it away): gone.
      if (target.known && templateOf(url) !== templateOf(target.url)) this.gone.set(templateOf(target.url), `it now opens ${pathOf(url)} instead`);
      // Redirected: the page it went to is the one read (once).
      const t = templateOf(url);
      if (this.templates.has(t) && t !== templateOf(target.url)) return;
      this.templates.add(t);
      this.seenUrls.add(url);
    }

    await this.waitForContent();
    // A pop-up left open (an earlier crawl's drawer, still filled with test values) is closed first: read with the
    // page, its controls were taken for the page's own and its “Close drawer” emptied the rest of the visit.
    await this.closeLeftOpen(url);
    // The whole page, not only what shows: scrolled to the end (the page and each box that scrolls — a sidebar, a
    // table), so lazy lists load and every row is seen; then read.
    const scrolled = await this.scrollThrough();
    const snap = await this.read();
    this.set({ current: { url, title: snap.title } });
    // The site says the page isn't there (“404”, “Page not found”): gone, not a page to learn.
    if (NOT_FOUND.test(`${snap.title} ${snap.headings.slice(0, 3).join(' ')}`)) {
      this.gone.set(templateOf(url), 'the site says it is not found');
      this.log(`${pathOf(url)}: the site says this page is not found.`, 'warn');
      return;
    }
    const capture = this.captureOf(snap, url, target.from);
    addScrolledText(capture, scrolled);
    this.screens.add(screenSignature(snap));
    this.recordPage(capture);
    await this.collectLinks(url, snap.title);
    // Nothing here the code can read (a canvas, a frame, a picture): the model looks at a screenshot.
    this.helpUsed = 0;
    if (await this.unreadable(snap)) await this.helpLook(capture, url, snap.title);
    // Then its fields, top to bottom: each one is scrolled to and filled where it is.
    this.pageIds = new Set(snap.elements.map((e) => e.id));
    // Not its search and filter boxes: many sites keep what is typed there, and a list filtered by a test value shows
    // no rows — their buttons (open, edit) are then never tried. What the boxes are is read all the same.
    await this.closeLeftOpen(url);
    await this.fillForms(snap, capture, undefined, isListFilter);
    // Test values typed into a search or filter box empty its list, and the rows' buttons go with it: the page is
    // opened again, clean, and read again for its clicks.
    let clickSnap = snap;
    if (capture.fields.some((f) => f.includes('test value typed'))) {
      await this.browser.navigate(url, this.abort.signal);
      await this.waitForContent(snap.elements.filter((e) => rowOf(e) > 0).length);
      clickSnap = await this.read().catch(() => snap);
      this.pageIds = new Set(clickSnap.elements.map((e) => e.id));
    }
    await this.tryClicks(clickSnap, capture, url);
    this.addCapture(capture);
  }

  /**
   * A page whose address loaded but whose content is still coming (a record fetched after the page opens shows
   * nothing but its shell at first): waited for — until the page goes quiet and has controls, up to ~10 s.
   */
  private async waitForContent(rowsBefore = 0) {
    await this.browser.send({ kind: 'settle', quietMs: 400, timeoutMs: 6000 }).catch(() => null);
    // The menus every page shares come first; a list's rows after their data arrives: done when the page's
    // controls stop changing between two reads — half a second apart (a second each was most of a crawl's time:
    // every click that leaves the page comes back here).
    let last = '';
    for (let i = 0; i < 16; i++) {
      const snap = await this.read().catch(() => null);
      const now = snap ? snap.elements.filter((e) => CLICKABLE.has(e.role)).map((e) => labelOf(e)).join('|') : '';
      // Opened again after it was read: its table's rows are waited for too, as many as it had (or near).
      const rows = snap ? snap.elements.filter((e) => rowOf(e) > 0).length : 0;
      if (snap && now && now === last && rows >= rowsBefore * 0.8) return;
      last = now;
      await sleep(500, this.abort.signal);
    }
  }

  /** What was read on a page, kept to show the user — and to write from (now, or after exploring). */
  private addCapture(c: PageCapture) {
    this.set({ captures: [...this.state.captures, c] });
    if (!this.s.writeWhileExploring) return;
    this.writeQueue.push(c);
    this.set({ writing: { ...this.state.writing, total: this.state.writing.total + 1 } });
  }

  private recordPage(c: PageCapture) {
    const page: CrawledPage = { url: c.url, title: c.title, template: c.template, at: Date.now() };
    if (c.from) this.vias.set(c.url, `${c.from.title || pathOf(c.from.url)} › ${c.from.via}`);
    this.set({ pagesDone: this.state.pagesDone + 1, pages: [...this.state.pages, page] });
    this.log(`Page ${this.state.pagesDone}: ${c.title || pathOf(c.url)}${c.screenOf ? ' (screen)' : ''}`);
  }

  private async read(): Promise<PageSnapshot> {
    return this.browser.send({ kind: 'snapshot', mode: 'content', maxElements: 400, maxTextChars: 14_000 });
  }

  /**
   * Every control, for a drawer over a drawer over a long list: the first 400 were the list and the form behind, and a
   * search's “Use record” — the last thing on the page — was never seen.
   */
  private async readAll(): Promise<PageSnapshot> {
    return this.browser.send({ kind: 'snapshot', mode: 'content', maxElements: 1500, maxTextChars: 14_000 });
  }

  /**
   * Scrolls the page and every box on it that scrolls (sidebar, table, panel) from top to bottom, in view of the
   * user, collecting the text each step shows — lists that draw only the rows on screen are read whole. Then puts
   * them back, with the selected item of a sidebar in view.
   */
  private async scrollThrough(popup = false): Promise<{ boxes: number; lines: string[] }> {
    this.set({ doing: popup ? 'Scrolling through the pop-up to read all of its form' : 'Scrolling through the page to read all of it' });
    const tab = await this.browser.currentTab();
    const res = await chrome.scripting
      .executeScript({
        target: { tabId: tab.id! },
        args: [popup],
        func: async (popupOnly: boolean) => {
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
          const root = document.scrollingElement ?? document.documentElement;
          // With a pop-up open: only what scrolls in it (its body, or the layer around it) — not the page behind.
          const shown = Array.from(document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],.modal.show,.modal.in,.ui-dialog')).filter((d) => d.getClientRects().length);
          const dialog = shown[shown.length - 1] ?? null;
          if (popupOnly && !dialog) return { boxes: 0, lines: [] };
          const scrolls = (he: HTMLElement) => he.clientHeight >= 60 && he.scrollHeight > he.clientHeight + 30 && /(auto|scroll|overlay)/.test(getComputedStyle(he).overflowY) && he.getClientRects().length > 0;
          const boxes: Element[] = [];
          if (!popupOnly && root.scrollHeight > innerHeight + 40) boxes.push(root);
          const pool = popupOnly ? [...Array.from(dialog!.querySelectorAll('*')), ...(() => { const up: Element[] = []; for (let e = dialog!.parentElement; e && e !== document.body; e = e.parentElement) up.push(e); return up; })()] : Array.from(document.querySelectorAll('body *'));
          // Every box that scrolls — boxes inside boxes too (a form section inside a scrolling main area).
          for (const el of pool) {
            if (boxes.length >= 14) break;
            if (scrolls(el as HTMLElement)) boxes.push(el);
          }
          const lines = new Set<string>();
          const grab = (el: Element) => {
            for (const l of ((el === root ? document.body : (el as HTMLElement)).innerText ?? '').split('\n')) {
              const t = l.replace(/\s+/g, ' ').trim();
              if (t && lines.size < 3000) lines.add(t.slice(0, 200));
            }
          };
          let steps = 0;
          for (const box of boxes) {
            const start = box.scrollTop;
            const step = Math.max(200, Math.round((box === root ? innerHeight : box.clientHeight) * 0.85));
            for (let y = 0; y < box.scrollHeight && steps < 80; y += step) {
              box.scrollTo({ top: y });
              steps++;
              // Long enough for a lazy list to draw its next rows (and to see it go by).
              await wait(300);
              grab(box);
            }
            box.scrollTo({ top: box === root ? 0 : start });
          }
          // A sidebar's selected item in view (where the user is).
          if (popupOnly) return { boxes: boxes.length, lines: [...lines] };
          const selected = document.querySelector(
            '[aria-current="page"], nav [aria-selected="true"], aside [aria-selected="true"], .ant-menu-item-selected, nav .active, aside .active, nav .selected, aside .selected, [class*="sidebar"] .active, [class*="sidebar"] .selected',
          );
          selected?.scrollIntoView({ block: 'center' });
          root.scrollTo({ top: 0 });
          await wait(200);
          return { boxes: boxes.length, lines: [...lines] };
        },
      })
      .catch(() => []);
    return (res[0]?.result as { boxes: number; lines: string[] } | undefined) ?? { boxes: 0, lines: [] };
  }

  private captureOf(snap: PageSnapshot, url: string, from?: Target['from'], screenOf?: string): PageCapture {
    const controls = snap.elements.slice(0, MAX_CONTROLS).map(controlLine).filter(Boolean);
    return {
      url,
      title: pageTitle(snap.title, url),
      template: templateOf(url) + (screenOf ? `#screen:${from?.via ?? ''}` : ''),
      ...(from ? { from } : {}),
      ...(screenOf ? { screenOf } : {}),
      ...(!screenOf && this.menuPaths.get(url) ? { menu: this.menuPaths.get(url) } : {}),
      headings: snap.headings,
      text: snap.text,
      controls,
      fields: [],
      clicks: [],
      dialogs: (snap.dialogs ?? []).map(dialogLine),
    };
  }

  /** Every link on the page (hidden menu items too), on this site: queued, breadth first. */
  private async collectLinks(pageUrl: string, pageTitle: string) {
    const tab = await this.browser.currentTab();
    const res = await chrome.scripting
      .executeScript({
        target: { tabId: tab.id! },
        func: () => {
          const words = (e: Element) => ((e as HTMLElement).innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
          // A side menu link's group: the short label just before the branch it sits in (“Care” above “Practice
          // members”). Read from the page, never guessed — the model put Practice members under “Overview”, the
          // group whose items come before “Care” in the menu's text.
          const groupOf = (a: Element): string => {
            const menu = a.closest('nav, aside, [role=navigation]');
            if (!menu) return '';
            for (let el: Element | null = a; el && el !== menu; el = el.parentElement) {
              const prev = el.previousElementSibling;
              if (!prev || prev.querySelector('a[href]') || prev.matches('a[href]')) continue;
              const t = words(prev);
              if (t.length >= 2 && t.length <= 40 && /\p{L}/u.test(t)) return t;
            }
            return '';
          };
          return Array.from(document.querySelectorAll('a[href]'))
            .slice(0, 1500)
            .map((a) => {
              const text = (words(a) || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
              const inMenu = !!a.closest('nav, aside, [role=navigation]');
              const group = inMenu ? groupOf(a) : '';
              // Its name without the count badge glued to it (“Practice members87”): its aria-label, else its words.
              const name = (a.getAttribute('aria-label') || text).replace(/(?<=\p{L})\s*\d+$/u, '').trim();
              return { href: (a as HTMLAnchorElement).href, text, ...(inMenu && name ? { menu: group && group !== name ? `${group} › ${name}` : name } : {}) };
            });
        },
      })
      .catch(() => []);
    const links = (res[0]?.result ?? []) as { href: string; text: string; menu?: string }[];
    let added = 0;
    for (const l of links) {
      const url = normalizeUrl(l.href, pageUrl);
      if (!url || !sameSite(url, this.state.host) || isLogoutUrl(url)) continue;
      if (l.menu && !this.menuPaths.has(url)) this.menuPaths.set(url, l.menu);
      if (this.enqueue({ url, from: { url: pageUrl, title: pageTitle, via: l.text ? `link “${l.text}”` : `link to ${pathOf(url)}` } })) added++;
    }
    if (added) this.log(`Found ${added} new link${added === 1 ? '' : 's'}.`);
  }

  /** Queues an address not seen before, and of a kind of page not read yet. */
  private enqueue(t: Target): boolean {
    // A file (a PDF report, an export) is not a page: opening it as the next page left a PDF viewer in the tab.
    if (isFileUrl(t.url)) return false;
    if (this.seenUrls.has(t.url)) return false;
    this.seenUrls.add(t.url);
    if (this.templates.has(templateOf(t.url)) || this.queue.some((q) => templateOf(q.url) === templateOf(t.url))) return false;
    this.queue.push(t);
    this.set({ queued: this.queue.length });
    return true;
  }

  /**
   * A form's fields, top to bottom, every one filled where it is: text gets a test value, a dropdown is opened, its
   * choices read and a real one chosen, a date gets a test date (typed, or picked in its calendar), and — in a pop-up
   * form — a tick box is ticked, a switch switched on and each group of radio buttons given a choice. `readOnly` fields
   * (a list's search and filters) are read, never filled (see visit()). `popup`: the title of the pop-up being filled
   * ('' or undefined: the page) — a pop-up that a field opens over it is read and closed before the next field, so
   * nothing is typed into a form something else covers.
   */
  private async fillForms(snap: PageSnapshot, capture: PageCapture, only?: (e: ElementInfo) => boolean, readOnly?: (e: ElementInfo) => boolean, popup?: string, values?: Map<number, string>) {
    let filled = 0;
    let dropdowns = 0;
    const radioGroups = new Set<string>();
    // The pop-up's tab showing now: each field of its map says which tab it is on.
    const tabNow = popup ? snap.elements.find((e) => e.role === 'tab' && e.selected && (!e.inDialog || popup.includes(e.inDialog) || e.inDialog.includes(popup)))?.name.trim() || undefined : undefined;
    const formNow = popup ? this.formOf(popup, capture) : '';
    for (const el of snap.elements) {
      if (filled >= this.lim.fields || this.stopping) break;
      if (only && !only(el)) continue;
      const fill = !readOnly?.(el) && !el.disabled && !el.readonly;
      const label = el.label || el.name || el.placeholder || el.role;
      const required = `${el.required ? ' (required)' : ''}${el.hint ? ` (help: ${el.hint})` : ''}`;
      // What the field takes, as it shows it (an example, a date pattern, coordinates) — kept for the form's rule.
      const format = fieldFormat(el);
      if (format) this.noteFormat(popup, capture, label, format, !!el.required);
      // A field the form marks required (*): its rule lists it, whatever a save shows later.
      // The form's map: every field of a pop-up form, as it shows (its choices are added when the dropdown is read).
      if (formNow && (!NOT_A_FIELD.has(el.role) || !!el.picks) && !madeUpId(fieldName(label)))
        noteField(this.formFields, formNow, { name: label, kind: fieldKind(el, !!el.options?.length), required: !!el.required || /\*\s*$/.test(label), ...(el.options?.length ? { options: el.options } : {}), ...(format ? { format } : {}), ...(tabNow ? { tab: tabNow } : {}) }, this.recordWords);
      // (Its label's own “*” counts: OctansCare's “First Name *” has no required attribute.)
      if ((el.required || /\*\s*$/.test(label)) && (popup || capture.url)) this.noteRequired(this.formOf(popup, capture), label, 'marked required (*)', true);
      let acted = false;
      // Tick boxes, switches and radio buttons: only in a pop-up form (on a page they often save at once — settings,
      // a list's row selection), and not a table's “select all”.
      if (el.role === 'checkbox' || el.role === 'switch' || el.role === 'radio') {
        if (fill && (popup !== undefined || this.full) && !rowOf(el) && !/select all/i.test(label)) {
          const group = `${el.context ?? ''}`;
          const tick = el.role === 'radio' ? !radioGroups.has(group) && !snap.elements.some((r) => r.role === 'radio' && r.checked && `${r.context ?? ''}` === group) : !el.checked;
          if (el.role === 'radio') radioGroups.add(group);
          if (tick) {
            await this.gate();
            this.set({ doing: `${el.role === 'radio' ? 'Choosing' : 'Ticking'} “${label}”` });
            const ok = await this.browser.send({ kind: 'click', id: el.id, highlight: this.o.config.settings.highlightActions }).then(() => true).catch(() => false);
            // On a page (a test site's settings): what switching it does, then switched back as it was.
            let after = '';
            if (ok && popup === undefined && el.role !== 'radio') {
              const settled = await this.browser.send({ kind: 'settle', quietMs: 500, timeoutMs: 4000 }).catch(() => null);
              after = (settled?.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 200).slice(0, 3).join(' | ');
              await this.browser.send({ kind: 'click', id: el.id, highlight: false }).catch(() => undefined);
              await sleep(400, this.abort.signal);
            }
            capture.fields.push(`${el.role} “${label}”${required} — ${ok ? (el.role === 'radio' ? 'test choice made' : popup === undefined ? `switched as a test${after ? ` (it showed: ${after})` : ''}, then back` : 'ticked as a test') : 'could not be ticked'}`);
            if (ok) (filled++, (acted = true));
          } else capture.fields.push(`${el.role} “${label}”${required}${el.checked ? ' — on' : ''}`);
        } else capture.fields.push(`${el.role} “${label}”${required}${el.checked ? ' — on' : ''}`);
        if (acted) await this.closeStray(popup, capture, `“${label}”`);
        continue;
      }
      // Dates: typed the way the field shows it (“DD/MM/YYYY”), or picked in the calendar it opens.
      if (isDateField(el)) {
        if (!fill || (el.value && el.value.trim())) {
          capture.fields.push(`date “${label}”${el.placeholder ? ` (${el.placeholder})` : ''}${required}${el.value ? ` — shows ${el.value}` : ''}`);
          continue;
        }
        await this.gate();
        const set = await this.fillDate(el).catch(() => '');
        capture.fields.push(`date “${label}”${el.placeholder ? ` (${el.placeholder})` : ''}${required} — ${set ? `test date set: ${set}` : 'could not set a date'}`);
        filled++;
        await this.closeStray(popup, capture, `“${label}”`);
        continue;
      }
      // Times (a booking's start and end): typed as 10:30, or picked in the list the field opens. A list-like time
      // field (a select, a searchable one) goes on below, where one of its choices is chosen.
      if (isTimeField(el) && !el.picks && el.tag !== 'select' && !el.options?.length) {
        if (!fill || (el.value && el.value.trim())) {
          capture.fields.push(`time “${label}”${el.placeholder ? ` (${el.placeholder})` : ''}${required}${el.value ? ` — shows ${el.value}` : ''}`);
          continue;
        }
        await this.gate();
        const set = await this.fillTime(el).catch(() => '');
        capture.fields.push(`time “${label}”${el.placeholder ? ` (${el.placeholder})` : ''}${required} — ${set ? `test time set: ${set}` : 'could not set a time'}`);
        filled++;
        await this.closeStray(popup, capture, `“${label}”`);
        continue;
      }
      const value = fill ? (values?.get(el.id) ?? dummyFor(el, this.s)) : null;
      if (value === null) {
        let options = el.options ?? [];
        if (!options.length && isDropdown(el) && dropdowns < this.lim.dropdowns && !this.stopping) {
          dropdowns++;
          options = await this.optionsOf(el).catch(() => []);
        }
        let chosen = '';
        let failed = '';
        // A form's dropdown: a real choice is chosen (not in a list's filter).
        if (fill && options.length && (isDropdown(el) || el.role === 'combobox' || el.tag === 'select')) {
          // Another than the one it shows, so choosing is seen to work (“Prefer not to say” → “Male”).
          const pick = options.find((o) => !PLACEHOLDER_CHOICE.test(o.trim()) && o.trim() !== (el.value ?? '').trim()) ?? (hasChoice(el) ? '' : undefined);
          if (pick) {
            await this.gate();
            this.set({ doing: `Choosing “${pick}” in “${label}”` });
            // A select that ignores a script (drawn without ARIA): chosen with real clicks instead.
            const choose = (id: number) =>
              this.browser.send({ kind: 'select', id, option: pick, highlight: this.o.config.settings.highlightActions }).then(
                (r) => r.selected || pick,
                async (err) => (await this.browser.realSelect(id, pick).catch(() => null)) ?? Promise.reject(err),
              );
            chosen = await choose(el.id).catch(async (err) => {
              const id = await this.idFor(el).catch(() => null);
              if (id !== null && id !== el.id) return choose(id).catch((e2) => ((failed = e2 instanceof Error ? e2.message : String(e2)), ''));
              failed = err instanceof Error ? err.message : String(err);
              return '';
            });
            if (chosen) (filled++, (acted = true));
          }
        }
        if (formNow && options.length && !madeUpId(fieldName(label))) noteField(this.formFields, formNow, { name: label, kind: 'dropdown', required: !!el.required || /\*\s*$/.test(label), options: options.filter((o) => !PLACEHOLDER_CHOICE.test(o.trim())), ...(tabNow ? { tab: tabNow } : {}) }, this.recordWords);
        if (['combobox', 'select'].includes(el.role) || el.type === 'date' || options.length)
          capture.fields.push(`${el.role === 'textbox' || el.role === 'button' ? (options.length ? 'dropdown' : el.role) : el.role} “${label}”${options.length ? ` options: ${options.slice(0, 25).join(', ')}${options.length > 25 ? ` (+${options.length - 25} more)` : ''}` : ''}${required}${chosen ? ` — test value chosen: ${chosen}` : failed ? ` — could not choose one (${failed.slice(0, 120)})` : ''}`);
        if (acted) await this.closeStray(popup, capture, `“${label}”`);
        continue;
      }
      await this.gate();
      try {
        this.set({ doing: `Typing a test value into “${label}”` });
        await this.browser.send({ kind: 'type', id: el.id, text: value, clear: false, highlight: this.o.config.settings.highlightActions });
        this.typed.add(value.trim());
        const asks = [el.placeholder && `placeholder “${el.placeholder}”`, el.hint && `help “${el.hint}”`].filter(Boolean).join('; ');
        // The plain “Test” refused (“Use latitude,longitude, e.g. …” under OctansCare's Location): what the field
        // says is kept — the form's format — and its own example is typed in place of the word.
        let refused = '';
        let typed = value;
        if (value === this.s.text) {
          await sleep(300, this.abort.signal);
          const after = (await this.read().catch(() => null))?.elements.find((e) => e.id === el.id);
          if (after?.invalid || (after?.hint && after.hint !== el.hint)) {
            refused = after.hint || 'marked wrong';
            const example = exampleIn(after.hint ?? '') ?? sampleValue(el.placeholder ?? '');
            if (example) {
              await this.browser.send({ kind: 'type', id: el.id, text: example, clear: true, highlight: false }).catch(() => undefined);
              typed = example;
            }
            this.noteFormat(popup, capture, label, `${format ? `${format}; ` : ''}a word such as “${value}” is refused: “${refused}”`, !!el.required);
          }
        }
        capture.fields.push(
          `${el.type === 'password' ? 'password' : el.role} “${label}”${required}${asks ? ` (${asks})` : ''} — test value typed: ${el.type === 'password' ? '••••' : typed}${refused ? ` (it refused “${value}”: ${refused})` : ''}`,
        );
        filled++;
        await this.closeStray(popup, capture, `“${label}”`);
      } catch {
        capture.fields.push(`${el.role} “${label}” (could not type into it)`);
      }
    }
    // Fields a choice brought out (“Which half of the day” once “Half leave” is chosen): filled too — once.
    if (popup !== undefined && filled && !this.fillingShown && !this.stopping) {
      const key = (e: ElementInfo) => `${e.role}|${labelOf(e)}`;
      const had = new Set(snap.elements.map(key));
      const now = await this.read().catch(() => null);
      const shown = (now?.elements ?? []).filter((e) => !had.has(key(e)) && (!only || only(e)) && (!CLICKABLE.has(e.role) || !!e.picks || e.role === 'switch'));
      if (now && shown.length) {
        this.fillingShown = true;
        const ids = new Set(shown.map((e) => e.id));
        try {
          await this.fillForms(now, capture, (e) => ids.has(e.id), readOnly, popup, values);
        } finally {
          this.fillingShown = false;
        }
      }
    }
  }

  /** Filling the fields a choice brought out (one pass, not again from there). */
  private fillingShown = false;

  /**
   * A pop-up a field opened on top of the form being filled (a search drawer, a confirm) — or, filling the page, any
   * pop-up: read, noted, and closed (its ×, Close, or Escape), so the next field is filled in the form, not under it.
   */
  private async closeStray(popup: string | undefined, capture: PageCapture, after: string) {
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 150 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    if (!dialogs.length) return;
    const top = dialogs.find((d) => d.onTop) ?? dialogs[dialogs.length - 1];
    if (popup && top.title === popup) return;
    if (popup === '' || popup === undefined ? false : !dialogs.some((d) => d.title === popup)) return; // the form itself closed: nothing to do here
    capture.dialogs.push(`${after} opens the pop-up “${top.title || 'untitled'}” on top of the form: ${(top.fullText ?? top.text ?? '').replace(/\s+/g, ' ').slice(0, 400)}`);
    this.set({ doing: `Closing “${top.title || 'a pop-up'}” that opened over the form` });
    if (top.close) await this.browser.send({ kind: 'click', id: top.close.id, highlight: false }).catch(() => undefined);
    else await this.browser.send({ kind: 'key', key: 'Escape' }).catch(() => undefined);
    await sleep(350, this.abort.signal);
  }

  /**
   * A test date in a date field: typed in the field's own format (its placeholder, or a native date input's), and —
   * when typing leaves it empty (a field that only takes picks) — picked in the calendar it opens: a day, and for a
   * range two days. A birth date gets a date long past; others today's month. Returns what the field shows after.
   */
  /**
   * A test time in a time field: typed (10:30, an end 11:00) — and when typing leaves it empty (a field that only
   * takes picks), the list of times it opens is read and one chosen (that time, else the first one offered).
   */
  /** The time field filled last: a second one under the same label is the end of a window. */
  private lastTime: { label: string; id: number; second: boolean } | null = null;

  private async fillTime(el: ElementInfo): Promise<string> {
    const label = el.label || el.name || el.placeholder || 'time';
    // Two times under one label (“Appointment window”: from – to): the second is the end, after the first.
    const second = !!this.lastTime && this.lastTime.label === label && this.lastTime.id !== el.id && !this.lastTime.second;
    this.lastTime = { label, id: el.id, second };
    const want = timeFor(el, second);
    this.set({ doing: `Setting a test time in “${label}”` });
    await this.browser.send({ kind: 'type', id: el.id, text: want, clear: true, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    await this.browser.send({ kind: 'key', key: 'Tab', id: el.id }).catch(() => undefined);
    await sleep(250, this.abort.signal);
    let shown = (await this.browser.send({ kind: 'fieldText', id: el.id }).catch(() => ({ value: '' }))).value.trim();
    if (shown) return shown;
    await this.browser.send({ kind: 'click', id: el.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    await sleep(400, this.abort.signal);
    const list = await this.read().catch(() => null);
    const times = (list?.elements ?? []).filter(
      (e) => e.id !== el.id && !e.disabled && ['option', 'button', 'gridcell', 'clickable', 'menuitem', 'listitem'].includes(e.role) && /^\s*\d{1,2}[:.]\d{2}\b/.test(e.name),
    );
    const hm = want.slice(0, 5);
    const pick = times.find((e) => e.name.trim().startsWith(hm) || e.name.trim().startsWith(hm.replace(/^0/, ''))) ?? times[0];
    if (pick) {
      await this.browser.send({ kind: 'click', id: pick.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      await sleep(300, this.abort.signal);
    }
    await this.browser.send({ kind: 'key', key: 'Tab', id: el.id }).catch(() => undefined);
    shown = (await this.browser.send({ kind: 'fieldText', id: el.id }).catch(() => ({ value: '' }))).value.trim();
    return shown;
  }

  private async fillDate(el: ElementInfo, shift = 0): Promise<string> {
    const label = el.label || el.name || el.placeholder || 'date';
    const range = isDateRange(el);
    const birth = /birth|dob|born/i.test(`${el.name} ${el.label ?? ''}`);
    const now = new Date();
    const day = (offset: number) => new Date(birth ? 1990 : now.getFullYear(), birth ? 4 : now.getMonth(), 15 + offset);
    this.set({ doing: `Setting a test date in “${label}”` });
    const text = range ? `${formatDate(day(shift), el)} – ${formatDate(day(shift + 5), el)}` : formatDate(day(shift), el);
    await this.browser.send({ kind: 'type', id: el.id, text, clear: true, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    await this.browser.send({ kind: 'key', key: 'Tab', id: el.id }).catch(() => undefined);
    await sleep(250, this.abort.signal);
    let shown = (await this.browser.send({ kind: 'fieldText', id: el.id }).catch(() => ({ value: '' }))).value.trim();
    if (shown) return shown;
    // Only picked in its calendar: opened, and a day (two for a range) clicked.
    await this.browser.send({ kind: 'click', id: el.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    await sleep(400, this.abort.signal);
    for (const d of (range ? [shift, shift + 5] : [shift]).map((o) => String(day(o).getDate()))) {
      const cal = await this.read().catch(() => null);
      const cell = cal?.elements.find((e) => (e.role === 'button' || e.role === 'gridcell' || e.role === 'clickable') && !e.disabled && (e.name.trim() === d || new RegExp(`(^|\\D)${d}(\\D|$)`).test(e.name) && /\d{4}|january|february|march|april|may|june|july|august|september|october|november|december/i.test(e.name)));
      if (!cell) break;
      await this.browser.send({ kind: 'click', id: cell.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      await sleep(300, this.abort.signal);
    }
    await this.browser.send({ kind: 'key', key: 'Tab', id: el.id }).catch(() => undefined);
    shown = (await this.browser.send({ kind: 'fieldText', id: el.id }).catch(() => ({ value: '' }))).value.trim();
    return shown;
  }

  /**
   * Clicks the page's controls one by one (not links — those are visited), to learn what each does. Icons count too,
   * named or not; the first row of a table or grid is tried (its icons — edit, view, delete — act the same on every
   * row), and the page's own content goes before the menus and toolbars every page shares.
   */
  private async tryClicks(snap: PageSnapshot, capture: PageCapture, pageUrl: string) {
    const labels = new Set<string>();
    // A table's rows by the controls they have: one row of each kind is tried — the first row, and on a test site also
    // a row with other buttons (an inactive record's “Activate”, a row with “Add NHI”).
    const rowKinds = new Map<number, string>();
    for (const e of snap.elements) {
      const r = rowOf(e);
      if (r && CLICKABLE.has(e.role)) rowKinds.set(r, `${rowKinds.get(r) ?? ''}|${rowKindOf(labelOf(e), e.context ?? '')}`);
      // The records the list shows, by their words: a pop-up titled with them is one record's, not a form of its own.
      const row = r ? e.context?.match(/“([^”]*)”/)?.[1] : undefined;
      if (row && this.recordWords.size < 5000) for (const w of rowWords(row)) this.recordWords.add(w);
    }
    const firstOfKind = new Map<string, number>();
    for (const [r, kind] of [...rowKinds].sort((a, b) => a[0] - b[0])) if (!firstOfKind.has(kind)) firstOfKind.set(kind, r);
    const candidates = snap.elements
      .filter((e) => {
        if (!CLICKABLE.has(e.role) || e.disabled) return false;
        if (e.role === 'link' && e.href && e.href !== '#' && !e.href.startsWith('#')) return false; // visited as a page
        const row = rowOf(e);
        // One row of a table shows what every row of its kind does.
        if (row > 1 && !(this.full && firstOfKind.get(rowKinds.get(row) ?? '') === row)) return false;
        const label = labelOf(e);
        const key = `${label.toLowerCase()}${row > 1 ? `|row kind ${rowKinds.get(row)}` : ''}`;
        if (!label || label.length > 70 || labels.has(key)) return false;
        labels.add(key);
        return true;
      })
      // A table's first row (its icons) first, then the rest of the page in order.
      .sort((a, b) => +(rowOf(b) === 1) - +(rowOf(a) === 1));
    // Which controls every page has (a header's buttons, a sidebar's): counted per page.
    this.pagesWithControls++;
    for (const l of labels) this.labelPages.set(l, (this.labelPages.get(l) ?? 0) + 1);
    // The first page's controls: the site's frame (header, menu) is there too — a list page's “Add” is not.
    if (!this.firstLabels.size) for (const l of labels) this.firstLabels.add(l);
    const series = itemSeries(candidates.filter((e) => !rowOf(e)).map(labelOf));
    let clicks = 0;
    for (const el of candidates) {
      if (clicks >= this.lim.clicks || this.stopping || this.timeUp()) {
        if (clicks >= this.lim.clicks) for (const rest of candidates.slice(candidates.indexOf(el))) this.leftAlone(`over the ${this.lim.clicks} clicks of one page (Crawler settings → Clicks per page)`, labelOf(rest));
        break;
      }
      this.cov.seen++;
      await this.gate();
      const label = labelOf(el);
      // A run of the same control told apart only by a time, date or number (a calendar's “Book 12:00 in …”, “Book
      // 12:15 in …”, a list of days): one of them is tried — the rest do the same.
      // Or one of a run of the same control for each item (“View details for Backpack”, “… for Bike Light”, five or
      // more): the first is tried — six product links each cost a page load and a way back.
      const kind = sameKindOf(label) ?? (series.get(label) ? `series ${series.get(label)}` : null);
      if (kind) {
        const first = this.clickedKinds.get(`${capture.template}|${kind}`);
        if (first) {
          capture.clicks.push(`“${label}”: like “${first}” (one of a series — not tried again)`);
          this.cov.known++;
          continue;
        }
        this.clickedKinds.set(`${capture.template}|${kind}`, label);
      }
      // A menu, a sidebar item, a toolbar button: what it does was learned on the first page that has it. A row's
      // icon or a page's own button is tried on every kind of page — the same name does other things there.
      const key = `${capture.template}|${label.toLowerCase()}`;
      const shared = `*${label.toLowerCase()}`;
      // Taken from another page only for the site's frame (on most pages), or one left alone by its name: a page's own
      // “Add” does other things on each page (OrangeHRM: Employee List's “Add” was written up as the users page's).
      // The frame is the same name in the same place (a header's, a sidebar's): “Add” on three list pages of five
      // counted as site-wide, though each page's “Add” opens another form.
      const elsewhere = rowOf(el) ? undefined : this.clickedNames.get(shared);
      const frame =
        this.siteWide(label) &&
        (this.labelPages.get(label.toLowerCase()) ?? 0) >= 3 &&
        this.firstLabels.has(label.toLowerCase()) &&
        (this.sharedWhere.get(label.toLowerCase()) ?? el.context ?? '') === (el.context ?? '');
      const known =
        (rowOf(el) ? undefined : frame ? (elsewhere ?? this.anyOutcome.get(label.toLowerCase())) : elsewhere?.endsWith('not clicked') ? elsewhere : undefined) ?? this.clickedNames.get(key);
      if (known) {
        capture.clicks.push(`“${label}”: ${known} (seen on another page)`);
        this.cov.known++;
        continue;
      }
      // Another tab of the same page (“?tab=insight” after “?tab=overview”): its header's buttons (Edit tags, Edit
      // practice member) and its row of tabs were tried on the first tab — not again on every one.
      const sibling = `${pageOfScreen(pageUrl)}|${label.toLowerCase()}|${el.role}|${el.context ?? ''}`;
      const onSibling = this.siblingClicks.get(sibling);
      if (onSibling && onSibling.template !== capture.template) {
        capture.clicks.push(`“${label}”: ${onSibling.outcome} (the same on the other tabs of this page)`);
        this.cov.known++;
        continue;
      }
      // A list's “Reset” beside its “Search” (in the same place) only empties the filters: clicked like the search.
      const filterReset = /^\s*(reset|clear)( (filters?|search|all))?\s*$/i.test(label) && snap.elements.some((e) => e.id !== el.id && e.role === 'button' && /^\s*(search|filter|find|apply( filters?)?)\s*$/i.test(labelOf(e)) && (e.context ?? '') === (el.context ?? ''));
      const why = filterReset ? null : this.dangerHere(el, capture.title);
      // On a test site, or what it never does: left, and said — nobody is asked.
      if (why && (this.full || fullAccessDanger(el, this.s.protectedNames ?? [], capture.title))) {
        capture.clicks.push(`“${label}”: ${why} — not clicked`);
        this.clickedNames.set(key, `${why} — not clicked`);
        this.leftAlone(why, label);
        continue;
      }
      if (why) {
        if (this.skipAll.has(why)) {
          this.leftAlone(`${why} (you said skip these)`, label);
          capture.clicks.push(`“${label}”: ${why} — not clicked (you said skip these)`);
          continue;
        }
        // Running on its own: never clicked, never asked about.
        const answer = this.s.unattended ? 'skip' : await this.ask({ kind: 'approval', name: label, why, page: capture.title || pathOf(pageUrl) });
        if (answer === 'skip-all') this.skipAll.add(why);
        if (answer !== 'allow') {
          capture.clicks.push(`“${label}”: ${why} — not clicked (needs the user's OK)`);
          this.leftAlone(`${why} — needs your OK${this.s.unattended ? ' (running on its own)' : ''}`, label);
          this.clickedNames.set(key, `${why} — not clicked`);
          if (!rowOf(el)) this.clickedNames.set(shared, `${why} — not clicked`);
          continue;
        }
      }
      clicks++;
      this.cov.clicked++;
      const outcome = await this.clickAndSee(el, capture, pageUrl).catch((err) => `could not click it (${err instanceof Error ? err.message : String(err)})`);
      capture.clicks.push(`“${label}”: ${outcome}`);
      this.notePageButton(capture, el, outcome);
      if (!this.siblingClicks.has(sibling)) this.siblingClicks.set(sibling, { template: capture.template, outcome });
      if (!rowOf(el) && sharedOutcome(outcome)) this.clickedNames.set(shared, outcome);
      if (!rowOf(el)) this.anyOutcome.set(label.toLowerCase(), outcome);
      if (!rowOf(el) && !this.sharedWhere.has(label.toLowerCase())) this.sharedWhere.set(label.toLowerCase(), el.context ?? '');
      this.clickedNames.set(key, outcome);
      if (this.abort.signal.aborted) return;
    }
  }

  /** One click and what it did; puts the page back as it was (back to its address, pop-up closed). */
  private async clickAndSee(el: ElementInfo, capture: PageCapture, pageUrl: string, depth = 0): Promise<string> {
    this.set({ doing: `Clicking “${labelOf(el)}”` });
    const before = await this.browser.currentTab();
    const watcher = await this.browser.watchNewTabs();
    let res: Partial<ClickResult> = {};
    try {
      // Nothing on the page behind a drawer or pop-up still open: it is closed first (the page opened again when it
      // won't close). One that is part of the page (still there after the page opened again) is left as it is.
      await this.closeLeftOpen(pageUrl);
      let id = await this.idFor(el);
      if (id === null) {
        // An earlier click left the page showing something else (another tab, a filtered list): opened again, as it was.
        await this.browser.navigate(pageUrl, this.abort.signal);
        await this.waitForContent();
        id = await this.idFor(el);
        // A part of the page that comes late (a widget filled from the server): looked for a few seconds more.
        for (let i = 0; id === null && i < 5 && !this.abort.signal.aborted; i++) {
          await sleep(1000, this.abort.signal);
          id = await this.idFor(el);
        }
      }
      if (id === null) return 'gone from the page';
      try {
        res = await this.browser.send({ kind: 'click', id, highlight: this.o.config.settings.highlightActions });
      } catch (err) {
        if (!(err instanceof PageError && err.code === 'navigating')) throw err;
      }
      const settled = await this.browser.settleAfterAction(before.url ?? pageUrl, this.abort.signal);
      this.noteApi(capture, settled.api ?? [], `clicking “${labelOf(el)}”`);
      const opened = watcher.opened();
      if (opened) return await this.newTab(opened, el.name);
      if (res.opensNewTab) {
        const url = normalizeUrl(res.opensNewTab, pageUrl);
        if (url && sameSite(url, this.state.host)) {
          this.enqueue({ url, from: { url: pageUrl, title: capture.title, via: `“${el.name}”` } });
          return `opens ${pathOf(url)} in a new tab`;
        }
        if (url) this.addOtherSite({ host: hostOf(url), url, tabId: null });
        return `opens another site in a new tab (${url ? hostOf(url) : 'unknown'})`;
      }
      if (settled.navigated) {
        const url = normalizeUrl(settled.url) ?? settled.url;
        let outcome: string;
        if (!sameSite(url, this.state.host)) outcome = `goes to another site (${hostOf(url)}) — not followed`;
        else if (isLoginUrl(url)) outcome = 'goes to the sign-in page (signs out)';
        else {
          this.enqueue({ url, from: { url: pageUrl, title: capture.title, via: `“${el.name}”` } });
          outcome = `opens the page ${pathOf(url)}${settled.title ? ` (“${settled.title}”)` : ''}`;
        }
        if (isLoginUrl(url)) {
          await this.waitForLogin(url, false);
        }
        await this.browser.navigate(pageUrl, this.abort.signal);
        // Back on the page, its parts that load after it (a dashboard's widgets) are waited for: tried at once, the
        // next control wasn't there yet and was written up as “gone from the page” (OrangeHRM's Quick Launch).
        await this.waitForContent();
        return outcome;
      }
      // A pop-up?
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 250 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const top = dialogs.find((d) => d.onTop) ?? dialogs[dialogs.length - 1];
      if (top) {
        // The same form, opened by another button (Add NHI, Edit — one “Edit practice member” form): read and filled
        // once; here only noted, and closed.
        // By its title and first fields only: filling a form adds fields to it (ACC chosen → its ACC fields), and
        // the same form opened again then looked like another one — and was filled again, a minute each time.
        // Its fields' names without a framework's made-up ids (Mantine's “mantine-ul5hxrzr8”, new each time it opens): with
        // them, each member's “Edit practice member” looked like another form and was filled again — row after row.
        const formKey = `${top.title}|${(top.form ?? []).map((l) => l.split(' — ')[0].replace(/^-\s*/, '').trim()).filter((l) => !madeUpId(l)).slice(0, 4).join(',')}`;
        if (top.title && top.form?.length && this.filledPopups.has(formKey)) {
          await this.closePopup(top, pageUrl);
          return `opens the pop-up “${top.title}” (the same form as before — its fields are described there)`;
        }
        if (top.title && top.form?.length) this.filledPopups.add(formKey);
        capture.dialogs.push(dialogLine(top));
        // Its whole form, scrolled through in view (fields below the fold too); then filled with test values to see
        // what it asks — never submitted.
        const scrolled = await this.scrollThrough(true);
        if (scrolled.lines.length) capture.dialogs.push(`“${top.title || 'Pop-up'}” — all of it, scrolled: ${scrolled.lines.join(' | ').slice(0, 2500)}`);
        const inside = await this.read().catch(() => null);
        const behind = new Set(capture.controls);
        // Its fields: what the page did not have before it opened (a drawer's fields carry no title of it).
        // The pop-up's own fields — not the page's search and filter boxes behind it (see visit()).
        // When the page marks its pop-ups (a dialog, a drawer), only what is inside this one is touched — never a
        // row's checkbox or a filter of the page behind it (a Stations table's rows were ticked behind its Edit drawer).
        const marked = !!inside?.elements.some((e) => e.inDialog);
        const ownField = marked
          ? (e: ElementInfo) => !!e.inDialog && (!top.title || e.inDialog === top.title)
          : (e: ElementInfo) => !!e.inBlockingPopup || (!!top.title && !!e.context?.includes(top.title)) || (!isListFilter(e) && !rowOf(e) && (!this.pageIds.has(e.id) || (!top.title && !behind.has(controlLine(e)))));
        // On a test site (the user turned this on): saved empty first — what it says then is what it requires.
        const saving = this.s.trySaving || this.full;
        if (saving && inside && depth === 0 && (await this.tryEmptySave(top, inside, capture))) {
          return `opens the pop-up “${top.title || 'untitled'}”; it saves even when empty`;
        }
        if (inside) await this.fillForms(inside, capture, ownField, undefined, top.title || UNTITLED);
        // Opened again — and filled again — to try its next button, when one closed it (a save, a “Search NHI” that
        // opened another drawer and took this one away).
        const reopen: Reopen = (fill = false) => this.reopenFrom(el, pageUrl, top, ownField, capture, fill);
        this.exploring.add(top.title);
        // The pop-up's own tabs (Profile · Tags · Insurance…): each opened and read, its fields filled and its buttons
        // tried; then the buttons of the tab it opened on. “Search NHI” (a drawer of its own) and the Insurance tab's
        // “Save & Add More” were never clicked.
        if (inside) await this.popupTabs(top, inside, ownField, capture, pageUrl, reopen, depth);
        if (inside) await this.popupButtons(top, inside, ownField, capture, pageUrl, reopen, depth);
        this.exploring.delete(top.title);
        if (this.full) {
          await this.closeLeftOpen(pageUrl);
          return `opens the pop-up “${top.title || 'untitled'}”${top.form?.length ? ` with fields: ${top.form.slice(0, 10).join('; ')}` : ''} — what each of its buttons does is written with it`;
        }
        const fresh = saving && inside && depth === 0 ? await this.ensureOpen(top, reopen) : null;
        const saved = fresh ? await this.trySave(fresh.top, fresh.inside, capture) : null;
        if (saved) capture.dialogs.push(saved);
        if (saved?.includes('it closed')) return `opens the pop-up “${top.title || 'untitled'}”; saving it with test values worked`;
        await this.closePopup(top, pageUrl);
        return `opens the pop-up “${top.title || 'untitled'}”${top.form?.length ? ` with fields: ${top.form.slice(0, 10).join('; ')}` : ''}`;
      }
      if (res.menu?.length) {
        const items = res.menu.map((m) => m.name).filter(Boolean);
        if (depth < this.lim.depth) await this.tryMenu(el, res.menu, capture, pageUrl);
        await this.browser.send({ kind: 'key', key: 'Escape' }).catch(() => undefined);
        return `opens a menu: ${items.slice(0, 15).map((i) => `“${i}”`).join(', ')}`;
      }
      // Something else changed on the page: a new screen without an address of its own (a tab, a view)? Not a
      // sidebar folding, nor the next week or page of the same list — and a screen seen before is not new.
      const label = labelOf(el);
      const after = await this.read().catch(() => null);
      if (after && (!isSameScreen(label, this.s.sameScreenWords) || (this.full && /\b(more|expand|show|view all|see all|details)\b/i.test(label))) && differs(after, capture)) {
        const sig = screenSignature(after);
        if (this.screens.has(sig)) return `shows the “${after.headings[0] ?? label}” screen`;
        this.screens.add(sig);
        if (depth === 0 && (await this.roomForPage())) {
          const screen = this.captureOf(after, pageUrl, { url: pageUrl, title: capture.title, via: `“${label}”` }, pageUrl);
          screen.title = `${capture.title || pathOf(pageUrl)} › ${label}`;
          this.recordPage(screen);
          this.addCapture(screen);
        }
        return `shows a new screen: ${after.headings.slice(0, 4).join(', ') || 'the content changes'}`;
      }
      if (after && /\b(sidebar|side bar|collapse|expand|fold|unfold|panel|navigation|nav|hamburger)\b/i.test(label)) return `folds or unfolds that part of the page (the same page${differs(after, capture) ? '; what shows changes' : ''})`;
      if (after && isSameScreen(label, this.s.sameScreenWords)) return `changes what the list or calendar shows (${after.headings.slice(0, 2).join(', ') || 'same page'})`;
      const added = settled.effect?.added ?? [];
      return added.length ? `shows: ${added.slice(0, 4).join(' | ')}` : 'no visible change';
    } finally {
      watcher.stop();
    }
  }

  /**
   * A pop-up's other tabs: each clicked, what it shows read (its fields, buttons and text), and its fields filled with
   * test values as the first tab's were — never saved. A tab whose name asks first (delete, send…) is left alone.
   */
  private async popupTabs(top: DialogInfo, inside: PageSnapshot, ownField: (e: ElementInfo) => boolean, capture: PageCapture, pageUrl: string, reopen: Reopen, depth: number) {
    const title = top.title || 'Pop-up';
    const allTabs = inside.elements.filter((e) => e.role === 'tab' && ownField(e) && e.name.trim());
    const tabs = allTabs.filter((e) => !e.selected && !e.disabled).slice(0, this.lim.tabs);
    // Each tab's text without what every tab shows (the pop-up's header, its row of tab names): only its own.
    const run = allTabs.map((t) => t.name.trim()).join(' ');
    const ownText = (text: string) => {
      const flat = text.replace(/\s+/g, ' ').trim();
      const at = run ? flat.indexOf(run) : -1;
      return (at >= 0 ? flat.slice(at + run.length) : flat).trim();
    };
    for (const tab of tabs) {
      if (this.stopping) return;
      this.cov.seen++;
      const why = this.dangerHere(tab, `${top.title} ${top.text ?? ''}`, top.title);
      if (why) {
        capture.clicks.push(`“${title}” › tab “${tab.name}”: ${why} — not clicked`);
        this.leftAlone(why, `${title} › tab ${tab.name}`);
        continue;
      }
      this.cov.clicked++;
      // Back on this pop-up first (a button of the tab before may have closed it, or opened another over it).
      if (!(await this.ensureOpen(top, reopen))) {
        this.leftAlone('the pop-up could not be opened again', `${title} › tab ${tab.name}`);
        continue;
      }
      await this.gate();
      this.set({ doing: `Opening the “${tab.name}” tab of “${title}”` });
      const id = await this.idFor(tab);
      if (id === null) continue;
      const clicked = await this.browser.send({ kind: 'click', id, highlight: this.o.config.settings.highlightActions }).then(() => true).catch(() => false);
      if (!clicked) continue;
      await sleep(500, this.abort.signal);
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const now = dialogs.find((d) => d.onTop) ?? dialogs[dialogs.length - 1];
      // The tab closed the pop-up (or went elsewhere): nothing more to read in it.
      if (!now || (top.title && now.title !== top.title)) return;
      const shown = await this.read().catch(() => null);
      const own = (shown?.elements ?? []).filter(ownField);
      const controls = own
        .filter((e) => e.role !== 'tab' && e.name.trim())
        .slice(0, 80)
        .map((e) => `${e.role} “${e.name.trim()}”`);
      // The tab's own panel, read whole: the pop-up's text comes clipped, mostly its header.
      const panel = await this.tabPanelText().catch(() => '');
      capture.dialogs.push(
        `“${title}” › “${tab.name.trim()}” tab: ${(panel || ownText(now.text || '')).slice(0, 2500) || '(nothing but the pop-up’s own buttons)'}${now.form?.length ? `\n  fields: ${now.form.slice(0, 15).join('; ')}` : ''}${controls.length ? `\n  controls: ${controls.join(', ')}` : ''}`,
      );
      if (shown) await this.fillForms(shown, capture, ownField, undefined, top.title || UNTITLED);
      // The tab's own buttons too (the Insurance tab's “Save & Add More”).
      const onTab = shown ? await this.read().catch(() => shown) : null;
      if (onTab) await this.popupButtons(top, onTab, ownField, capture, pageUrl, reopen, depth, tab.name.trim());
    }
  }

  /** A pop-up's buttons and links (not its fields, tabs or close button) — what popupButtons tries. */
  private popupControls(top: DialogInfo, snap: PageSnapshot, ownField: (e: ElementInfo) => boolean): ElementInfo[] {
    return snap.elements.filter(
      (e) =>
        ownField(e) &&
        CLICKABLE.has(e.role) &&
        e.role !== 'tab' &&
        !e.disabled &&
        !!labelOf(e).trim() &&
        e.id !== top.close?.id &&
        !CLOSE_BUTTON.test(labelOf(e).trim()) &&
        !isDropdown(e) &&
        !e.picks &&
        !isDateField(e) &&
        !isTimeField(e),
    );
  }

  /**
   * Every button of a pop-up (or of one of its tabs), each tried and what it did written down: one that opens another
   * pop-up (“Search NHI”) is explored the same way, deeper; one that closes it (a save, “Save & Add More”) is pressed
   * with the test values in it, and the pop-up opened again for the next. Saves go last. On a test site nothing is held
   * back but a sign-out and the user's own account; elsewhere what deletes, saves or sends is only written down.
   */
  private async popupButtons(top: DialogInfo, inside: PageSnapshot, ownField: (e: ElementInfo) => boolean, capture: PageCapture, pageUrl: string, reopen: Reopen, depth: number, tab?: string) {
    const title = top.title || UNTITLED;
    const form = this.formOf(top.title, capture);
    const tried = this.popupTried.get(title) ?? new Set<string>();
    this.popupTried.set(title, tried);
    const where = `${top.title} ${(top.fullText ?? top.text ?? '').slice(0, 3000)}`;
    const own = this.popupControls(top, inside, ownField);
    const order = [...own.filter((e) => !isSaveButton(e)), ...own.filter(isSaveButton)];
    const series = itemSeries(order.map(labelOf));
    const firstOf = new Map<string, string>();
    for (const b of order) {
      if (this.stopping || this.abort.signal.aborted) return;
      const label = labelOf(b);
      if (tried.has(label.toLowerCase())) continue;
      tried.add(label.toLowerCase());
      const name = `${label}${tab ? ` (${tab} tab)` : ''}`;
      this.cov.seen++;
      // One of a list's items: the first of its kind is tried — the others do the same to their own item.
      const kind = series.get(label);
      if (kind) {
        const first = firstOf.get(kind);
        if (first) {
          this.cov.known++;
          capture.clicks.push(`“${title}” › “${name}”: like “${first}” (the same for each item — not tried again)`);
          continue;
        }
        firstOf.set(kind, label);
      }
      // A link in the pop-up: a page of its own, visited as one.
      if (b.role === 'link' && b.href && !b.href.startsWith('#')) {
        const url = normalizeUrl(b.href, pageUrl);
        if (url && sameSite(url, this.state.host)) this.enqueue({ url, from: { url: pageUrl, title: capture.title, via: `“${title}” › “${label}”` } });
        this.notePopupButton(form, name, `links to ${url ? pathOf(url) : b.href}`);
        this.cov.clicked++;
        continue;
      }
      const why = this.dangerHere(b, where, top.title) ?? (isSaveButton(b) && !this.full && !this.s.trySaving ? 'saves the form (Try saving is off)' : null);
      if (why) {
        this.notePopupButton(form, name, `${why} — not clicked`);
        this.leftAlone(why, `${form} › ${name}`);
        capture.clicks.push(`“${title}” › “${name}”: ${why} — not clicked`);
        continue;
      }
      // A save on a site other than a test one: pressed once, at the end (clickAndSee's trySave).
      if (isSaveButton(b) && !this.full) {
        tried.delete(label.toLowerCase());
        this.cov.seen--;
        continue;
      }
      await this.gate();
      let cur = await this.ensureOpen(top, reopen, tab, isSaveButton(b));
      const find = (c: typeof cur) => c?.inside.elements.find((e) => ownField(e) && labelOf(e) === label && e.role === b.role) ?? null;
      let now = find(cur);
      // One that shows only once the form is filled (“Search NHI” after an NHI, “Unselect “SMS”” after SMS): filled again.
      // Once filling it again showed nothing new in this pop-up, not again: a button gone with the row it was in
      // (“Edit policy” after “Remove”) had the 25-field drawer filled again for every one of them.
      const refillKey = `${title}|${tab ?? ''}`;
      if (!now && cur && !this.refillUseless.has(refillKey)) {
        const again = await reopen(true);
        if (again) {
          if (tab) await this.clickTab(tab);
          cur = { top: again.top, inside: (await this.read().catch(() => again.inside)) ?? again.inside };
          now = find(cur);
          if (!now) this.refillUseless.add(refillKey);
        }
      }
      if (!cur || !now) {
        this.leftAlone(cur ? 'not there when the pop-up was opened again' : 'the pop-up could not be opened again', `${form} › ${name}`);
        continue;
      }
      this.cov.clicked++;
      const outcome = isSaveButton(now) ? await this.saveWith(cur.top, cur.inside, capture, now, reopen, pageUrl) : await this.clickInPopup(now, cur.top, capture, pageUrl, reopen, depth, tab);
      this.notePopupButton(form, name, outcome);
      capture.clicks.push(`“${title}” › “${name}”: ${outcome}`);
    }
  }

  /** A pop-up form pressed through its own save button (Save, “Save & Add More”…) with its test values, and what followed. */
  private async saveWith(top: DialogInfo, inside: PageSnapshot, capture: PageCapture, button: ElementInfo, reopen?: Reopen, pageUrl?: string): Promise<string> {
    const story = await this.trySave(top, inside, capture, button);
    if (!story) return 'not pressed';
    capture.dialogs.push(story);
    let outcome = story.replace(/^Saving “[^”]*”[^:]*: /, '');
    // Refused for what the page has chosen, not the form (“Alex Owner isn't a clinical provider” — the page's
    // Provider): another choice made there, and the form opened, filled and saved again.
    if (reopen && pageUrl && !/saved/.test(outcome.split('. ').pop() ?? '')) {
      const more = await this.saveWithOtherPageChoice(top, capture, button, story, reopen, pageUrl);
      if (more) outcome += `. ${more}`;
    }
    // What it shows after (“Save & Add More”: the same form again, empty).
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 300 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    const again = dialogs.find((d) => d.title === top.title);
    if (/saved/.test(outcome) && again) outcome += ` — then “${top.title}” shows again${(again.form ?? []).every((l) => !/: “/.test(l)) ? ', empty, for the next one' : ''}`;
    return outcome;
  }

  /**
   * A save refused for a value the page itself has chosen (its Provider, its Location) — named in the refusal: up to
   * three other choices made in that page field, the form opened, filled and saved again after each. What it said.
   */
  private async saveWithOtherPageChoice(top: DialogInfo, capture: PageCapture, button: ElementInfo, story: string, reopen: Reopen, pageUrl: string): Promise<string | null> {
    // The page's fields can't be read while the pop-up covers them: closed first (opened again below).
    const said = story.toLowerCase();
    if (!/\b(isn'?t|is not|not a|not an|cannot|can'?t|only)\b/.test(said)) return null;
    await this.closeLeftOpen(pageUrl);
    const snap = await this.read().catch(() => null);
    // What a dropdown shows: its value, or — drawn as a button — its text.
    const showing = (e: ElementInfo) => (e.value?.trim() || (e.role === 'button' ? e.name.trim() : '')).split(/\s+[—–-]\s+|\s·\s/)[0].trim();
    const field = snap?.elements.find((e) => {
      if (popupHas(top, e) || e.disabled || !(isDropdown(e) || e.tag === 'select' || e.picks)) return false;
      const shown = showing(e);
      return shown.length >= 3 && !PLACEHOLDER_CHOICE.test(shown) && said.includes(shown.toLowerCase());
    });
    if (!field) return null;
    const refused = showing(field);
    const name = labelOf(field) || field.label || 'a field of the page';
    const options = (await this.optionsOf(field).catch(() => [] as string[])).filter((o) => !PLACEHOLDER_CHOICE.test(o.trim()) && o.trim() !== refused && !mentionsProtected(o, this.s.protectedNames ?? []));
    // One of each kind (“— Director”, “— Mentor”, “— Intern”): the refusal is about what kind it is, not who.
    const kindOf = (o: string) => o.split(/\s+[—–-]\s+|\s·\s/).slice(1).join(' ').trim().toLowerCase();
    const kinds = new Map<string, string>();
    for (const o of options) if (!kinds.has(kindOf(o)) && kindOf(o) !== kindOf(field.value?.trim() || field.name)) kinds.set(kindOf(o), o);
    const tries: string[] = [];
    for (const option of [...kinds.values()].slice(0, 6)) {
      const id = (await this.idFor(field)) ?? field.id;
      const chose = await this.browser.send({ kind: 'select', id, option, highlight: this.o.config.settings.highlightActions }).catch(() => null);
      if (!chose?.selected) continue;
      await this.browser.send({ kind: 'settle', quietMs: 400, timeoutMs: 4000 }).catch(() => null);
      const open = await reopen(true);
      if (!open) {
        tries.push(`with “${chose.selected}” chosen the form did not open again`);
        break;
      }
      const btn = open.inside.elements.find((e) => popupHas(open.top, e) && e.role === button.role && labelOf(e) === labelOf(button)) ?? button;
      // Saved once already (refused): this is another try, with another choice on the page.
      this.savedForms.delete(this.saveKey(open.top.title, capture, `save|${btn.name.trim().toLowerCase()}`));
      const again = await this.trySave(open.top, open.inside, capture, btn);
      const end = (again ?? '').replace(/^Saving “[^”]*”[^:]*: /, '');
      tries.push(`with “${chose.selected}” chosen in the page's “${name}”: ${end}`);
      if (/it closed — saved|saved — the server took it/.test(end)) break;
      await this.closeLeftOpen(pageUrl);
    }
    if (!tries.length) return `it was refused for “${refused}”, chosen in the page's “${name}” — no other choice there could be made`;
    const line = `It was refused for “${refused}”, chosen in the page's “${name}” (not in the form): ${tries.join('; ')}`;
    capture.dialogs.push(`Saving “${top.title}”: ${line}`);
    return line;
  }

  /** One button of a pop-up clicked, and what it did: another pop-up (explored), a page, a menu, what it shows. */
  private async clickInPopup(b: ElementInfo, top: DialogInfo, capture: PageCapture, pageUrl: string, reopen: Reopen, depth: number, tab?: string): Promise<string> {
    const label = labelOf(b);
    this.set({ doing: `Clicking “${label}” in “${top.title || 'the pop-up'}”` });
    const before = await this.browser.currentTab();
    const watcher = await this.browser.watchNewTabs();
    try {
      let res: Partial<ClickResult> = {};
      try {
        res = await this.browser.send({ kind: 'click', id: b.id, highlight: this.o.config.settings.highlightActions });
      } catch (err) {
        if (!(err instanceof PageError && err.code === 'navigating')) return `could not click it (${err instanceof Error ? err.message : String(err)})`;
      }
      const settled = await this.browser.settleAfterAction(before.url ?? pageUrl, this.abort.signal);
      this.noteApi(capture, settled.api ?? [], `clicking “${label}” in “${top.title || 'a pop-up'}”`);
      const opened = watcher.opened();
      if (opened) return await this.newTab(opened, b.name);
      if (settled.navigated) {
        const url = normalizeUrl(settled.url) ?? settled.url;
        const outcome = sameSite(url, this.state.host) ? `opens the page ${pathOf(url)}` : `goes to another site (${hostOf(url)})`;
        if (sameSite(url, this.state.host) && !isLoginUrl(url)) this.enqueue({ url, from: { url: pageUrl, title: capture.title, via: `“${top.title}” › “${label}”` } });
        await this.browser.navigate(pageUrl, this.abort.signal);
        await this.waitForContent();
        return outcome;
      }
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 400 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const still = dialogs.find((d) => d.title === top.title);
      const front = dialogs.find((d) => d.onTop) ?? dialogs[dialogs.length - 1];
      const shown = (settled.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 300).slice(0, 8);
      // Back to a pop-up being explored already (“Keep editing” on “Discard unsaved changes?”): not a new one.
      if (front && front.title !== top.title && this.exploring.has(front.title)) return `closes this and goes back to “${front.title}”`;
      // Another pop-up over it (or in its place): “Search NHI”'s own drawer.
      if (front && front.title !== top.title && (!!front.title || !still)) return await this.nestedPopup(front, b, top, capture, pageUrl, reopen, depth, tab);
      if (!still && top.title) return `closes the pop-up${shown.length ? ` — then shows: ${shown.join(' | ')}` : ''}`;
      if (res.menu?.length) {
        const items = res.menu.map((m) => m.name).filter(Boolean);
        // Closed by its own button again (Escape would close the pop-up too).
        await this.browser.send({ kind: 'click', id: b.id, highlight: false }).catch(() => undefined);
        return `opens a menu: ${items.slice(0, 30).map((i) => `“${i}”`).join(', ')}`;
      }
      const said = shown.length ? `shows: ${shown.join(' | ')}` : 'no visible change';
      // A search that found nothing with the test value (“No matching NHI record”): searched again with a real one.
      // So is a search that showed nothing at all, or asked for a value (“Enter an NHI number to search”).
      const searched = /\b(search|find|look\s?up)\b/i.test(label) && (!shown.length || shown.some((t) => /\benter\b|\btype\b/i.test(t)));
      if (still && (searched || NOTHING_FOUND.test(`${shown.join(' ')} ${still.fullText ?? still.text ?? ''}`))) {
        const real = await this.searchWithReal(b, still, capture);
        if (real) return `${said} — ${real}`;
      }
      return said;
    } finally {
      watcher.stop();
    }
  }

  /**
   * A pop-up's search that found nothing with the test value, searched again with a value the site shows (an NHI like
   * its field's example “ABC1235”, seen on a page): what it finds, and what choosing the first result does — or that no
   * value like it was seen.
   */
  private async searchWithReal(button: ElementInfo, top: DialogInfo, capture: PageCapture): Promise<string | null> {
    const snap = await this.readAll().catch(() => null);
    if (!snap) return null;
    // What the site has shown anywhere: its pages, what its forms said (“Not a valid NHI … e.g. ZZZ0016”), and what was
    // learned of it before — a value of its own shape is in one of them.
    const texts = [
      capture.text,
      ...capture.dialogs,
      ...this.state.captures.flatMap((c) => [c.text, ...c.clicks, ...c.dialogs]),
      ...(this.o.existing?.entries ?? []).map((e) => e.content),
    ];
    const fields = snap.elements.filter((e) => popupHas(top, e) && (e.role === 'textbox' || e.role === 'searchbox') && !e.disabled);
    const typedIn: string[] = [];
    for (const e of fields) {
      // The field's example: its own placeholder or help, the pop-up's line for it (“NHI number: ABC1235” — the
      // nested drawer's field came without a placeholder), or a field of the same name elsewhere (“e.g. ABC1235”).
      const name = labelOf(e).toLowerCase();
      const formLine = (top.form ?? []).find((l) => l.toLowerCase().includes(name)) ?? '';
      const twin = snap.elements.find((x) => x.id !== e.id && labelOf(x).toLowerCase() === name && x.placeholder)?.placeholder ?? '';
      const value = valueLike(`${e.placeholder ?? ''} ${e.hint ?? ''} ${e.label ?? ''} ${formLine} ${twin}`, texts);
      if (!value) continue;
      await this.browser.send({ kind: 'type', id: e.id, text: value, clear: true, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      typedIn.push(`“${labelOf(e)}” = “${value}”`);
    }
    if (!typedIn.length) return 'no value like its field’s example was seen on the site, so a search that finds something was not tried';
    const before = new Set(snap.elements.filter((e) => popupHas(top, e)).map((e) => `${e.role}|${labelOf(e)}`));
    const again = (await this.read().catch(() => snap)) ?? snap;
    const btn = again.elements.find((e) => labelOf(e) === labelOf(button) && e.role === button.role);
    if (!btn) return null;
    await this.browser.send({ kind: 'click', id: btn.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    const settled = await this.browser.settleAfterAction(capture.url, this.abort.signal);
    this.noteApi(capture, settled.api ?? [], `searching with a real value in “${top.title || 'a pop-up'}”`);
    const found = (settled.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 300).slice(0, 8);
    let story = `with ${typedIn.join(', ')} (a value seen on the site) it shows: ${found.join(' | ') || 'no visible change'}`;
    // A result to choose (“Use this NHI”, a row of results): the first one chosen, and what that did.
    const after = await this.readAll().catch(() => null);
    const pickable = (e: ElementInfo) => popupHas(top, e) && CLICKABLE.has(e.role) && e.role !== 'tab' && !e.disabled && !CLOSE_BUTTON.test(labelOf(e).trim()) && !this.dangerHere(e, top.title);
    // A new button the results brought — or, the pop-up opened again with the last results in it, one that takes a
    // result (“Use record”, “Select”), which was there before too.
    const choice = after?.elements.find((e) => pickable(e) && !before.has(`${e.role}|${labelOf(e)}`)) ?? after?.elements.find((e) => pickable(e) && TAKES_RESULT.test(labelOf(e).trim()));
    if (choice) {
      await this.browser.send({ kind: 'click', id: choice.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      const picked = await this.browser.settleAfterAction(capture.url, this.abort.signal);
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 400 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const open = dialogs.some((d) => d.title === top.title);
      const then = (picked.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 300).slice(0, 6);
      const where = open ? 'keeps it open' : `closes it and goes back${dialogs.length ? ` to “${dialogs[dialogs.length - 1].title}”` : ''}`;
      story += `; choosing “${labelOf(choice)}” ${where}${then.length ? ` — then shows: ${then.join(' | ')}` : ''}`;
    }
    capture.dialogs.push(`In “${top.title || 'a pop-up'}”, “${labelOf(button)}” ${story}`);
    return story;
  }

  /** A pop-up a pop-up's button opened: read, filled and its tabs and buttons tried as its opener's were; then closed. */
  private async nestedPopup(front: DialogInfo, opener: ElementInfo, parent: DialogInfo, capture: PageCapture, pageUrl: string, reopenParent: Reopen, depth: number, tab?: string): Promise<string> {
    const said = `opens the pop-up “${front.title || 'untitled'}”${front.form?.length ? ` with fields: ${front.form.slice(0, 12).join('; ')}` : ''}`;
    capture.dialogs.push(`In “${parent.title || 'a pop-up'}”, “${labelOf(opener)}” ${said}: ${(front.fullText ?? front.text ?? '').replace(/\s+/g, ' ').slice(0, 1500)}`);
    if (depth + 1 >= this.lim.depth) {
      await this.closeOne(front);
      this.leftAlone(`a pop-up ${depth + 2} levels deep (not explored further)`, front.title || 'untitled');
      return said;
    }
    this.exploring.add(front.title);
    const scrolled = await this.scrollThrough(true);
    if (scrolled.lines.length) capture.dialogs.push(`“${front.title || 'Pop-up'}” — all of it, scrolled: ${scrolled.lines.join(' | ').slice(0, 4000)}`);
    const inside = await this.read().catch(() => null);
    const ownField = (e: ElementInfo) => (e.inDialog ? e.inDialog === front.title : popupHas(front, e) && !popupHas(parent, e));
    const reopen: Reopen = async (fill = false) => {
      // Filled as it was when the button opened it: “Discard unsaved changes?” shows only over a filled form.
      const p = await reopenParent(true);
      if (!p) return null;
      if (tab) await this.clickTab(tab);
      const snap = await this.read().catch(() => null);
      const btn = snap?.elements.find((e) => labelOf(e) === labelOf(opener) && e.role === opener.role);
      if (!btn) return null;
      await this.browser.send({ kind: 'click', id: btn.id, highlight: false }).catch(() => undefined);
      await this.browser.send({ kind: 'settle', quietMs: 400, timeoutMs: 4000 }).catch(() => null);
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 500 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const d = dialogs.find((x) => x.title === front.title);
      const ins = d ? await this.read().catch(() => null) : null;
      if (!d || !ins) return null;
      if (!fill) return { top: d, inside: ins };
      await this.fillForms(ins, capture, ownField, undefined, front.title || UNTITLED);
      return { top: d, inside: (await this.read().catch(() => ins)) ?? ins };
    };
    if (inside) {
      await this.fillForms(inside, capture, ownField, undefined, front.title || UNTITLED);
      await this.popupTabs(front, inside, ownField, capture, pageUrl, reopen, depth + 1);
      const now = await this.read().catch(() => inside);
      await this.popupButtons(front, now ?? inside, ownField, capture, pageUrl, reopen, depth + 1);
    }
    this.exploring.delete(front.title);
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    const still = dialogs.find((d) => d.title === front.title);
    if (still) await this.closeOne(still);
    return `${said} — what each of its buttons does is written with it`;
  }

  /** Only this pop-up closed (its close button, else Escape) — not the one under it. */
  private async closeOne(d: DialogInfo) {
    if (d.close) await this.browser.send({ kind: 'click', id: d.close.id, highlight: false }).catch(() => undefined);
    else await this.browser.send({ kind: 'key', key: 'Escape' }).catch(() => undefined);
    await sleep(400, this.abort.signal);
  }

  /** A pop-up's tab clicked by its name. */
  private async clickTab(name: string) {
    const snap = await this.read().catch(() => null);
    const t = snap?.elements.find((e) => e.role === 'tab' && e.name.trim() === name);
    if (!t || t.selected) return;
    await this.browser.send({ kind: 'click', id: t.id, highlight: false }).catch(() => undefined);
    await sleep(500, this.abort.signal);
  }

  /** The pop-up still open in front (on the tab given), or opened again; null when it can't be. */
  private async ensureOpen(top: DialogInfo, reopen: Reopen, tab?: string, fill = false): Promise<{ top: DialogInfo; inside: PageSnapshot } | null> {
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 150 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    const front = dialogs.find((d) => d.onTop) ?? dialogs[dialogs.length - 1];
    let d = front && (front.title === top.title || (!top.title && dialogs.length === 1)) ? front : null;
    // Something else over it (a pop-up a button opened and left): closed first.
    if (!d && front && dialogs.some((x) => x.title === top.title)) {
      await this.closeOne(front);
      const again = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      const f2 = again.dialogs.find((x) => x.onTop) ?? again.dialogs[again.dialogs.length - 1];
      if (f2?.title === top.title) d = f2;
    }
    if (!d) {
      const r = await reopen(fill);
      if (!r) return null;
      d = r.top;
      // A save on another tab: that tab's fields filled again too.
      if (tab && fill) {
        await this.clickTab(tab);
        const onTab = await this.read().catch(() => null);
        if (onTab) await this.fillForms(onTab, { ...this.scratch() }, (e) => popupHas(r.top, e), undefined, r.top.title || UNTITLED);
      }
    }
    if (tab) await this.clickTab(tab);
    const inside = await this.read().catch(() => null);
    return inside ? { top: d, inside } : null;
  }

  /** The pop-up a page's control opens, opened again — and filled again — to try its next button. */
  private async reopenFrom(trigger: ElementInfo, pageUrl: string, top: DialogInfo, ownField: (e: ElementInfo) => boolean, capture: PageCapture, fill = false): Promise<{ top: DialogInfo; inside: PageSnapshot } | null> {
    this.set({ doing: `Opening “${top.title || 'the pop-up'}” again to try its next button` });
    await this.closeLeftOpen(pageUrl);
    let id = await this.idFor(trigger);
    if (id === null) {
      await this.browser.navigate(pageUrl, this.abort.signal);
      await this.waitForContent();
      id = await this.idFor(trigger);
    }
    if (id === null) return null;
    const open = async (at: number) => {
      await this.browser.send({ kind: 'click', id: at, highlight: false }).catch(() => undefined);
      await this.browser.send({ kind: 'settle', quietMs: 400, timeoutMs: 4000 }).catch(() => null);
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 600 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      return dialogs.find((x) => x.title === top.title) ?? (top.title ? undefined : dialogs.find((x) => x.onTop));
    };
    let d = await open(id);
    if (!d) {
      // Something on the page was left changed (a pop-up half closed, a menu): loaded afresh, and once more.
      await this.browser.navigate(pageUrl, this.abort.signal);
      await this.waitForContent();
      const again = await this.idFor(trigger);
      if (again !== null) d = await open(again);
    }
    const inside = d ? await this.read().catch(() => null) : null;
    if (!d || !inside) return null;
    if (!fill) return { top: d, inside };
    await this.fillForms(inside, capture, ownField, undefined, top.title || UNTITLED);
    return { top: d, inside: (await this.read().catch(() => inside)) ?? inside };
  }

  /**
   * What a page's button did, for the page's rule: every one, the smallest too (“Collapse sidebar”). The header's and
   * side menu's — on (nearly) every page — under the site's frame, once.
   */
  private notePageButton(capture: PageCapture, el: ElementInfo, outcome: string) {
    const label = labelOf(el);
    const frame = this.siteWide(label);
    const form = frame ? 'Every page (header and side menu)' : `${this.pageNameOf(capture)} page`;
    const name = rowOf(el) ? `${rowButtonName(label)} (in a row of the list)` : label;
    this.notePopupButton(form, name, outcome);
  }

  /** A capture whose notes are thrown away: a form filled again only to be saved (what it holds was noted the first time). */
  private scratch(): PageCapture {
    return { url: '', title: '', template: '', headings: [], text: '', controls: [], fields: [], clicks: [], dialogs: [] };
  }

  /** What a pop-up's button did, for the pop-up's rule. */
  private notePopupButton(form: string, button: string, outcome: string) {
    const lines = this.popupButtonLines.get(form) ?? new Map<string, string>();
    // A save's whole story (what it refused, each fix, the end) — cut at 400 the end was lost.
    // One record's ids (a member's, a run's, a journey's) are not kept: the model would go to that record.
    lines.set(withoutIds(button), withoutIds(outcome.replace(/\s+/g, ' ')).slice(0, 1500));
    this.popupButtonLines.set(form, lines);
  }

  /** A form field holding a real person's e-mail or phone (not one the crawl typed): the form is not sent. */
  private realContact(top: DialogInfo, inside: PageSnapshot): string | null {
    for (const e of inside.elements) {
      if (!popupHas(top, e) || !e.value?.trim()) continue;
      const words = `${e.type ?? ''} ${e.name} ${e.label ?? ''}`;
      if (!/e-?mail|phone|mobile|\btel\b|sms|recipient|\bto\b/i.test(words)) continue;
      if (!isTestContact(e.value, this.s) && !this.typed.has(e.value.trim())) return e.value.trim();
    }
    return null;
  }

  /** A field's format, under its form: the pop-up's own name (“New practice member”), or the page's. */
  private noteFormat(popup: string | undefined, capture: PageCapture, label: string, says: string, required: boolean) {
    const form = this.formOf(popup, capture);
    const lines = this.formats.get(form) ?? new Map<string, string>();
    const name = label.replace(/\s*\*\s*$/, '').trim();
    // A field known only by a made-up id (“mantine-ul5hxrzr8”) says nothing to the agent.
    if (madeUpId(name)) return;
    lines.set(name.toLowerCase(), `- "${name}"${required ? ' (required)' : ''}: ${says}`);
    this.formats.set(form, lines);
  }

  /** Values the crawl made up itself (a name made unique, a code) — not the test values of the settings. */
  private madeUpValues(): string[] {
    const own = new Set([this.s.email, this.s.name, this.s.phone, this.s.text, this.s.password, this.s.number].map((v) => (v ?? '').trim().toLowerCase()));
    // Only words it made up (“Ctdrqtg Gujn”): a code it typed is mostly the site's own example (“ZZZ0016”), which the
    // knowledge must keep.
    return [...this.typed].filter((v) => !own.has(v.toLowerCase()) && !/@/.test(v) && v.split(/\s+/).some(gibberish));
  }

  /** A page's name for the knowledge — the kind of page, never the record it shows (“jane doe page”). */
  private pageNameOf(capture: PageCapture): string {
    const name = formName('', capture.title || pathOf(capture.url));
    const g = genericTitle(name, { testValues: this.madeUpValues(), recordWords: this.recordWords });
    return g.startsWith("A record's") ? `${templateName(capture.template || pathOf(capture.url))} — a record` : g;
  }

  /**
   * Rules and workflows written already (the knowledge base's and this crawl's), for the page prompt: the model reuses
   * a title instead of writing the same thing in new words. Not the crawl's own per-form rules — the code writes those.
   */
  private knownTitles(): string[] {
    const all = [...(this.o.existing?.entries ?? []), ...this.state.proposals].filter((e) => (e.kind === 'rule' || e.kind === 'workflow') && !OWN_RULE.test(e.title)).map((e) => e.title.trim());
    const rules = new Set([...(this.o.existing?.entries ?? []), ...this.state.proposals].filter((e) => e.kind === 'rule').map((e) => e.title.trim()));
    // Rules first: they are what the model wrote again in new words.
    return [...new Set(all)].sort((x, y) => Number(rules.has(y)) - Number(rules.has(x))).slice(0, 250);
  }

  /** A form's name for the knowledge: the pop-up's own name without the record it was opened for, else the page's. */
  /**
   * A save tried once per form, not once per record: by the form's generic name. Service mapping's grid opens a pop-up
   * per cell (“Adjustment × Receptionist Test 2”, “External X-ray × Receptionist Test 2” …); keyed by each title, every
   * cell was saved again and refused by the server each time — model steps for nothing (octans update crawl, 2026-12-10).
   */
  private saveKey(popup: string, capture: PageCapture, what: string): string {
    return `${this.formOf(popup, capture)}|${what}`;
  }

  private formOf(popup: string | undefined, capture: PageCapture): string {
    const page = this.pageNameOf(capture);
    if (!popup || popup === UNTITLED) return page;
    return editFormName(genericTitle(formName(popup, page), { page, testValues: this.madeUpValues(), recordWords: this.recordWords }), page);
  }

  /** A field a form requires (its * mark, or an error saying it is needed), or a rule it holds to, for its rule. */
  private noteRequired(form: string, field: string, why: string, required = REQUIRED_WORDS.test(why)) {
    const name = field.replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();
    if (!name || madeUpId(name) || name.length > 80) return;
    const r = this.required.get(form) ?? { fields: new Map<string, string>(), said: new Set<string>() };
    const had = r.fields.get(name.toLowerCase());
    // A message the form gave says more than its * mark.
    const line = `- "${name}"${required ? ' (required)' : ''}: ${withoutValues(why.replace(/\s+/g, ' ').trim(), this.madeUpValues(), 'a test value').slice(0, 200)}`;
    if (!had || /marked required/.test(had)) r.fields.set(name.toLowerCase(), line);
    this.required.set(form, r);
  }

  /** What a form or the server said when the form was saved (a message not tied to one field). */
  private noteSaid(form: string, said: string) {
    const text = withoutNames(withoutValues(said.replace(/\s+/g, ' ').trim(), this.madeUpValues(), 'a test value'), this.recordWords).slice(0, 300);
    if (!text) return;
    const r = this.required.get(form) ?? { fields: new Map<string, string>(), said: new Set<string>() };
    if (r.said.size < 12) r.said.add(text);
    this.required.set(form, r);
  }

  /** The text of the tab panel showing in the pop-up in front ('' when it has none). */
  private async tabPanelText(): Promise<string> {
    const tab = await this.browser.currentTab();
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id!, frameIds: [0] },
      func: () => {
        const shown = Array.from(document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],.modal.show,.modal.in,.ui-dialog')).filter((d) => d.getClientRects().length);
        const dialog = shown[shown.length - 1];
        const panel = Array.from((dialog ?? document).querySelectorAll('[role=tabpanel]')).find((p) => p.getClientRects().length && !(p as HTMLElement).hidden);
        return panel ? ((panel as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 3000) : '';
      },
    });
    return (r?.result as string) ?? '';
  }

  /** A menu's items that are not links: each one tried (links are visited as pages anyway). */
  private async tryMenu(trigger: ElementInfo, items: ElementInfo[], capture: PageCapture, pageUrl: string) {
    for (const item of items.slice(0, this.lim.menu)) {
      if (this.stopping || !item.name?.trim()) continue;
      if (item.href && !item.href.startsWith('#')) continue;
      const key = `${trigger.name} › ${item.name}`.toLowerCase();
      if (this.clickedNames.has(key)) continue;
      this.cov.seen++;
      const why = this.dangerHere(item, capture.title);
      if (why) {
        capture.clicks.push(`“${trigger.name} › ${item.name}”: ${why} — not clicked`);
        this.leftAlone(why, `${trigger.name} › ${item.name}`);
        continue;
      }
      this.cov.clicked++;
      await this.gate();
      const shown = await this.browser.send({ kind: 'menuPath', path: [trigger.name, item.name], highlight: this.o.config.settings.highlightActions }).catch(() => null);
      const reached = shown?.item;
      if (!reached) continue;
      const outcome = await this.clickAndSee(reached, capture, pageUrl, 1).catch(() => 'could not click it');
      this.clickedNames.set(key, outcome);
      capture.clicks.push(`“${trigger.name} › ${item.name}”: ${outcome}`);
    }
  }

  /**
   * A dropdown's choices: it is opened, the options that appear are read, and it is closed again (nothing chosen).
   * Custom dropdowns (a text box that opens a list) show their options only while open.
   */
  /** The choices read last, and from which field: the same list again for another field is the last one left open. */
  private lastChoices: { id: number; key: string } | null = null;

  private async optionsOf(el: ElementInfo): Promise<string[]> {
    // The same choices as the dropdown read just before: that one's list left open — unless the field names this list
    // as its own (New tag's “Category” has the same twelve as the page's “Filter by category”, and was left empty).
    const stale = (options: string[], own?: boolean) => !own && !!this.lastChoices && this.lastChoices.id !== el.id && this.lastChoices.key === options.join('|');
    const none = { options: [] as string[], own: false };
    // The list the field points at is often in the page already (hidden): read as it is, nothing opened or re-drawn.
    const kept = await this.browser.send({ kind: 'choices', id: el.id }).catch(() => none);
    if (kept.options.length && !stale(kept.options, kept.own)) return this.choicesRead(el, kept.options);
    this.set({ doing: `Opening “${labelOf(el) || el.label || el.role}” to read its choices` });
    await this.browser.send({ kind: 'click', id: el.id, highlight: this.o.config.settings.highlightActions });
    await sleep(450, this.abort.signal);
    let { options, own } = await this.browser.send({ kind: 'choices', id: el.id }).catch(() => none);
    // A list that opens only to a real mouse click (OrangeHRM's selects ignore a script's): clicked as a person does,
    // and closed the same way after (it stays open on a Tab — the next field then read this one's list as its own).
    let real: { x: number; y: number } | null = null;
    if (!options.length || stale(options, own)) {
      real = await this.browser.send({ kind: 'pointAt', id: el.id }).catch(() => null);
      if (real) {
        await this.browser.realClick(real.x, real.y, false).catch(() => null);
        await sleep(400, this.abort.signal);
        ({ options, own } = await this.browser.send({ kind: 'choices', id: el.id }).catch(() => none));
      }
    }
    if (real) {
      await this.browser.realClick(real.x, real.y, false).catch(() => null);
      await sleep(250, this.abort.signal);
      // Still open: Escape (the list was open, so it closes the list, not a pop-up around it).
      const still = await this.browser.send({ kind: 'choices', id: el.id }).catch(() => ({ options: [] as string[] }));
      if (still.options.length && still.options.join('|') === options.join('|')) await this.browser.send({ kind: 'key', key: 'Escape' }).catch(() => undefined);
    } else {
      // Closed again, nothing chosen: Tab moves on, and a list closes when its field loses focus. (Escape would close
      // the pop-up around it when the list did not open.)
      await this.browser.send({ kind: 'key', key: 'Tab', id: el.id }).catch(() => undefined);
    }
    await sleep(200, this.abort.signal);
    return this.choicesRead(el, stale(options, own) ? [] : options);
  }

  private choicesRead(el: ElementInfo, options: string[]): string[] {
    if (options.length) this.lastChoices = { id: el.id, key: options.join('|') };
    return options;
  }

  /** The element's id now — the page may have re-drawn since it was read. */
  private async idFor(el: ElementInfo): Promise<number | null> {
    try {
      const r = await this.browser.send({ kind: 'describe', id: el.id });
      if (r.name === el.name || (!el.name && r.role === el.role)) return el.id;
    } catch {
      /* stale: look it up by its name */
    }
    if (el.name.trim()) {
      const found = await this.browser.send({ kind: 'find', query: el.name, limit: 5 }).catch(() => null);
      const same = found?.matches.find((m) => m.name.toLowerCase() === el.name.toLowerCase() && m.role === el.role) ?? found?.matches.find((m) => m.name.toLowerCase() === el.name.toLowerCase());
      if (same) return same.id;
    }
    // Not by its name (an icon with none, a name the page re-drew): the page read again, the same control in the same row.
    const now = await this.read().catch(() => null);
    const label = labelOf(el);
    const row = rowOf(el);
    return now?.elements.find((e) => e.role === el.role && rowOf(e) === row && labelOf(e) === label)?.id ?? null;
  }

  /** The user's answer, per form: may it be saved — empty, then with test values — to learn what it requires? */
  private readonly saveAnswers = new Map<string, boolean>();

  /**
   * Asked once per form (one question covers saving it empty and with test values). Never for a form that edits a
   * record already there, or whose save reaches the world (a booking, a payment, a message) — and never when it runs
   * on its own.
   */
  private async mayTrySaving(top: DialogInfo, buttonName: string, capture: PageCapture): Promise<boolean> {
    // A test site: the user said save everything (trySave checks the user's own account and real addresses).
    if (this.full) return true;
    if (!top.title || EDIT_FORM.test(top.title) || REAL_EFFECT_FORM.test(`${top.title} ${top.text ?? ''}`.slice(0, 300)) || this.s.unattended) return false;
    // Once per form, not per record it was opened for (each cell of a grid is the same form).
    const form = this.formOf(top.title, capture);
    const known = this.saveAnswers.get(form);
    if (known !== undefined) return known;
    const answer = await this.ask({ kind: 'approval', name: buttonName, why: 'saves this form — empty first, then with test values — to learn which fields it requires and the messages it shows (test sites only)', page: top.title || capture.title });
    this.saveAnswers.set(form, answer === 'allow');
    return answer === 'allow';
  }

  /**
   * Presses a new form's save button before anything is typed in it: what it says then — the fields it marks
   * required, its messages, what the server refuses — are the form's requirements, as the site states them.
   * Returns true when the form closed (it saved even empty: the form is gone, nothing more to fill).
   */
  private async tryEmptySave(top: DialogInfo, inside: PageSnapshot, capture: PageCapture): Promise<boolean> {
    const filled = (top.form ?? []).filter((l) => /— [^:]+: “/.test(l) && !/can’t be changed/.test(l)).length;
    if (filled >= 3) return false;
    const button = saveButtonIn(top, inside);
    if (!button) return false;
    const key = this.saveKey(top.title, capture, 'empty');
    if (this.savedForms.has(key)) return false;
    this.savedForms.add(key);
    if (!(await this.mayTrySaving(top, button.name, capture))) return false;
    this.set({ doing: `Saving “${top.title}” empty, to see which fields it requires` });
    await this.browser.send({ kind: 'click', id: button.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    const settled = await this.browser.send({ kind: 'settle', quietMs: 600, timeoutMs: 7000 }).catch(() => null);
    const calls = await this.browser.apiCallsSince().catch(() => []);
    this.noteApi(capture, calls.map(describeCall), `saving “${top.title}” empty`);
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 400 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    const still = dialogs.find((d) => d.title === top.title);
    const form = this.formOf(top.title, capture);
    for (const c of calls.filter((x) => !x.ok)) this.noteSaid(form, `The server refused it: ${c.answer}`);
    if (!still) {
      capture.dialogs.push(`Saving “${top.title}” empty (“${button.name}”): it closed — it saved with nothing filled in (a blank test record was added). Nothing in it is required.`);
      this.noteSaid(form, 'It saved with nothing filled in: no field is required.');
      return true;
    }
    const found = await this.browser.send({ kind: 'formErrors', scope: top.title }).catch(() => ({ fields: [], messages: [] as string[] }));
    const before = new Set((top.fullText ?? top.text ?? '').split('\n').map((l) => l.trim()));
    const said = (still.fullText ?? still.text ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !before.has(l) && l.length < 200);
    const appeared = (settled?.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 300 && ERROR_WORDS.test(t));
    const reasons = [
      ...found.fields.map((f) => `“${f.label || 'a field'}”: ${f.error}`),
      ...found.messages,
      ...said.filter((l) => ERROR_WORDS.test(l)),
      ...appeared,
      ...calls.filter((c) => !c.ok).map((c) => `the server: ${c.answer}`),
    ];
    // Saved with nothing filled in: every field it complains about is required.
    for (const f of found.fields) if (f.label) this.noteRequired(form, f.label, `saved empty, it said: “${f.error}”`, true);
    for (const m of [...found.messages, ...said.filter((l) => ERROR_WORDS.test(l)), ...appeared]) this.noteSaid(form, `Saved empty, it said: “${m}”`);
    capture.dialogs.push(`Saving “${top.title}” empty (“${button.name}”): it stayed open${reasons.length ? ` — it said: ${[...new Set(reasons)].slice(0, 15).join(' | ')}` : ' — no message shown'}.`);
    return false;
  }

  /**
   * Presses a pop-up form's save button with the test values in it, to learn what it requires — and when the form
   * refuses, reads why (each field's error under it, the form's message, a notification), fixes what it said (a
   * required field filled, a wrong format replaced by the form's own example, a value already taken made unique, a
   * colour given as a colour code) and saves again, up to three times — the form is learned through to a save, not
   * given up at its first error. Test sites only (the user turned this on); each form is asked about once.
   */
  private async trySave(top: DialogInfo, inside: PageSnapshot, capture: PageCapture, chosen?: ElementInfo): Promise<string | null> {
    if (!top.title) return null;
    // Never anything of the user's own account, on any site.
    if (mentionsProtected(`${top.title} ${(top.fullText ?? top.text ?? '').slice(0, 3000)}`, this.s.protectedNames ?? [])) return `Saving “${top.title}”: not saved — it is about your own user`;
    const sends = REAL_EFFECT_FORM.test(`${top.title} ${top.text ?? ''}`.slice(0, 300)) || (!!chosen && SENDS.test(chosen.name));
    if (this.full) {
      // A test site: edit forms and bookings are saved too; a send only to the test e-mail and phone.
      const real = sends ? this.realContact(top, inside) : null;
      if (real) return `Saving “${top.title}”: not sent — it holds a real person's address (${real}); only the test e-mail and phone are sent to`;
    } else {
      // Only a form that makes something new: one that edits a record already there (its title says so, or it opened
      // filled in with the record's values) is never saved with test values — that would overwrite real data.
      if (EDIT_FORM.test(top.title)) return null;
      // Nor one whose save reaches the world: a booking, a payment or invoice, a message, e-mail, SMS or invitation sent.
      if (sends) return null;
      const filled = (top.form ?? []).filter((l) => /— [^:]+: “/.test(l) && !/can’t be changed/.test(l)).length;
      if (filled >= 3) return null;
    }
    // Its own button: one the pop-up holds (by its title), never a button of the page behind it.
    const inPopup = (e: ElementInfo) => popupHas(top, e);
    const saveButton = (snap: PageSnapshot | null) => saveButtonIn(top, snap ?? inside);
    let button = chosen ?? saveButton(inside);
    if (!button) return null;
    const key = this.saveKey(top.title, capture, `save${chosen ? `|${chosen.name.trim().toLowerCase()}` : ''}`);
    if (this.savedForms.has(key)) return null;
    this.savedForms.add(key);
    if (!(await this.mayTrySaving(top, button.name, capture))) return null;
    const lines = (d: DialogInfo | undefined) => new Set((d?.fullText ?? d?.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
    let had = lines(top);
    const story: string[] = [];
    // What the model worked out on an earlier crawl, where the code got stuck on this form: done first, by the code.
    const used = await this.useHints(top);
    if (used.length) story.push(`did what was learned on an earlier crawl: ${used.join('; ')}`);
    let saved = false;
    const tries = new Map<number, number>();
    for (let attempt = 1; attempt <= 5; attempt++) {
      this.set({ doing: attempt === 1 ? `Saving “${top.title}” with test values to see what it requires` : `Saving “${top.title}” again (try ${attempt}) after fixing what it said` });
      await this.browser.send({ kind: 'click', id: button.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      // Every text that appeared after the press, wherever on the page — a notification in any corner, even one gone again.
      const settled = await this.browser.send({ kind: 'settle', quietMs: 600, timeoutMs: 7000 }).catch(() => null);
      // What the server answered (a refusal it may not show on the page: “NHI already exists”) counts as what it said.
      const calls = await this.browser.apiCallsSince().catch(() => []);
      this.noteApi(capture, calls.map(describeCall), `saving “${top.title}”`);
      const refusals = calls.filter((c) => !c.ok).map((c) => c.answer);
      for (const r of refusals) this.noteSaid(this.formOf(top.title, capture), `The server refused it: ${r}`);
      const appeared = [...(settled?.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 300), ...refusals];
      const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 400 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
      // The form itself, by its title — another pop-up on screen after the save (a notice) is not the form still open.
      const still = dialogs.find((d) => d.title === top.title);
      if (!still) {
        story.push(attempt === 1 ? 'it closed — saved (test record added)' : `try ${attempt}: it closed — saved (test record added)`);
        saved = true;
        break;
      }
      // A question over the form (“Possible duplicate practice member — check before continuing”): read, and its
      // go-ahead pressed (“Create anyway”, “Continue”) — not one that goes back or opens the other record.
      const asks = dialogs.find((d) => d.onTop && d.title !== top.title && !this.exploring.has(d.title));
      if (asks) {
        const snap = await this.read().catch(() => null);
        const own = (snap?.elements ?? []).filter((e) => popupHas(asks, e) && CLICKABLE.has(e.role) && !e.disabled && e.id !== asks.close?.id);
        const go = own.find((e) => GO_AHEAD.test(labelOf(e)) && !HOLD_BACK.test(labelOf(e)) && !this.dangerHere(e, asks.title, asks.title));
        const text = (asks.fullText ?? asks.text ?? '').replace(/\s+/g, ' ').slice(0, 300);
        if (!go) {
          story.push(`${attempt === 1 ? '' : `try ${attempt}: `}it asked “${asks.title}”: ${text} — buttons: ${own.map((e) => `“${labelOf(e)}”`).join(', ') || 'none'}; none of them goes ahead`);
          await this.closeOne(asks);
          break;
        }
        await this.browser.send({ kind: 'click', id: go.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
        await this.browser.send({ kind: 'settle', quietMs: 600, timeoutMs: 7000 }).catch(() => null);
        const after = await this.browser.send({ kind: 'dialogs', waitMs: 400 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
        const open = after.dialogs.some((d) => d.title === top.title);
        story.push(`${attempt === 1 ? '' : `try ${attempt}: `}it asked “${asks.title}” (${text}); pressing “${labelOf(go)}” ${open ? 'went back to the form' : 'saved it — the form closed (test record added)'}`);
        if (!open) {
          saved = true;
          break;
        }
        continue;
      }
      // The server took it and the form stays open (“Save & Add More”: saved, and empty again for the next).
      const wrote = calls.filter((c) => c.ok && /^(POST|PUT|PATCH)$/i.test(c.method));
      if (wrote.length && !refusals.length) {
        story.push(`${attempt === 1 ? '' : `try ${attempt}: `}saved — the server took it (${wrote.map((c) => `${c.method} ${c.url}`).join(', ')}) and the form stays open`);
        saved = true;
        break;
      }
      // Why it was refused: the fields' own errors, the form's message, a notification.
      const found = await this.browser.send({ kind: 'formErrors', scope: top.title }).catch(() => ({ fields: [], messages: [] as string[] }));
      const errs = { fields: found.fields, messages: found.messages.filter((m) => ERROR_WORDS.test(m) || !!exampleIn(m)) };
      const said = [...lines(still)].filter((l) => !had.has(l) && l.length < 200).slice(0, 12);
      had = lines(still);
      const snap = await this.read().catch(() => null);
      // What can be filled in — not a button (a date picker's icon named after the form is no field).
      // A dropdown drawn as a button (“Select wing”, “Morning or afternoon”) is a field.
      const fields = (snap?.elements ?? []).filter((e) => inPopup(e) && !e.disabled && (!NOT_A_FIELD.has(e.role) || !!e.picks));
      const byId = new Map(fields.map((e) => [e.id, e]));
      // The fields to fix: those showing an error, those it marked wrong, required ones left empty, and those a
      // message names (“NHI already exists”).
      const fix = new Map<number, string>();
      for (const f of errs.fields) if (byId.has(f.id)) fix.set(f.id, f.error);
      for (const e of fields) {
        if (fix.has(e.id)) continue;
        const name = (labelOf(e) || e.label || '').replace(/\s*\*$/, '').trim();
        const named = [...errs.messages, ...said, ...appeared].find((m) => mentions(m, name) && ERROR_WORDS.test(m));
        if (e.invalid) fix.set(e.id, named || '(marked wrong)');
        else if (e.required && !e.value?.trim() && !e.checked) fix.set(e.id, named || 'required, left empty');
        else if (named) fix.set(e.id, named);
      }
      // What it asked for, field by field, for the form's “required fields” rule.
      for (const [id, err] of fix) {
        const e = byId.get(id);
        if (e && err !== '(marked wrong)') this.noteRequired(this.formOf(top.title, capture), labelOf(e) || e.label || '', err);
      }
      for (const m of errs.messages) this.noteSaid(this.formOf(top.title, capture), `It said: “${m}”`);
      // The field it names is on another tab of the form (“That NHI is already on file…” with the save pressed on
      // “Tags”, the NHI on the first tab): the tabs looked through until it shows.
      if (!fix.size) {
        const said2 = [...errs.messages, ...said, ...appeared].filter((m) => ERROR_WORDS.test(m));
        const tabs = said2.length ? (snap?.elements ?? []).filter((e) => inPopup(e) && e.role === 'tab' && !e.selected) : [];
        for (const t of tabs.slice(0, 8)) {
          await this.browser.send({ kind: 'click', id: t.id, highlight: false }).catch(() => undefined);
          await sleep(450, this.abort.signal);
          const onTab = await this.read().catch(() => null);
          for (const e of (onTab?.elements ?? []).filter((x) => inPopup(x) && !x.disabled && (!NOT_A_FIELD.has(x.role) || !!x.picks))) {
            const name = (labelOf(e) || e.label || '').replace(/\s*\*$/, '').trim();
            const named = said2.find((m) => mentions(m, name));
            if (e.invalid || named) {
              fix.set(e.id, named || '(marked wrong)');
              byId.set(e.id, e);
            }
          }
          if (fix.size) {
            story.push(`the field it named is on the “${t.name}” tab`);
            break;
          }
        }
      }
      const reasons = [...errs.fields.map((f) => `“${f.label || 'a field'}”: ${f.error}`), ...errs.messages, ...said.filter((l) => ERROR_WORDS.test(l)), ...appeared.filter((l) => ERROR_WORDS.test(l)), ...refusals.map((r) => `the server: ${r}`)];
      story.push(`${attempt === 1 ? 'it stayed open' : `try ${attempt}: still open`}${reasons.length ? ` — it said: ${[...new Set(reasons)].slice(0, 10).join(' | ')}` : ' — no reason shown'}`);
      // “Select at least one appointment day”: one of the group's toggles pressed in (a day), not the fields that
      // only share its words (“Override the whole day”, “Appointment type”).
      const oneOf = attempt < 5 ? [...errs.messages, ...said, ...appeared].find((m) => AT_LEAST_ONE.test(m)) : undefined;
      if (oneOf) {
        const words = oneOf.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3 && !ASK_WORDS.has(w)).map((w) => w.replace(/s$/, ''));
        const off = (snap?.elements ?? []).filter((e) => inPopup(e) && !e.disabled && (e.pressed === false || (e.role === 'checkbox' && e.checked === false)));
        const pick = off.find((e) => words.some((w) => `${e.context ?? ''}`.toLowerCase().includes(w))) ?? off.find((e) => e.pressed === false);
        if (pick) {
          await this.browser.send({ kind: 'click', id: pick.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
          await sleep(300, this.abort.signal);
          story.push(`pressed “${labelOf(pick)}” (it asked: ${oneOf})`);
          continue;
        }
      }
      if (!fix.size || attempt === 5) break;
      // Each field fixed the way its error asks.
      const done: string[] = [];
      for (const [id, error] of fix) {
        const e = byId.get(id);
        if (!e) continue;
        const hints = [...errs.fields.map((x) => x.error), ...errs.messages, ...said, ...appeared];
        const n = (tries.get(id) ?? 0) + 1;
        tries.set(id, n);
        // A field it may leave empty that is refused again (a code with a check digit: NHI “LRF7007” taken, the site's
        // own “ZZZ0016” failing its check): left empty after the second refusal — a third try only cost time.
        if (n >= 2 && !e.required && !isDropdown(e) && e.value?.trim()) {
          await this.browser.send({ kind: 'clear', id: e.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
          done.push(`“${labelOf(e) || e.label || e.role}” left empty (not required, its value kept being refused)`);
          continue;
        }
        const v = await this.fixField(e, error, attempt, hints).catch(() => '');
        if (v) done.push(`“${labelOf(e) || e.label || e.role}” → ${v}`);
      }
      story.push(`fixed ${done.length ? done.join('; ') : 'nothing it could change'}`);
      if (!done.length) break;
      const again = await this.read().catch(() => null);
      button = (chosen && again?.elements.find((e) => inPopup(e) && e.role === 'button' && e.name.trim() === chosen.name.trim())) || saveButton(again) || button;
    }
    // The code got stuck (the form still open, nothing more it could fix): the model looks and acts, a few steps.
    if (!saved && !this.abort.signal.aborted) {
      const helped = await this.helpSave(top, button, capture, story.join('. '));
      if (helped) story.push(helped);
    }
    return `Saving “${top.title}” with test values (“${button.name}”): ${story.join('. ')}.`;
  }

  /** Model steps used on the page being read: at most HELP_STEPS a page (the user's cap). */
  private helpUsed = 0;

  /** The model may still help here: there is one, the page has steps left, and the spending limit isn't reached. */
  private mayHelp(): boolean {
    return !!this.client && this.helpUsed < HELP_STEPS && !(this.s.spendLimit > 0 && this.state.spent >= this.spendCap);
  }

  /** Hints for this form: kept with the knowledge base from earlier crawls, and this crawl's own. */
  private hintsFor(form: string): CrawlHint[] {
    const f = form.trim().toLowerCase();
    return [...(this.o.existing?.crawlHints ?? []), ...(this.state.hints ?? [])].filter((h) => h.where.trim().toLowerCase() === f);
  }

  /** What the model did on an earlier crawl to get this form saved, done again by the code — no model call. */
  private async useHints(top: DialogInfo): Promise<string[]> {
    const hints = this.hintsFor(top.title);
    if (!hints.length) return [];
    const done: string[] = [];
    for (const h of hints) {
      const snap = await this.read().catch(() => null);
      const el = (snap?.elements ?? []).find((e) => popupHas(top, e) && !e.disabled && (labelOf(e) || e.label || '').trim().toLowerCase() === h.control.trim().toLowerCase());
      if (!el) continue;
      const hl = this.o.config.settings.highlightActions;
      if (h.action === 'click') {
        if (this.dangerHere(el, `${top.title} ${top.fullText ?? ''}`, top.title)) continue;
        await this.browser.send({ kind: 'click', id: el.id, highlight: hl }).catch(() => undefined);
        done.push(`pressed “${h.control}”`);
      } else if (h.action === 'select' && h.value) {
        const r = await this.browser.send({ kind: 'select', id: el.id, option: h.value, highlight: hl }).catch(async () => ({ selected: (await this.browser.realSelect(el.id, h.value!).catch(() => null)) ?? '' }));
        if (r?.selected) done.push(`“${h.control}” → ${r.selected}`);
      } else if (h.action === 'type' && h.value) {
        this.typed.add(h.value.trim());
        await this.browser.send({ kind: 'type', id: el.id, text: h.value, clear: true, highlight: hl }).catch(() => undefined);
        done.push(`“${h.control}” → ${h.value}`);
      }
      await sleep(250, this.abort.signal);
    }
    return done;
  }

  /** A typed value that is someone's e-mail or phone, not the test ones: refused (sends go to test contacts only). */
  private realContactIn(text: string): string | null {
    const found = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\+?\d[\d ]{6,}\d/g) ?? [];
    return found.find((c) => !isTestContact(c, this.s)) ?? null;
  }

  /**
   * The code couldn't get a form saved: the model looks at the form (its fields, errors, a question over it) and acts,
   * through the code's guard. What it did to get it saved is kept, so the next crawl's code does it without the model.
   */
  private async helpSave(top: DialogInfo, button: ElementInfo, capture: PageCapture, story: string): Promise<string | null> {
    if (!this.mayHelp()) return null;
    this.set({ doing: `Stuck saving “${top.title}” — the model takes a look` });
    this.log(`The code couldn't get “${top.title}” saved — the model takes a look (${HELP_STEPS - this.helpUsed} steps at most).`);
    const hl = this.o.config.settings.highlightActions;
    const where = `${top.title} ${top.fullText ?? top.text ?? ''}`;
    let serverTook = false;
    const page: HelpPage = {
      look: async () => {
        const snap = await this.read().catch(() => null);
        const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
        const form = dialogs.find((d) => d.title === top.title);
        const over = dialogs.filter((d) => d.onTop && d.title !== top.title);
        const els = (snap?.elements ?? []).filter((e) => popupHas(top, e) || over.some((d) => popupHas(d, e))).slice(0, 90);
        const errs = await this.browser.send({ kind: 'formErrors', scope: top.title }).catch(() => ({ fields: [], messages: [] as string[] }));
        const errors = [...errs.fields.map((f) => `“${f.label || 'a field'}”: ${f.error}`), ...errs.messages].slice(0, 10);
        const text = [
          `Pop-up form “${top.title}”: ${(form?.fullText ?? form?.text ?? '').replace(/\s+/g, ' ').slice(0, 1200)}`,
          ...over.map((d) => `Over it, “${d.title}”: ${(d.fullText ?? d.text ?? '').replace(/\s+/g, ' ').slice(0, 400)}`),
          errors.length ? `Errors: ${errors.join(' | ')}` : '',
          'Controls:',
          ...els.map(viewLine),
        ].filter(Boolean);
        return { text: text.join('\n'), elements: els };
      },
      refuse: (a, el) => {
        if (a.kind === 'click_at') return 'no clicking by position on a form';
        if (a.kind === 'key') return null;
        if (!el) return 'not a control of this form';
        if (a.kind === 'type') {
          const real = this.realContactIn(a.text);
          return real ? `“${real}” looks like a real person's contact — use the test e-mail ${this.s.email} or phone ${this.s.phone}` : null;
        }
        if (a.kind === 'select') return null;
        // Its save: the code chose to press it already.
        if (el.id === button.id || labelOf(el).trim() === labelOf(button).trim()) return null;
        return this.dangerHere(el, where, top.title);
      },
      act: async (a, el) => {
        if (a.kind === 'click') await this.browser.send({ kind: 'click', id: el!.id, highlight: hl });
        else if (a.kind === 'type') {
          this.typed.add(a.text.trim());
          await this.browser.send({ kind: 'type', id: el!.id, text: a.text, clear: true, highlight: hl });
        } else if (a.kind === 'select') {
          const r = await this.browser.send({ kind: 'select', id: el!.id, option: a.option, highlight: hl }).catch(async () => ({ selected: (await this.browser.realSelect(el!.id, a.option).catch(() => null)) ?? '' }));
          if (!r?.selected) return `“${a.option}” is not one of its options.`;
        } else if (a.kind === 'key') await this.browser.send({ kind: 'key', key: a.key, ...(el ? { id: el.id } : {}) });
        const settled = await this.browser.send({ kind: 'settle', quietMs: 500, timeoutMs: 5000 }).catch(() => null);
        const calls = await this.browser.apiCallsSince().catch(() => []);
        this.noteApi(capture, calls.map(describeCall), `saving “${top.title}” (the model)`);
        if (calls.some((c) => c.ok && /^(POST|PUT|PATCH)$/i.test(c.method)) && !calls.some((c) => !c.ok)) serverTook = true;
        const said = [...(settled?.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 200), ...calls.filter((c) => !c.ok).map((c) => `the server: ${c.answer}`)].slice(0, 6);
        return said.length ? `Done. It showed: ${said.join(' | ')}` : 'Done.';
      },
      reached: async () => {
        if (serverTook) return true;
        const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 300 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
        return !dialogs.some((d) => d.title === top.title);
      },
    };
    const goal = `Get the pop-up form “${top.title}” saved with test values. The crawler pressed “${labelOf(button)}” but it did not save — ${story.slice(0, 900)}. Fix what the form asks for (its errors, required fields, the examples it gives), then press “${labelOf(button)}” again. Test e-mail ${this.s.email}, test phone ${this.s.phone}.`;
    const r = await modelHelp({ client: this.client!, model: this.model, goal, page, maxSteps: HELP_STEPS - this.helpUsed, signal: this.abort.signal, purpose: 'Crawl: a form the code could not save' });
    this.helpUsed += r.calls;
    const did = r.steps.filter((s) => !s.refused).map((s) => describeStep(s));
    if (r.reached) {
      // Kept: the next crawl's code does these itself (not its save — the code presses that anyway).
      const now = Date.now();
      const hints: CrawlHint[] = [];
      for (const s of r.steps) {
        if (s.refused || !s.el) continue;
        const control = (labelOf(s.el) || s.el.label || '').trim();
        if (!control) continue;
        if (s.action.kind === 'type') hints.push({ where: top.title, control, action: 'type', value: s.action.text, at: now });
        else if (s.action.kind === 'select') hints.push({ where: top.title, control, action: 'select', value: s.action.option, at: now });
        else if (s.action.kind === 'click' && s.el.id !== button.id && control !== labelOf(button).trim()) hints.push({ where: top.title, control, action: 'click', at: now });
      }
      if (hints.length) this.set({ hints: [...(this.state.hints ?? []), ...hints] });
      this.log(`The model got “${top.title}” saved${hints.length ? ` — kept for next time (${hints.length})` : ''}.`, 'ok');
      return `the code got stuck; the model got it saved: ${did.join('; ') || 'pressed it again'}${r.note ? ` (${r.note})` : ''}`;
    }
    this.log(`The model couldn't get “${top.title}” saved${r.note ? `: ${r.note}` : ''}.`, 'warn');
    return `the code got stuck; the model tried${did.length ? ` (${did.join('; ')})` : ''} but it did not save${r.note ? ` — ${r.note}` : ''}`;
  }

  /**
   * A page with nothing the code can read (drawn on a canvas, in a frame it can't reach, an image): the model looks at
   * a screenshot and may open things on it; what it found goes into the page's knowledge.
   */
  private async helpLook(capture: PageCapture, url: string, title: string): Promise<void> {
    if (!this.mayHelp()) return;
    const first = await this.browser.screenshot();
    if (!first) return;
    this.set({ doing: `Nothing on ${pathOf(url)} the code can read — the model looks at a screenshot` });
    this.log(`Nothing on ${pathOf(url)} the code can read — the model looks at a screenshot (${HELP_STEPS - this.helpUsed} steps at most).`);
    let shot: { data: string; scale: number } | null = first;
    const page: HelpPage = {
      look: async () => {
        shot ??= await this.browser.screenshot();
        const snap = await this.read().catch(() => null);
        const els = (snap?.elements ?? []).filter((e) => !this.siteWide(labelOf(e))).slice(0, 40);
        const text = [`Page “${snap?.title || title}” (${pathOf(url)}). The crawler's code reads almost nothing here — it may be drawn on a canvas or in a frame. The screenshot shows it.`, els.length ? 'Controls it can read:' : '', ...els.map(viewLine)].filter(Boolean).join('\n');
        const image = shot?.data ?? null;
        shot = null;
        return { text, elements: els, image };
      },
      refuse: (a, el) => {
        if (a.kind === 'type' || a.kind === 'select') return 'only looking and opening things here — no typing';
        if (a.kind === 'key') return null;
        const name = a.kind === 'click_at' ? a.label : labelOf(el!);
        return this.dangerHere({ ...(el ?? { id: -1, tag: 'button', inViewport: true }), role: el?.role ?? 'button', name } as ElementInfo, url, title);
      },
      act: async (a, el) => {
        const scale = first.scale;
        if (a.kind === 'click_at') await this.browser.realClick(Math.round(a.x * scale), Math.round(a.y * scale), false);
        else if (a.kind === 'click') await this.browser.send({ kind: 'click', id: el!.id, highlight: this.o.config.settings.highlightActions });
        else if (a.kind === 'key') await this.browser.send({ kind: 'key', key: a.key });
        const settled = await this.browser.send({ kind: 'settle', quietMs: 500, timeoutMs: 5000 }).catch(() => null);
        const now = normalizeUrl((await this.browser.currentTab()).url ?? '') ?? url;
        if (now !== url) {
          // It went to another page: queued like a link, and back here.
          if (sameSite(now, this.state.host)) this.enqueue({ url: now, from: { url, title, via: a.kind === 'click_at' ? a.label : labelOf(el!) } });
          await this.browser.navigate(url, this.abort.signal).catch(() => undefined);
          return `It opened another page (${pathOf(now)}) — noted; back on this one.`;
        }
        const added = (settled?.effect?.added ?? []).map((t) => t.trim()).filter((t) => t && t.length < 200).slice(0, 6);
        return added.length ? `Done. It showed: ${added.join(' | ')}` : 'Done.';
      },
      reached: async () => false,
    };
    const goal = 'Find out what this page is for and what its controls do. You may click to open things (menus, tabs, panels) — never to change or delete data. Then call finish: what the page shows, and each control you saw and what it does.';
    const r = await modelHelp({ client: this.client!, model: this.model, goal, page, maxSteps: HELP_STEPS - this.helpUsed, signal: this.abort.signal, purpose: 'Crawl: a page the code could not read' });
    this.helpUsed += r.calls;
    for (const s of r.steps) if (!s.refused) capture.clicks.push(`${describeStep(s)} (the model, from a screenshot): ${s.result}`);
    if (r.note) capture.text = `${capture.text}\n\nSeen on a screenshot (the code could read almost nothing here): ${r.note}`;
    this.log(r.note ? `The model described ${pathOf(url)} from a screenshot.` : `The model could not make out ${pathOf(url)}${r.ended === 'error' ? ' (does this model read pictures?)' : ''}.`, r.note ? 'ok' : 'warn');
  }

  /**
   * The page's own part shows (almost) nothing the code can read: no controls of its own besides the site's menus and
   * little text — or a big canvas or frame fills it with few controls. Then (and only then) a screenshot is worth it.
   */
  private async unreadable(snap: PageSnapshot): Promise<boolean> {
    const own = snap.elements.filter((e) => !this.siteWide(labelOf(e)) && (CLICKABLE.has(e.role) || !NOT_A_FIELD.has(e.role)));
    const frameChars = snap.elements.filter((e) => this.siteWide(labelOf(e))).reduce((n, e) => n + labelOf(e).length + 1, 0);
    const ownText = Math.max(0, (snap.text ?? '').trim().length - frameChars);
    if (own.length < 2 && ownText < 300) return true;
    if (own.length >= 5) return false;
    // A big canvas or frame (a drawn app, a chart board, another site inside): 300×200 px or more and an eighth of the
    // screen — a quarter missed an 800×420 board on a wide screen.
    const tab = await this.browser.currentTab().catch(() => null);
    if (!tab?.id) return false;
    const res = await chrome.scripting
      .executeScript({
        target: { tabId: tab.id },
        func: () =>
          Array.from(document.querySelectorAll('canvas, iframe, embed, object')).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 300 && r.height >= 200 && r.width * r.height >= innerWidth * innerHeight * 0.12 && getComputedStyle(el).visibility !== 'hidden';
          }),
      })
      .catch(() => []);
    return res[0]?.result === true;
  }

  /** One field fixed the way the form's error asks; returns what it holds now ('' when nothing could be done). */
  private async fixField(e: ElementInfo, error: string, attempt: number, hints: string[] = []): Promise<string> {
    const words = `${labelOf(e)} ${e.label ?? ''} ${e.name} ${e.placeholder ?? ''}`;
    this.set({ doing: `Fixing “${labelOf(e) || e.label || e.role}”: ${error.slice(0, 80)}` });
    // A date refused (“A holiday already exists on that date”): another day each try, not the same one again.
    if (isDateField(e)) return this.fillDate(e, attempt * 3);
    // A time (“Appointment window is required” on a session added after the form was filled): a time, never text.
    if (isTimeField(e) && !e.picks && e.tag !== 'select' && !e.options?.length) return this.fillTime(e);
    if (isDropdown(e) || e.tag === 'select' || e.role === 'combobox') {
      const options = (e.options?.length ? e.options : await this.optionsOf(e).catch(() => [])).filter((o) => !PLACEHOLDER_CHOICE.test(o.trim()));
      const pick = options.filter((o) => o.trim() !== (e.value ?? '').trim())[attempt - 1] ?? options[0];
      if (!pick) return '';
      const r = await this.browser.send({ kind: 'select', id: e.id, option: pick, highlight: this.o.config.settings.highlightActions }).catch(() => null);
      return r?.selected ?? (await this.browser.realSelect(e.id, pick).catch(() => null)) ?? '';
    }
    if (e.role === 'checkbox' || e.role === 'switch' || e.role === 'radio') {
      await this.browser.send({ kind: 'click', id: e.id, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
      return 'ticked';
    }
    const current = (e.value ?? '').trim();
    // The form's own example for this field: in its error, its placeholder, or a message that names it (“Location — Use
    // latitude,longitude, e.g. -36.8485,174.7633”); else the only example the form gave at all.
    const name = (labelOf(e) || e.label || '').replace(/\s*\*$/, '').trim().toLowerCase();
    const named = hints.filter((h) => mentions(h, name)).map(exampleIn).find(Boolean);
    const all = [...new Set(hints.map(exampleIn).filter((x): x is string => !!x))];
    const example = exampleIn(error) ?? exampleIn(e.placeholder ?? '') ?? named ?? (all.length === 1 ? all[0] : null);
    let value: string;
    if (/already|exist|duplicate|taken|in use|unique|registered|someone else/i.test(error)) value = uniqueLike(current || example || this.s.text);
    else if (/colou?r|hex/i.test(`${words} ${error}`)) value = ['#2563EB', '#16A34A', '#D97706', '#7C3AED'][attempt - 1] ?? '#2563EB';
    else if (example) value = example === current ? uniqueLike(example) : example;
    else if (/e-?mail/i.test(`${words} ${error}`)) value = `test+${Date.now().toString(36)}@test.com`;
    else if (/phone|mobile|\btel\b/i.test(`${words} ${error}`)) value = `021${String(Date.now()).slice(-7)}`;
    else if (/number|digit|numeric|integer|amount|\d/i.test(error)) value = String(10 + attempt);
    else value = current ? uniqueLike(current) : dummyFor({ ...e, value: '' }, this.s) ?? this.s.text;
    if (current) await this.browser.send({ kind: 'clear', id: e.id, highlight: false }).catch(() => undefined);
    this.typed.add(value.trim());
    await this.browser.send({ kind: 'type', id: e.id, text: value, clear: true, highlight: this.o.config.settings.highlightActions }).catch(() => undefined);
    return value;
  }

  /** A drawer or pop-up left open over the page: closed before anything on the page is clicked. */
  private async closeLeftOpen(pageUrl: string) {
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 100 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    const open = dialogs.filter((d) => !this.partOfPage.has(`${pageUrl}|${d.title}`));
    if (!open.length) return;
    const top = open.find((d) => d.onTop) ?? open[open.length - 1];
    this.set({ doing: `Closing “${top.title || 'a pop-up'}” before going on with the page` });
    await this.closePopup(top, pageUrl);
    const { dialogs: still } = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    for (const d of still) this.partOfPage.add(`${pageUrl}|${d.title}`);
  }

  private async closePopup(d: DialogInfo, pageUrl: string) {
    if (d.close) await this.browser.send({ kind: 'click', id: d.close.id, highlight: false }).catch(() => undefined);
    else await this.browser.send({ kind: 'key', key: 'Escape' }).catch(() => undefined);
    await sleep(350, this.abort.signal);
    const { dialogs } = await this.browser.send({ kind: 'dialogs', waitMs: 200 }).catch(() => ({ dialogs: [] as DialogInfo[] }));
    if (dialogs.length) {
      // A pop-up that will not close (or asks “discard changes?”): the page is opened again.
      await this.browser.navigate(pageUrl, this.abort.signal);
      await sleep(400, this.abort.signal);
    }
  }

  /** A tab the click opened: this site's → queued and closed; another site's → kept, for a crawl of its own. */
  private async newTab(tab: chrome.tabs.Tab, via: string): Promise<string> {
    await sleep(1200, this.abort.signal);
    const now = (await chrome.tabs.get(tab.id!).catch(() => null)) ?? tab;
    const raw = now.url || now.pendingUrl || '';
    // A PDF or a file the button opened (a “blob:” report, an export): written down, and its tab closed — the user
    // found two PDF tabs left open after a crawl.
    if (isFileUrl(raw) || !/^https?:/i.test(raw)) {
      const agentTab0 = this.browser.currentTabId;
      if (agentTab0 !== null) await chrome.tabs.update(agentTab0, { active: true }).catch(() => undefined);
      await chrome.tabs.remove(tab.id!).catch(() => undefined);
      return /pdf/i.test(raw) || /^blob:/i.test(raw) ? 'opens a PDF / document in a new tab' : 'opens a file or a blank tab (closed)';
    }
    const url = normalizeUrl(raw) ?? '';
    const agentTab = this.browser.currentTabId;
    if (agentTab !== null) await chrome.tabs.update(agentTab, { active: true }).catch(() => undefined);
    if (url && sameSite(url, this.state.host)) {
      this.enqueue({ url, from: { url: this.state.current?.url ?? '', title: this.state.current?.title ?? '', via: `“${via}”` } });
      await chrome.tabs.remove(tab.id!).catch(() => undefined);
      return `opens ${pathOf(url)} in a new tab`;
    }
    if (url) this.addOtherSite({ host: hostOf(url), url, tabId: tab.id ?? null });
    return `opens another site in a new tab (${url ? hostOf(url) : 'a new tab'}) — it gets its own knowledge base`;
  }

  private addOtherSite(o: OtherSite) {
    if (!o.host || o.host === this.state.host || this.state.otherSites.some((s) => s.host === o.host)) return;
    this.set({ otherSites: [...this.state.otherSites, o] });
    this.log(`Another site opened: ${o.host}. You can learn it after this one.`);
  }

  // ---------- Session

  /** The site sent the crawler to its sign-in page (or shows a sign-in form where a page was). */
  private async sessionGone(url: string, wanted: string): Promise<boolean> {
    const login = (u: string) => isLoginUrl(u) || (!!this.loginPage && templateOf(u) === this.loginPage);
    if (login(url) && !login(wanted)) return true;
    return !login(wanted) && (await this.looksSignedOut());
  }

  private async looksSignedOut(): Promise<boolean> {
    const snap = await this.browser.send({ kind: 'snapshot', mode: 'overview', maxElements: 60, maxTextChars: 600 }).catch(() => null);
    if (!snap) return false;
    // A sign-in form (a password field) on a page that is little else — no menus, few controls — in any language.
    const password = snap.elements.some((e) => e.type === 'password');
    const links = snap.elements.filter((e) => e.role === 'link').length;
    return password && snap.elements.length < 25 && links < 8;
  }

  private async waitForLogin(url: string, first: boolean) {
    if (!first) {
      const minutes = Math.max(1, Math.round((Date.now() - this.signedInAt) / 60_000));
      this.notes.push(`The session ended after about ${minutes} minute(s) of use: the site showed its sign-in page (${pathOf(url)}).`);
      this.log(`Signed out (after about ${minutes} min). Sign in again, then press Resume.`, 'warn');
    } else this.log('Sign in to the site in this tab, then press Resume.', 'warn');
    await this.browser.setPresence(false);
    const answer = await this.ask({ kind: 'session', url, first });
    if (answer !== 'resume') {
      this.stopping = true;
      throw new Error(first ? 'Sign in first, then start again.' : 'Stopped: the session ended.');
    }
    this.signedInAt = Date.now();
    await this.browser.setPresence(true);
  }

  // ---------- Writing

  private async writeLoop() {
    for (;;) {
      // Cancelled while waiting: out at once (an aborted sleep rejects at once, and the wait would spin and freeze the panel).
      while (!this.writeQueue.length) {
        if (this.abort.signal.aborted) return;
        await sleep(300, this.abort.signal).catch(() => undefined);
      }
      if (this.abort.signal.aborted) return;
      const page = this.writeQueue.shift();
      if (!page) return;
      const written = await this.call(pagePrompt(page, this.budget, this.knownTitles()), `Writing knowledge: ${page.title || pathOf(page.url)}`);
      if (written) this.addWritten(written.entries, written.neverClick, page.url, page);
      if (written) this.written.add(captureKey(page));
      this.set({ writing: { done: this.state.writing.done + 1, total: this.state.writing.total } });
    }
  }

  private async writeSite() {
    if (!this.state.pages.length) return;
    this.set({ doing: 'Writing the site map and workflows…' });
    const known = this.state.proposals.map((p) => `${p.kind}: ${p.title} — ${p.content.split('\n')[0].slice(0, 120)}`);
    const pages = this.state.pages.map((p) => ({ title: p.title, url: p.url, via: this.vias.get(p.url) || undefined, menu: this.menuPaths.get(p.url) }));
    const written = await this.call(sitePrompt(this.state.siteName, pages, known, this.notes, this.budget), 'Writing the site map and workflows');
    if (written) this.addWritten(written.entries, written.neverClick, this.state.startUrl);
  }

  private addWritten(entries: { kind: ProposedEntry['kind']; title: string; content: string; trigger?: string }[], never: string[], source: string, page?: PageCapture) {
    // Never the crawl's own test records (“Delete Ctdrqtg Gujn?”), nor the one record a page shows (“jane doe
    // page”): the knowledge is about the kinds of things, and names would go to the model with every call.
    const madeUp = this.madeUpValues();
    const record = page ? recordNameOf(page) : '';
    const generic = record ? `${templateName(page!.template || pathOf(page!.url))} record` : '';
    const clean = entries.map((e) => {
      let title = withoutValues(e.title, madeUp, '').replace(/\s+/g, ' ').trim();
      let content = withoutValues(e.content, madeUp, 'a test value');
      if (record) {
        title = withoutValues(title, [record], generic).replace(/\s+/g, ' ').trim();
        content = withoutValues(content, [record], `the ${generic.toLowerCase()}`);
      }
      return { ...e, title: title || e.title, content, ...(e.trigger !== undefined ? { trigger: withoutValues(e.trigger, madeUp, 'a test value') } : {}) };
    });
    const proposals = addProposals(this.state.proposals, clean.map((e) => ({ ...e, source })), this.o.existing?.entries ?? []);
    const neverClick = [...this.state.neverClick];
    for (const n of never) if (!neverClick.some((x) => x.toLowerCase() === n.toLowerCase())) neverClick.push(n);
    this.set({ proposals, neverClick });
  }

  /** Rules the crawl itself showed: the session's length, the controls that need the user's OK. */
  private addCrawlRules() {
    const entries: { kind: 'rule'; title: string; content: string }[] = [];
    if (this.notes.some((n) => n.startsWith('The session ended'))) {
      entries.push({
        kind: 'rule',
        title: 'Session expires',
        content: `${this.notes.filter((n) => n.startsWith('The session ended')).join('\n')}\nWhen the sign-in page shows, stop and ask the user to sign in again, then carry on where you were.`,
      });
    }
    // The controls' names, not the crawl's own keys for them (“/patients|reset”, “*invite user” reached the knowledge).
    const asked = controlNames([...[...this.clickedNames.entries()].filter(([, v]) => v.endsWith('not clicked')).map(([k]) => k), ...this.changesData]);
    const old = this.o.existing?.entries.find((e) => e.kind === 'rule' && e.title === 'Controls that change data');
    const all = mergedControls(old?.content, asked);
    if (all) {
      entries.push({ kind: 'rule', title: 'Controls that change data', content: `These controls delete, save, send or sign out — ask the user before clicking them: ${all.slice(0, 120).map((a) => `“${a}”`).join(', ')}.` });
    }
    // Each form's field formats, from what the fields themselves show — written here, not left to the model, which
    // dropped OctansCare's “Location (latitude,longitude)” from a page entry it shortened.
    // Forms with the same fields (New and Edit practice member) share one rule.
    const byContent = new Map<string, string[]>();
    for (const [form, lines] of this.formats) {
      const content = [...lines.values()].join('\n');
      byContent.set(content, [...(byContent.get(content) ?? []), form]);
    }
    for (const [content, forms] of byContent) {
      entries.push({ kind: 'rule', title: `${forms.join(' / ')} — field formats`, content: `What these fields take (from the form's own examples and messages):\n${content}` });
    }
    // Each form's required fields, one rule per form under the same title every crawl — joined with what earlier
    // crawls found (a field this crawl filled before saving shows no error, but it is still required).
    for (const [form, r] of this.required) {
      const content = requiredFieldsText(form, r.fields, r.said, this.o.existing?.entries.find((e) => e.kind === 'rule' && normTitleOf(e.title) === normTitleOf(`${form} — required fields`))?.content);
      if (content) entries.push({ kind: 'rule', title: `${form} — required fields`, content });
    }
    // What each pop-up's buttons did, as the crawl saw them — written here, not left to the model (“Search NHI”
    // and “Save & Add More” never reached the knowledge).
    for (const [form, lines] of this.popupButtonLines) {
      if (!lines.size) continue;
      entries.push({
        kind: 'rule',
        title: `${form} — what its buttons do`,
        content: `What each button of “${form}” did when the crawl tried it:\n${[...lines].map(([b, o]) => `- “${b}”: ${o}`).join('\n')}`,
      });
    }
    if (entries.length) this.addWritten(entries, [], this.state.startUrl);
    // A field its save said is required (“Category is required”) is required in the map, though its label had no “*”.
    for (const [form, r] of this.required)
      for (const line of r.fields.values()) {
        const name = line.match(/^- "([^"]+)" \(required\)/)?.[1];
        if (name && this.formFields.get(form)?.has(fieldName(name).toLowerCase())) noteField(this.formFields, form, { name, kind: 'other', required: true });
      }
    if (this.formFields.size) this.set({ forms: schemasOf(this.formFields) });
    this.reportCoverage();
  }

  /**
   * Entries of the knowledge base from earlier crawls that this one could not find again: their page is gone (it now
   * opens another, or says “not found”), or — a page entry this crawl did not write again — the buttons and fields it
   * names are not on its page any more. Shown in the review; a gone page's own entry is set to be removed.
   */
  private findStale() {
    const kb = this.o.existing;
    if (!kb?.entries.length || this.o.mode === 'replace') return;
    let origin = '';
    try {
      origin = new URL(this.state.startUrl).origin;
    } catch {
      return;
    }
    const seen = new Map<string, string>();
    for (const c of this.state.captures) {
      const t = c.template.split('#')[0];
      const all = [c.title, ...c.headings, c.text, ...c.controls, ...c.clicks, ...c.dialogs, ...c.fields].join('\n').toLowerCase();
      seen.set(t, `${seen.get(t) ?? ''}\n${all}`);
    }
    const rewritten = new Set(this.state.proposals.map((p) => entryKey(p.kind, p.title)));
    const stale: StaleEntry[] = [];
    for (const e of kb.entries) {
      // What the user wrote in a file, or what this crawl wrote again, is not stale.
      if (e.source === 'md' || e.source === 'hand' || rewritten.has(entryKey(e.kind, e.title))) continue;
      const paths = [...new Set(e.content.match(/(?<![\w.:/])\/[\w\-./%]*[\w\-%]/g) ?? [])].slice(0, 6);
      const templates = paths.map((p) => templateOf(origin + p));
      const goneWhy = templates.map((t) => this.gone.get(t)).find(Boolean);
      if (goneWhy) {
        stale.push({ entryId: e.id, title: e.title, kind: e.kind, why: `its page is gone — ${goneWhy}`, remove: e.kind === 'page' || e.kind === 'navigation' });
        continue;
      }
      if (e.kind !== 'page') continue;
      const page = templates.find((t) => seen.has(t));
      if (!page) continue;
      const text = seen.get(page)!;
      const names = [...new Set([...e.content.matchAll(/[“"]([^”"\n]{2,40})[”"]/g)].map((m) => m[1].trim()))].filter((n) => !/^(\/|https?:)/.test(n));
      const missing = names.filter((n) => !text.includes(n.toLowerCase()));
      // Most of them missing is more likely a page read differently than a page changed: not said.
      if (missing.length && missing.length <= Math.max(1, names.length * 0.6)) {
        stale.push({ entryId: e.id, title: e.title, kind: e.kind, why: `not on its page any more: ${missing.slice(0, 8).map((n) => `“${n}”`).join(', ')}`, remove: false });
      }
    }
    if (!stale.length) return;
    this.set({ stale });
    this.log(`${stale.length} entr${stale.length === 1 ? 'y' : 'ies'} from before could not be found again — see “Not found any more” in the review.`, 'warn');
  }

  /** What was seen, clicked and left (and why): in the log and shown with the review — nothing left without saying. */
  private reportCoverage() {
    const left = [...this.cov.left].map(([why, names]) => ({ why, names: [...names] })).sort((a, b) => b.names.length - a.names.length);
    const coverage: CrawlCoverage = { seen: this.cov.seen, clicked: this.cov.clicked, known: this.cov.known, left };
    const notClicked = left.reduce((n, l) => n + l.names.length, 0);
    this.set({ coverage });
    this.log(`Coverage: ${coverage.seen} controls seen, ${coverage.clicked} clicked${notClicked ? `, ${notClicked} left: ${left.map((l) => `${l.why} (${l.names.length})`).join('; ')}` : ' — nothing left'}.`, notClicked ? 'warn' : 'ok');
    if (this.queue.length) this.log(`${this.queue.length} page${this.queue.length === 1 ? '' : 's'} found but not visited (a limit or Stop): ${this.queue.slice(0, 8).map((q) => pathOf(q.url)).join(', ')}${this.queue.length > 8 ? '…' : ''}`, 'warn');
  }

  /** One model call, retried; when the model can't be reached the user chooses: try again, or go on without it. */
  private async call(messages: ReturnType<typeof pagePrompt>, purpose: string) {
    // The spending limit: reached, the user says whether it may spend as much again.
    if (this.writingStopped) return null;
    if (this.s.spendLimit > 0 && this.state.spent >= this.spendCap) {
      const answer = this.s.unattended ? 'finish' : await this.ask({ kind: 'budget', spent: this.state.spent, limit: this.spendCap });
      if (answer !== 'more') {
        this.writingStopped = true;
        this.log(`Stopped writing at ${this.state.spent.toFixed(2)} (the spending limit). What was written so far is kept.`, 'warn');
        return null;
      }
      this.spendCap += this.s.spendLimit;
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.client!.chat({ model: this.model, messages, tools: [], temperature: 0.2, signal: this.abort.signal, purpose });
        const written = parseWritten(res.content);
        if (!written.entries.length && attempt === 0) {
          // A reply that wasn't JSON: asked once more, plainly.
          messages = [...messages, { role: 'assistant', content: res.content.slice(0, 2000) }, { role: 'user', content: 'Answer again with the JSON object only, as described.' }];
          continue;
        }
        return written;
      } catch (err) {
        if (this.abort.signal.aborted) return null;
        if (attempt < 2) {
          await sleep(attempt === 0 ? 3000 : 10_000, this.abort.signal).catch(() => undefined);
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        this.log(`The model did not answer: ${message}`, 'warn');
        if (this.s.unattended) return null; // on its own: this page goes unwritten, the rest go on
        const answer = await this.ask({ kind: 'model', error: message });
        if (answer === 'retry') {
          attempt = -1;
          continue;
        }
        return null;
      }
    }
  }

  // ---------- Plumbing

  private ask(p: NewPrompt): Promise<CrawlAnswer> {
    if (this.abort.signal.aborted) return Promise.resolve('finish');
    const prompt = { ...p, id: uid('ask_') } as CrawlPrompt;
    this.set({ prompts: [...this.state.prompts, prompt] });
    // Time spent waiting for the answer is not exploring time.
    const since = Date.now();
    return new Promise((resolve) =>
      this.resolvers.set(prompt.id, (a) => {
        this.waitedMs += Date.now() - since;
        resolve(a);
      }),
    );
  }

  private async gate() {
    if (this.abort.signal.aborted) throw new Error('cancelled');
    if (this.paused) {
      const since = Date.now();
      while (this.paused) await new Promise<void>((r) => (this.resumeWait = r));
      this.waitedMs += Date.now() - since;
    }
    if (this.abort.signal.aborted) throw new Error('cancelled');
    // Every field and click passes here: the minutes shown keep up while a long page is read.
    if (this.state.phase === 'exploring') this.tick();
  }

  private log(text: string, tone?: 'warn' | 'ok') {
    this.set({ log: [...this.state.log, { at: Date.now(), text, ...(tone ? { tone } : {}) }].slice(-MAX_LOG) });
  }

  private set(patch: Partial<CrawlState>) {
    const phaseBefore = this.state.phase;
    this.state = { ...this.state, ...patch };
    this.o.onState(this.state);
    this.keep(this.state.phase !== phaseBefore);
  }

  /**
   * What was read and written, kept in the browser's storage (every few seconds, and at once when the phase changes):
   * a closed panel or a reloaded extension loses nothing — the crawl is opened again from there.
   */
  /** Its knowledge was saved (or it was thrown away): never kept in storage again — a save waiting is dropped too. */
  stopKeeping() {
    this.forgotten = true;
    if (this.keepTimer) clearTimeout(this.keepTimer);
    this.keepTimer = null;
  }

  private forgotten = false;

  private keep(now: boolean) {
    // Kept from the first page on: a page takes a minute or more, and its queue is already the way through the site.
    const exploring = (this.state.phase === 'exploring' || this.state.phase === 'paused') && (this.queue.length > 0 || !!this.visiting);
    if (this.forgotten || !KEPT_PHASES.has(this.state.phase) || !this.state.host || (!this.state.captures.length && !exploring)) return;
    // At most every 3 s while it works — a save waiting is not put off by the next change (that starved it while the
    // crawl kept changing) — and at once when the phase changes.
    if (now) {
      if (this.keepTimer) clearTimeout(this.keepTimer);
      this.keepTimer = null;
      void saveCrawl(this.saved()).catch(() => undefined);
      return;
    }
    if (this.keepTimer) return;
    this.keepTimer = setTimeout(() => {
      this.keepTimer = null;
      if (this.forgotten) return;
      void saveCrawl(this.saved()).catch(() => undefined);
    }, 3000);
  }

  private saved(): SavedCrawl {
    const s = this.state;
    return {
      id: s.id, host: s.host, siteName: s.siteName, startUrl: s.startUrl, model: s.model,
      phase: s.phase, pagesDone: s.pagesDone, captures: s.captures, pages: s.pages, proposals: s.proposals,
      neverClick: s.neverClick, otherSites: s.otherSites, spent: s.spent, startedAt: s.startedAt,
      stale: s.stale ?? [],
      hints: s.hints ?? [],
      written: [...this.written], notes: this.notes, savedAt: Date.now(),
      ...(s.phase === 'exploring' || s.phase === 'paused' ? { explore: this.exploreState() } : {}),
      base: this.o.base ?? null,
      mode: this.o.mode ?? 'update',
      overrides: this.o.overrides ?? {},
    };
  }

  /**
   * A crawl kept in storage, opened again: what was read is shown (exploring can't go on — its place in the site is
   * gone), and writing goes on with the pages not written yet; written entries are kept for review.
   */
  async restore(saved: SavedCrawl): Promise<CrawlState> {
    this.written = new Set(saved.written ?? []);
    this.notes = [...(saved.notes ?? [])];
    for (const c of saved.captures) if (c.from) this.vias.set(c.url, `${c.from.title || pathOf(c.from.url)} › ${c.from.via}`);
    // Kept while exploring, with its place in the site: it carries on exploring from there, once the user says so.
    const e = saved.explore;
    if (e && (saved.phase === 'exploring' || saved.phase === 'paused') && (e.queue.length || e.visiting)) return this.carryOn(saved, e);
    const review = saved.phase === 'review';
    this.set({
      id: saved.id, host: saved.host, siteName: saved.siteName, startUrl: saved.startUrl, model: saved.model,
      pagesDone: saved.pagesDone, captures: saved.captures, pages: saved.pages, proposals: saved.proposals,
      neverClick: saved.neverClick, otherSites: saved.otherSites ?? [], spent: saved.spent ?? 0, startedAt: saved.startedAt,
      hints: saved.hints ?? [],
      stale: saved.stale ?? [],
      phase: review ? 'review' : 'explored', prompts: [], current: null,
      writing: { done: this.written.size, total: saved.captures.length },
      doing: review ? 'Review what was learned, then save.' : `Opened again: ${saved.pagesDone} pages read${this.written.size ? `, ${this.written.size} written` : ''}. Write the knowledge base when ready.`,
    });
    this.log(`Opened the crawl kept from ${new Date(saved.savedAt).toLocaleString()} — nothing was lost.`, 'ok');
    if (review) return this.state;
    try {
      this.setupModel();
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : String(err) });
    }
    // Its spending so far counts toward the limit.
    while (this.spendCap > 0 && this.spendCap <= this.state.spent) this.spendCap += this.s.spendLimit;
    // Writing as it explores: opened again, it goes on writing at once; otherwise it waits for Write.
    if (!this.s.writeWhileExploring) await new Promise<void>((resolve) => (this.goWrite = resolve));
    if (this.abort.signal.aborted) return this.state;
    const left = this.state.captures.filter((c) => !this.written.has(captureKey(c)));
    this.writeQueue.push(...left);
    this.writer = this.writeLoop();
    return this.finishWriting();
  }

  /** A crawl kept while exploring, opened again: paused where it was; Resume carries on with its queue. */
  private async carryOn(saved: SavedCrawl, e: ExploreState): Promise<CrawlState> {
    // The page being read when it stopped is read again: it isn't counted twice.
    const captured = new Set(saved.captures.map((c) => c.url));
    const redo = e.visiting && !captured.has(e.visiting.url) ? e.visiting.url : null;
    const pages = redo ? saved.pages.filter((p) => p.url !== redo) : saved.pages;
    this.set({
      id: saved.id, host: saved.host, siteName: saved.siteName, startUrl: saved.startUrl, model: saved.model,
      pagesDone: Math.max(0, saved.pagesDone - (saved.pages.length - pages.length)), captures: saved.captures, pages, proposals: saved.proposals,
      neverClick: saved.neverClick, otherSites: saved.otherSites ?? [], spent: saved.spent ?? 0, startedAt: saved.startedAt,
      hints: saved.hints ?? [],
      stale: saved.stale ?? [],
      prompts: [], current: null, phase: 'paused',
      writing: { done: this.written.size, total: saved.captures.length },
    });
    this.takeExploreState(e, captured);
    this.paused = true;
    this.set({ doing: `Opened again: ${this.state.pagesDone} pages read, ${this.queue.length} waiting. Open the site in this tab (signed in), then press Resume to carry on.` });
    this.log(`Opened the crawl kept from ${new Date(saved.savedAt).toLocaleString()} — it carries on from where it was.`, 'ok');
    try {
      this.setupModel();
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : String(err) });
    }
    while (this.spendCap > 0 && this.spendCap <= this.state.spent) this.spendCap += this.s.spendLimit;
    // Pages read but not written yet: written while it explores (or all at the end, when the settings say so).
    if (this.s.writeWhileExploring) {
      this.writeQueue.push(...this.state.captures.filter((c) => !this.written.has(captureKey(c))));
      this.writer = this.writeLoop();
    }
    return this.exploreThenWrite(async () => {
      await this.gate();
      await this.browser.setPresence(true);
      this.signedInAt = Date.now();
      await this.explore();
      this.log(this.stopping ? 'Exploring stopped.' : 'Every page found has been visited.', 'ok');
      await this.browser.setPresence(false);
    });
  }
}

function controlLine(e: ElementInfo): string {
  const name = e.name?.trim() || e.label || e.placeholder || '';
  if (!name && !e.href) return '';
  const bits = [`${e.role} “${name}”`];
  if (e.href) bits.push(`→ ${e.href}`);
  if (e.hasMenu) bits.push('(opens a menu)');
  if (e.options?.length) bits.push(`options: ${e.options.slice(0, 10).join(', ')}`);
  if (e.context) bits.push(`(in ${e.context.slice(0, 60)})`);
  return bits.join(' ');
}

function dialogLine(d: DialogInfo): string {
  return `“${d.title || 'Pop-up'}”: ${(d.text || '').replace(/\s+/g, ' ').slice(0, 300)}${d.form?.length ? `\n  fields: ${d.form.slice(0, 15).join('; ')}` : ''}`;
}

/**
 * Month and weekday names, long and short, in the browser's languages and English — from the browser's own
 * calendar data, so a site in any of them reads “12 Nov” and “19 Nov” as the same screen.
 */
const DATE_WORDS: RegExp = (() => {
  const langs = [...new Set([...(typeof navigator !== 'undefined' ? navigator.languages ?? [] : []), 'en'])];
  const words = new Set<string>();
  for (const lang of langs) {
    try {
      for (const style of ['long', 'short'] as const) {
        const month = new Intl.DateTimeFormat(lang, { month: style });
        const day = new Intl.DateTimeFormat(lang, { weekday: style });
        for (let i = 0; i < 12; i++) words.add(month.format(new Date(2026, i, 1)).toLowerCase().replace(/\.$/, ''));
        for (let i = 0; i < 7; i++) words.add(day.format(new Date(2026, 0, 4 + i)).toLowerCase().replace(/\.$/, ''));
      }
    } catch {
      /* a language the browser has no calendar for */
    }
  }
  const list = [...words].filter((w) => w.length > 1).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}])(${list.join('|')})(?![\\p{L}])`, 'giu');
})();

/** Headings without their dates and numbers: the same screen on another day is the same screen. */
const plainHeadings = (headings: string[]) =>
  headings
    .map((h) => h.toLowerCase().replace(DATE_WORDS, '').replace(/[\d/.,:\-–]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** What makes one screen another: its title and headings, without dates and counts. */
export function screenSignature(s: Pick<PageSnapshot, 'title' | 'headings'>): string {
  return `${s.title.toLowerCase().replace(/[\d]+/g, '')}|${plainHeadings(s.headings).slice(0, 6).join('|')}`;
}

/**
 * The page shows another screen now: other headings, or mostly other words in its text — a sidebar folding changes
 * the controls' labels but not the page's words.
 */
function differs(after: PageSnapshot, before: PageCapture): boolean {
  const h1 = plainHeadings(after.headings).join('|');
  if (h1 && h1 !== plainHeadings(before.headings).join('|')) return true;
  const lines = (t: string) => new Set(t.split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l.length > 3 && !/^\d/.test(l)));
  const now = lines(after.text);
  const was = lines(before.text);
  if (now.size < 5 || was.size < 5) return false;
  let same = 0;
  for (const l of now) if (was.has(l)) same++;
  return same / Math.max(now.size, was.size) < 0.5;
}

/** Which row of a table or grid a control is in (0: none). */
export function rowOf(e: Pick<ElementInfo, 'context'>): number {
  return Number(/(?:^|\b)row (\d+)/i.exec(e.context ?? '')?.[1] ?? 0);
}

/** A control's name — an icon with none is called after its kind and where it is. */
/** An id a UI library generates for an element (“mantine-7h7thhc5z”, “radix-:r1:”, “react-select-3-input”), not a name. */
export const GENERATED_NAME = /^(?:[a-z]+[-_:])+(?=[a-z0-9:_-]*\d)[a-z0-9:_-]{4,}$/i;

export function labelOf(e: Pick<ElementInfo, 'name' | 'label' | 'placeholder' | 'role' | 'tag' | 'context'>): string {
  const name = (e.name || e.label || e.placeholder || '').trim();
  if (name && !GENERATED_NAME.test(name)) return name;
  if (e.role !== 'button' && e.role !== 'clickable' && e.role !== 'menuitem') return '';
  const where = e.context ? ` in ${e.context.replace(/[“”"]/g, '').slice(0, 40)}` : '';
  return `unnamed icon (${e.tag})${where}`;
}

/** What a control does wherever it is: it opens a page, a menu, another tab, or was not clicked. */
export const sharedOutcome = (o: string) => /^(opens the page|opens a menu|goes to|opens another site|opens \/|shows the “)/.test(o) || o.includes('not clicked');

/** Lines seen while scrolling that the page's text did not have (lists that draw only the rows on screen). */
function addScrolledText(c: PageCapture, scrolled: { boxes: number; lines: string[] }) {
  if (!scrolled.lines.length) return;
  const have = new Set(c.text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()));
  const extra = scrolled.lines.filter((l) => !have.has(l));
  if (extra.length) c.text = `${c.text}\n\n[More seen while scrolling]\n${extra.join('\n')}`;
  if (scrolled.boxes > 1) c.headings = [...c.headings, `(page has ${scrolled.boxes} scrolling areas, all read)`];
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}${u.hash}` || '/';
  } catch {
    return url;
  }
}

const withScheme = (s: string) => (/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);

/** Most model calls on one page, where the code got stuck (the user's cap): then the page is left, and the log says so. */
/** A page that says it isn't there. */
const NOT_FOUND = /\b(404|page not found|not found|page (?:does not|doesn't) exist|no longer (?:exists|available))\b/i;

const HELP_STEPS = 8;

/** A step the model took, in a line. */
function describeStep(s: HelpStep): string {
  const name = s.el ? `“${labelOf(s.el) || s.el.label || s.el.role}”` : '';
  switch (s.action.kind) {
    case 'click':
      return `pressed ${name}`;
    case 'type':
      return `${name} → ${s.action.text}`;
    case 'select':
      return `${name} → ${s.action.option}`;
    case 'key':
      return `pressed the ${s.action.key} key`;
    case 'click_at':
      return `clicked “${s.action.label}”`;
  }
}
