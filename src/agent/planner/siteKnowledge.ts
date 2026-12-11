import type { KnowledgeEntry, KnowledgeKind, SiteProfile } from '@/shared/types/config';

/**
 * Turns a site's knowledge base into the part of the system prompt the agent reads on that
 * site. What matches the request goes first (its rules, pages and workflows), then the site's
 * navigation, pages and other rules while they fit; workflows that don't match are listed by
 * title, for site_knowledge to read when the task needs one. The prompt goes with every call of a task:
 * a site's whole knowledge (Indici's: 40,000 characters) in it was most of what “goto patients” cost.
 * A request with no words to match (“OK”) gets everything that fits, as before.
 */

export const KNOWLEDGE_KINDS: Record<KnowledgeKind, { label: string; heading: string }> = {
  rule: { label: 'Rule', heading: 'Rule' },
  navigation: { label: 'Navigation', heading: 'Navigation' },
  page: { label: 'Page & controls', heading: 'Page' },
  workflow: { label: 'Workflow', heading: 'Workflow' },
};

const ORDER: KnowledgeKind[] = ['rule', 'navigation', 'page', 'workflow'];
const STOP = new Set(['the', 'and', 'for', 'with', 'then', 'this', 'that', 'from', 'into', 'goto', 'select', 'click', 'open', 'please']);

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
/** One form of a word for matching: “patients” and “patient”, “inboxes” and “inbox”, “entries” and “entry”. */
const stem = (w: string) => (w.length < 5 ? w : w.endsWith('ies') ? `${w.slice(0, -3)}y` : /(x|ch|sh|ss)es$/.test(w) ? w.slice(0, -2) : /[^su]s$/.test(w) ? w.slice(0, -1) : w);
const wordsOf = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w)).map(stem));

