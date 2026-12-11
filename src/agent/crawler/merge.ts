import type { AppConfig, CrawledPage, CrawlHint, KnowledgeBase, KnowledgeEntry, KnowledgeKind } from '@/shared/types/config';
import { matchesSite, uid } from '@/shared/utils';

/**
 * Knowledge the crawler proposes, before the user reviews it. `selected` is the user's tick; `update` says an entry
 * of the same kind and title is in the knowledge base already (saving replaces its text).
 */
export interface ProposedEntry {
  id: string;
  kind: KnowledgeKind;
  title: string;
  content: string;
  trigger?: string;
  /** The page it was learned on. */
  source: string;
  selected: boolean;
  update?: boolean;
}

import { entryKey, normTitle, withoutDuplicates } from '@/shared/utils/knowledgeKeys';
import { crawlTitle, DOCUMENT_VIEWER } from './generic';
export { entryKey, withoutDuplicates };

/** The gathered knowledge base for this address, if there is one that is on. */
export function knowledgeBaseFor(config: Pick<AppConfig, 'knowledgeBases'>, url: string): KnowledgeBase | undefined {
  if (!url) return undefined;
  return (config.knowledgeBases ?? []).find((kb) => kb.enabled && kb.sites.length > 0 && matchesSite(url, kb.sites));
}

/** The host a crawl of this address is about (no `www.`). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function newKnowledgeBase(startUrl: string, name?: string, now = Date.now()): KnowledgeBase {
  const host = hostOf(startUrl);
  return { id: uid('kbase_'), name: name || host || 'Website', sites: host ? [host] : [], startUrl, enabled: true, entries: [], neverClick: [], pages: [], createdAt: now, updatedAt: now };
}

/** Words a model adds to a title that don't change what it is about (“Sidebar toggle behavior” is “Sidebar toggle”). */
const FILLER = new Set(['the', 'a', 'an', 'of', 'and', 'on', 'in', 'to', 'for', 'behavior', 'behaviour', 'how', 'works', 'rule', 'rules', 'note', 'notes']);
const topicWords = (title: string) => new Set(normTitle(title).split(' ').filter((w) => w && !FILLER.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));

/** Two titles about the same thing: the same words, give or take filler and plurals (or nearly all of them). */
export function sameTopic(a: string, b: string): boolean {
  if (normTitle(a) === normTitle(b)) return true;
  const x = topicWords(a);
  const y = topicWords(b);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.75;
}

/** Longest an entry grows by joining (one page's entry reached 13,190 characters, crawl after crawl). */
export const MAX_ENTRY = 4000;

/** Lines of `extra` that `base` does not have yet, appended to it — while it stays under MAX_ENTRY. */
export function joinContent(base: string, extra: string, max = MAX_ENTRY): string {
  const have = new Set(base.split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean));
  let out = base.trim();
  for (const l of extra.split('\n')) {
    if (!l.trim() || have.has(l.trim().toLowerCase())) continue;
    if (out.length + l.length + 1 > max) break;
    out += `\n${l}`;
    have.add(l.trim().toLowerCase());
  }
  return out;
}

/**
 * Adds new proposals to the list so far: the same kind and title is one entry (its text grows with lines it did not
 * have). Marks which ones update an entry of the knowledge base.
 */
/** A rule the crawl writes itself, one per form or page. */
export const OWN_RULE = /\s[—-]\s(what its buttons do|field formats|required fields)\s*$/i;

/**
 * A rule the model titled as a form's requirements (“New practice member requirements”, “Required fields for practice
 * members”): the crawl writes each form's “— required fields” rule itself, so the model's is not kept as one more.
 */
export const MODEL_REQUIREMENTS = /\brequirements?\b|\brequired fields?\b/i;