/** One letter wrong, missing or extra, or two side by side swapped: “shwo” is “show”, “reocrd” is “record”. */
export function oneSlip(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length && diff.length <= 2; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

/**
 * The request's words with typos put right: a word of four letters or more that no entry has, and that is one slip
 * from a word an entry has, is that word. A word the knowledge has (“fill”) stays itself, even one slip from another (“file”).
 */
export function corrected(asked: Set<string>, entries: KnowledgeEntry[]): Set<string> {
  const known = new Set(entries.flatMap((e) => [...wordsOf(`${e.title} ${e.trigger ?? ''} ${e.content}`)]));
  return new Set(
    [...asked].map((w) => {
      if (w.length < 4 || known.has(w)) return w;
      return [...known].find((k) => k.length >= 4 && oneSlip(w, k)) ?? w;
    }),
  );
}

/**
 * The part of a request this site's knowledge is for. A request that names another site the user set up, with more
 * after it (“goto smart inbox and show me all abnormal records”), does that more there: here it is only the way
 * there. Matched on all of it, Indici's own inbox workflows came with “abnormal records” — 16,000 characters, and
 * the model looked up the one it needed although it was in them. A site is named by the words of its name that
 * this site's names don't have (“smart inbox”), close together (“smart AI inbox”).
 */
export function partForHere(request: string, here: SiteProfile[], all: SiteProfile[]): string {
  const ours = new Set(here.flatMap((s) => norm(s.name).split(' ')).map(stem));
  const tokens = request.split(/\s+/).filter(Boolean);
  const words = tokens.map((t) => stem(norm(t)));
  let end = -1;
  for (const site of all) {
    if (!site.enabled || here.some((h) => h.id === site.id)) continue;
    const own = [...new Set(norm(site.name).split(' ').map(stem))].filter((w) => w.length >= 3 && !ours.has(w));
    if (!own.length) continue;
    for (let i = 0; i < words.length; i++) {
      if (words[i] !== own[0]) continue;
      let at = i;
      const found = own.slice(1).every((w) => {
        const j = words.findIndex((x, k) => k > at && k <= at + 2 && x === w);
        if (j < 0) return false;
        at = j;
        return true;
      });
      if (found && (end < 0 || at < end)) end = at;
      if (found) break;
    }
  }
  return end >= 0 && end < tokens.length - 1 ? tokens.slice(0, end + 1).join(' ') : request;
}

/** How well an entry matches a request: shared words, title and example count most. */
export function relevance(entry: KnowledgeEntry, request: string): number {
  const asked = wordsOf(request);
  if (!asked.size) return 0;
  let score = 0;
  for (const w of wordsOf(`${entry.title} ${entry.trigger ?? ''}`)) if (asked.has(w)) score += 2;
  for (const w of wordsOf(entry.content)) if (asked.has(w)) score += 0.5;
  return score;
}

export function formatEntry(e: KnowledgeEntry): string {
  const head = `### ${KNOWLEDGE_KINDS[e.kind].heading}: ${e.title.trim()}`;
  const example = e.kind === 'workflow' && e.trigger?.trim() ? `For requests like: “${e.trigger.trim()}”\n` : '';
  return `${head}\n${example}${e.content.trim()}`;
}

/**
 * The page an entry is about, as a path (“/patients”), from its “Address: …” line — what a crawl writes into every
 * page entry. Null for an entry with no address (most written by hand): it isn't tied to one page.
 */
export function entryPath(e: KnowledgeEntry, all: KnowledgeEntry[] = []): string | null {
  if (e.kind !== 'page') return null;
  const own = pathIn(e.content);
  if (own) return own;
  // None in its text (“# Mentor home” — the model left the address out): the way to it says where it is.
  const name = norm(e.title.replace(/\bpage\b/i, ''));
  const way = name ? all.find((n) => n.kind === 'navigation' && norm(n.title).includes(name)) : undefined;
  return way ? pathIn(way.content) : null;
}

/** The first address an entry gives: “Address: /tags”, “Path: /mentor-dashboard”, a heading's “(/messages)”. */
function pathIn(text: string): string | null {
  const said = [...text.matchAll(/\b(?:address(?: path)?|path|url)\s*:\s*`?([^\s`]+)/gi)].map((m) => m[1]);
  const heading = text.match(/^#+ [^\n]*\((\/[^)\s]*)\)/m)?.[1];
  for (const raw of [...said, ...(heading ? [heading] : [])]) {
    const v = raw.replace(/[.,;)]+$/, '');
    if (v.startsWith('/')) return pathKey(v);
    if (/^https?:\/\//i.test(v)) {
      try {
        return pathKey(new URL(v).pathname);
      } catch {
        /* not an address */
      }
    }
  }
  return null;
}
/** A path as entries and tabs are compared: no query, no trailing slash, lower case. */
const pathKey = (path: string) => (path.split(/[?#]/)[0].replace(/\/+$/, '') || '/').toLowerCase();
export function pathOfUrl(url: string): string | null {
  try {
    return pathKey(new URL(url).pathname);
  } catch {
    return null;
  }
}

/** The page entries of the page at `url` (its address is theirs). */
export function pageEntriesAt(profiles: SiteProfile[], url: string): KnowledgeEntry[] {
  const here = pathOfUrl(url);
  const all = activeKnowledge(profiles);
  return here ? all.filter((e) => entryPath(e, all) === here) : [];
}

/** The head of a page's knowledge, added to the step that opened that page. */
export const PAGE_KNOWLEDGE = '(Automatic note, not a new message from the user: what the site’s knowledge says about the page you just opened — use it:)';
/**
 * Closes the page notes (and a form's map) that come mid-task as a message of their own: a small model read one as a
 * new request — “I'm not sure what you want from this message”, “the message now contains a description of a
 * different page” — and dropped its task (3 of 30 knowledge checks on octans).
 */
export const NOTE_END = '(End of the automatic note. It is not a request: carry on with the task you were given.)';

export const activeKnowledge = (profiles: SiteProfile[]) => profiles.flatMap((p) => p.knowledge.filter((k) => k.enabled && (k.title.trim() || k.content.trim())));

/**
 * How many characters of site knowledge fit a model: about a fifth of its context window
 * (16k tokens → ~9k characters), never less than 3,000 or more than 16,000.
 */
export function knowledgeBudget(contextTokens: number | undefined): number {
  // No limit given: a cloud model, paid for every token of every call — what the request needs, not the site's
  // whole knowledge (the rest is a site_knowledge call away).
  if (!contextTokens) return MAX_KNOWLEDGE;
  // A small context (Kaggle's 16K) also holds the tools, the instructions and every step: knowledge gets less of it.
  const share = contextTokens <= 32_768 ? 0.55 : 0.8;
  return Math.min(MAX_KNOWLEDGE, Math.max(3_000, Math.round(contextTokens * share)));
}
/** Characters of site knowledge in a prompt at most (was 48,000: Indici's whole knowledge, with every call). */
const MAX_KNOWLEDGE = 16_000;
/** The crawl's own rules, one per form (and page): read when that form is used, not listed by name. */
const FORM_RULE = /\s[—-]\s(what its buttons do|field formats|required fields)\s*$/i;
/**
 * A request only about the page on screen — to read it out, not to work it: “Summarize this page”, “What's on this
 * screen?”, “Explain this page”. Not one that goes on to do something (“…and then add a tag”).
 */
export const ABOUT_THIS_PAGE = /^(please\s+|can you\s+|could you\s+)?(summari[sz]e|explain|describe|tell me about|what(?:'s| is)(?: on)?|read(?: out)?|give me an overview of)\s+(this|the current|the|current)\s+(page|screen|tab)\s*[.?!]*$/i;

/** The crawl's site map: every page of the menu and the way to it. */
const SITE_MAP = /^site map\b/i;

/** The prompt section for the sites the agent is on, within about `budget` characters. */
export function knowledgeSection(profiles: SiteProfile[], request: string, budget = 12_000, small = false, here?: string): { text: string; left: number } {
  const entries = activeKnowledge(profiles);
  if (!entries.length && !profiles.some((p) => p.neverClick?.length)) return { text: '', left: 0 };
  // A request about the page on screen and nothing else (“Summarize this page.”): this page's own entry only — the
  // site's rules and workflows were 7,800 tokens of a 17,400-token call that only read the page.
  if (here && ABOUT_THIS_PAGE.test(request.trim())) {
    const herePath = pathOfUrl(here);
    const mine = entries.filter((e) => e.kind === 'page' && !!herePath && entryPath(e, entries) === herePath);
    const names = profiles.map((p) => p.name).join(', ');
    const text = [
      `## What the user has taught you about ${names}`,
      'The request is about the page on screen: what follows is this page’s entry only. For anything else about the site, call site_knowledge with a topic.',
      ...mine.flatMap((e) => ['', formatEntry(e)]),
    ].join('\n');
    return { text, left: entries.length - mine.length };
  }
  // What the request is about goes in first: entries whose title (or example) shares a word with it — its rules
  // and pages, then its workflows, best match first — then the entries those name (“Handle the pop-ups as the
  // "Pop-ups when a consult opens" rule says”), then the site's navigation and other rules while there is room.
  // Words only in an entry's text don't make it a match: “task” or “patient” is in half a site's entries.
  // (All rules first filled a small model's room — Kaggle's 9,000 characters — before “goto patients” got its workflow.)
  const asked = corrected(wordsOf(request), entries);
  // An example's words in two or more examples are sample values (“arya stark”, “aqib”), not what it is about.
  const inExamples = new Map<string, number>();
  for (const e of entries) for (const w of wordsOf(e.trigger ?? '')) inExamples.set(w, (inExamples.get(w) ?? 0) + 1);
  const topicWords = (e: KnowledgeEntry) => new Set([...wordsOf(e.title), ...[...wordsOf(e.trigger ?? '')].filter((w) => (inExamples.get(w) ?? 0) < 2)]);
  const hits = (e: KnowledgeEntry) => [...topicWords(e)].filter((w) => asked.has(w));
  // A word in the titles of many entries (“record”, “this patient”) doesn't say which: while another word of the
  // request does, an entry that shares only such words is no match — “add a task against this record” pulled in
  // eleven workflows, with every call.
  const inTopics = new Map<string, number>();
  for (const e of entries) for (const w of topicWords(e)) inTopics.set(w, (inTopics.get(w) ?? 0) + 1);
  const common = (w: string) => (inTopics.get(w) ?? 0) > Math.max(3, entries.length * 0.15);
  const anySpecific = entries.some((e) => hits(e).some((w) => !common(w)));
  const scored = entries.map((e) => {
    const h = hits(e);
    return {
      e,
      score: h.length * 2 + [...wordsOf(e.content)].filter((w) => asked.has(w)).length * 0.5,
      match: anySpecific ? h.some((w) => !common(w)) : h.length > 0,
      named: false,
    };
  });
  const named = (title: string, text: string) => {
    const head = title.split(' — ')[0].trim();
    return head.length > 8 && text.includes(head);
  };
  const matching = scored.filter((s) => s.match).map((s) => s.e.content);
  for (const s of scored) if (!s.match && matching.some((text) => named(s.e.title, text))) s.named = true;
  // Then, while there is room: navigation, pages (how the site's screens work), rules; other workflows by title.
  // The workflow the request is most about, then what it names, then the other matches: a small model's room goes
  // to them in that order.
  const bestMatch = scored.filter((s) => s.match && s.e.kind === 'workflow').sort((a, b) => b.score - a.score)[0];
  const namedByBest = (s: (typeof scored)[number]) => !!bestMatch && s.named && named(s.e.title, bestMatch.e.content);
  const tier = (s: (typeof scored)[number]) =>
    // The site map (every page and the menu path to it) before the other ways: the ways left out are only counted.
    s === bestMatch ? 1 : namedByBest(s) ? 1.2 : s.match ? (s.e.kind === 'workflow' ? 1.5 : 0) : s.named ? 2 : SITE_MAP.test(s.e.title) ? 2.5 : s.e.kind === 'navigation' ? 3 : s.e.kind === 'page' ? 4 : s.e.kind === 'rule' ? 5 : 6;
  const ranked = scored.sort((a, b) => tier(a) - tier(b) || (tier(a) === 1.5 ? 0 : ORDER.indexOf(a.e.kind) - ORDER.indexOf(b.e.kind)) || b.score - a.score);
  const names = profiles.map((p) => p.name).join(', ');
  const lines = [
    `## What the user has taught you about ${names}`,
    "This comes from the user and is correct for this website. Follow it over your own guesses. When a workflow matches the request, follow its steps in order. What is below is complete: don't call site_knowledge for anything shown here.",
    // Learned knowledge says “ask the user before saving”: the model asked in the chat, then the approval asked again.
    'Where it says to ask, confirm or get the user’s OK before saving, sending or deleting: the approval your call shows does that — don’t ask it in the chat.',
  ];
  const never = [...new Set(profiles.flatMap((p) => p.neverClick ?? []).map((n) => n.trim()).filter(Boolean))];
  if (never.length) {
    lines.push('', `### Rule: Buttons you never click here`, `The user clicks these themselves: ${never.map((n) => `“${n}”`).join(', ')}. When everything before them is done, stop and tell the user it is ready.`);
  }
  let used = lines.join('\n').length;
  const skipped: KnowledgeEntry[] = [];
  // A request with words to match: workflows that don't match (nor are named by one that does) wait for site_knowledge.
  // A small task (only clicks) gets what matches and the site's navigation: other rules and pages wait there too.
  const matchable = asked.size > 0 || small;
  // Room is kept for the workflow the request is most about: a small model's room went to matching rules first.
  const best = bestMatch?.e;
  let held = best ? formatEntry(best).length + 2 : 0;
  if (used + held > budget) held = 0;
  // A page entry of another page (its address isn't the tab's) waits: it comes with the step that opens that page.
  // A learned site's seven page entries were 13,000 characters — more than half its knowledge, with every call.
  // (An entry with no address, or with no tab to compare — as before.)
  const herePath = here ? pathOfUrl(here) : null;
  const elsewhere = (e: KnowledgeEntry) => {
    const p = herePath ? entryPath(e, entries) : null;
    return !!p && p !== herePath;
  };
  const later: KnowledgeEntry[] = [];
  for (const { e, match, named: isNamed } of ranked) {
    const block = formatEntry(e);
    if (elsewhere(e) && !match) {
      later.push(e);
      continue;
    }
    const always = small ? e.kind === 'navigation' : e.kind !== 'workflow';
    if (e === best) held = 0;
    if ((always || match || isNamed || !matchable) && used + block.length + 2 + held <= budget) {
      lines.push('', block);
      used += block.length + 2;
    } else skipped.push(e);
  }
  if (later.length) {
    // Many: counted, not named — 120 page names were 2,500 characters with every call, and each one's entry comes
    // with the step that opens its page anyway.
    lines.push(
      '',
      later.length >= 8
        ? `${later.length} other pages: what you know about each comes with the step that opens it (or call site_knowledge with the page's name).`
        : `The pages ${later.map((e) => `“${e.title}”`).join(', ')}: what you know about each comes with the step that opens it.`,
    );
  }
  if (skipped.length) {
    // A form's own rules the crawl wrote (“Edit practice member — what its buttons do”, “— field formats”): one per
    // form, hundreds on a learned site — named by count, not one by one. Their names were 22,000 characters of a
    // 41,000-character knowledge section, with every call.
    // The way to a page and a page's own entry: the site map above shows the way, and a page's entry comes with the
    // step that opens it — by count too. Workflows and rules stay named: each is a way the site must be worked.
    // (Only when there are many: a few names are shorter than the sentence that counts them.)
    const many = (list: KnowledgeEntry[]) => (list.length >= 8 ? list : []);
    const formRules = many(skipped.filter((e) => FORM_RULE.test(e.title)));
    const ways = many(skipped.filter((e) => !formRules.includes(e) && !SITE_MAP.test(e.title) && (e.kind === 'navigation' || e.kind === 'page')));
    const named = skipped.filter((e) => !formRules.includes(e) && !ways.includes(e));
    const more: string[] = [];
    if (ways.length)
      more.push(`How to reach each page, and how each page works: ${ways.length} entries — a page's comes with the step that opens it; for the way to one, call site_knowledge with the page's name (e.g. “reach Public holidays”), or read the site map.`);
    if (named.length) {
      // Named: the workflows nearest the request (a way the site must be worked — the model should know one is there);
      // the rest, and the rules about one page or form, counted. 200 names were 7,600 characters with every call.
      const score = new Map(scored.map((s) => [s.e, s.score]));
      const flows = named.filter((e) => e.kind === 'workflow').sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0));
      const shown = named.length <= 25 ? named : flows.slice(0, 25);
      const rest = named.length - shown.length;
      more.push(
        `More knowledge for this site (call site_knowledge with a topic to read one): ${shown.map((e) => `“${e.title}”`).join(', ')}${rest ? `, and ${rest} more about single pages and forms (call site_knowledge with the page's or form's name)` : ''}. Before doing one of these here, read it — it is how this site does it.`,
      );
    }
    if (formRules.length)
      more.push(`What each form's buttons do, what its fields take and which it requires: ${formRules.length} rules, one per form — before filling or saving a form here, or when asked what it needs, call site_knowledge with the form's name (as its pop-up title shows it, e.g. “Edit practice member”).`);
    lines.push('', ...more);
  }
  return { text: lines.join('\n'), left: skipped.length + later.length };
}

/** The best entries for a topic — for the site_knowledge tool. */
export function searchKnowledge(profiles: SiteProfile[], query: string, limit = 3): KnowledgeEntry[] {
  return activeKnowledge(profiles)
    .map((e) => ({ e, score: relevance(e, query) + (norm(e.title).includes(norm(query)) ? 5 : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}