export function addProposals(list: ProposedEntry[], incoming: Omit<ProposedEntry, 'id' | 'selected' | 'update'>[], existing: KnowledgeEntry[] = []): ProposedEntry[] {
  const out = [...list];
  const have = new Set(existing.map((e) => entryKey(e.kind, e.title)));
  for (const given of incoming) {
    if (!given.title.trim() || !given.content.trim()) continue;
    // The kind of screen, never one record of it: a file's name, a count glued on, a record's number, a person, the
    // testers' own records — one entry for all of them, not one per record (generic.ts `crawlTitle`).
    const title = crawlTitle(given.kind, given.title);
    const file = title.startsWith(`${DOCUMENT_VIEWER} — `) ? given.title.replace(/\s[—-]\s(what its buttons do|field formats|required fields)\s*$/i, '').trim() : '';
    const raw = title === given.title ? given : { ...given, title, content: file ? given.content.split(file).join('the document') : given.content };
    // The model's own “… requirements” rule: the code's “<Form> — required fields” is the one kept.
    if (raw.kind === 'rule' && !OWN_RULE.test(raw.title) && MODEL_REQUIREMENTS.test(raw.title)) continue;
    // The same topic as an entry the knowledge base has (“Practice members page” and “Practice member list page”):
    // that entry is updated, under its own title — not one more added.
    const known = OWN_RULE.test(raw.title) || have.has(entryKey(raw.kind, raw.title)) ? undefined : existing.find((e) => e.kind === raw.kind && !OWN_RULE.test(e.title) && sameTopic(e.title, raw.title));
    const p = known ? { ...raw, title: known.title } : raw;
    const key = entryKey(p.kind, p.title);
    // The crawl's own per-form rules (“Edit practice member — what its buttons do”) go by their exact title: by words
    // alone they read as the page's (“Practice members page — what its buttons do”) and were joined into it.
    const exact = OWN_RULE.test(p.title);
    const i = out.findIndex((o) => o.kind === p.kind && (exact || OWN_RULE.test(o.title) ? normTitle(o.title) === normTitle(p.title) : sameTopic(o.title, p.title)));
    if (i >= 0) {
      out[i] = { ...out[i], content: joinContent(out[i].content, p.content), trigger: out[i].trigger || p.trigger };
    } else {
      out.push({ ...p, title: p.title.trim(), content: p.content.trim(), id: uid('prop_'), selected: true, ...(have.has(key) ? { update: true } : {}) });
    }
  }
  return out;
}

/**
 * Saves what the user ticked: an entry with the same kind and title gets the new text (it keeps its id and its
 * on/off), new ones are added, and every other entry stays as it was. Never-click names and pages are added.
 */
/** The crawl's hints joined to the base's: one per form, control and action, the newest kept; at most 300. */
export function withHints(kb: KnowledgeBase, hints: CrawlHint[]): KnowledgeBase {
  if (!hints.length) return kb;
  const key = (h: CrawlHint) => `${h.where.trim().toLowerCase()}|${h.control.trim().toLowerCase()}|${h.action}`;
  const all = new Map<string, CrawlHint>();
  for (const h of [...(kb.crawlHints ?? []), ...hints]) {
    const had = all.get(key(h));
    if (!had || had.at <= h.at) all.set(key(h), h);
  }
  return { ...kb, crawlHints: [...all.values()].sort((a, b) => a.at - b.at).slice(-300) };
}

export function mergeIntoBase(
  kb: KnowledgeBase,
  chosen: ProposedEntry[],
  neverClick: string[],
  pages: CrawledPage[],
  now = Date.now(),
  source: 'md' | 'crawl' = 'crawl',
): { kb: KnowledgeBase; added: number; updated: number; kept: number } {
  const entries = [...kb.entries];
  let added = 0;
  let updated = 0;
  /** Entries from the user's Markdown file a crawl left as they are (the file wins). */
  let kept = 0;
  for (const p of chosen) {
    const key = entryKey(p.kind, p.title);
    const i = entries.findIndex((e) => entryKey(e.kind, e.title) === key);
    const fields = { kind: p.kind, title: p.title.trim(), content: p.content.trim(), ...(p.kind === 'workflow' ? { trigger: p.trigger?.trim() ?? '' } : {}) };
    if (i >= 0) {
      // What the user wrote in a file is what holds: a crawl doesn't overwrite it.
      if (source === 'crawl' && (entries[i].source === 'md' || entries[i].source === 'hand')) {
        kept++;
        continue;
      }
      const changed = entries[i].content.trim() !== fields.content || (entries[i].trigger ?? '') !== (fields.trigger ?? '');
      // A file that says the same as the entry (an export uploaded again unchanged) leaves it as it was — it
      // doesn't become the file's, and a crawl may still bring it up to date.
      if (!changed && source === 'md') continue;
      if (changed) updated++;
      entries[i] = { ...entries[i], ...fields, source, updatedAt: now };
    } else {
      // Its id follows the proposal's: saving again as the crawl goes on keeps the same entry (the same id).
      entries.push({ id: p.id ? `kb_${p.id.replace(/^prop_/, '')}` : uid('kb_'), ...fields, enabled: true, source, createdAt: now, updatedAt: now });
      added++;
    }
  }
  const never = [...kb.neverClick];
  for (const n of neverClick.map((x) => x.trim()).filter(Boolean)) if (!never.some((x) => x.toLowerCase() === n.toLowerCase())) never.push(n);
  const seen = new Set(kb.pages.map((p) => p.url));
  const allPages = [...kb.pages, ...pages.filter((p) => !seen.has(p.url))].slice(-500);
  return { kb: { ...kb, entries: withoutDuplicates(entries), neverClick: never, pages: allPages, ...(source === 'crawl' ? { lastCrawlAt: now } : {}), updatedAt: now }, added, updated, kept };
}
