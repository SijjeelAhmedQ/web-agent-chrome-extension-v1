import type { KnowledgeEntry, KnowledgeKind } from '@/shared/types/config';
import { normTitle } from '@/shared/utils/knowledgeKeys';
import { parseArguments, stripThinking } from '../llm/parse';
import type { ChatMessage, LlmClient } from '../llm/types';
import { genericTitle, gibberish } from './generic';
import { MAX_ENTRY, MODEL_REQUIREMENTS, OWN_RULE } from './merge';

/**
 * A one-time clean-up of a knowledge base that crawls filled with copies: the same form's requirements under twelve
 * titles, a pop-up's rule once per invoice it was opened for, the crawl's own test records, entries named after one
 * person. The code does what it can for free; the model merges what only reading tells apart. What the user wrote
 * (by hand or in a file) is never changed — it is what holds when an entry disagrees.
 */

export interface CleanupChange {
  what: 'merged' | 'renamed' | 'removed' | 'shortened' | 'names';
  title: string;
  detail: string;
}

export interface CleanupResult {
  entries: KnowledgeEntry[];
  changes: CleanupChange[];
}

/**
 * The user's own: written by hand, from a file — or from before entries said where they came from (the user's
 * “Practice member form — Location, tabs and tags” has no source, and was merged away). Only a crawl's is changed.
 */
const mine = (e: KnowledgeEntry) => e.source !== 'crawl' && e.source !== 'task';

/** A form's requirements under the one title the crawl writes them with: “Void invoice requirements” → “Void invoice — required fields”. */
export function requiredTitle(title: string): string {
  if (OWN_RULE.test(title) && /required fields\s*$/i.test(title)) return title;
  if (!MODEL_REQUIREMENTS.test(title)) return title;
  const form = title
    .replace(/\b(required fields?|requirements?)\b(\s+(and|&)\s+rules?)?/gi, ' ')
    .replace(/^\s*(for|on|of)\s+/i, '')
    .replace(/\s+(for|on|of)\s*$/i, '')
    .replace(/[\s—–:-]+$/g, '')
    .replace(/^[\s—–:-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return form ? `${form[0].toUpperCase()}${form.slice(1)} — required fields` : title;
}

/** Words that say what an entry is about (first five letters, so “categories” and “category” are one). */
const STOP = new Set(['requi', 'rules', 'field', 'fields', 'form', 'forms', 'page', 'what', 'their', 'with', 'from', 'this', 'that', 'when', 'must', 'saves', 'about']);
const stems = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4).map((w) => w.slice(0, 5)).filter((w) => !STOP.has(w)));
/** An entry the model put in a group whose title shares no word with it (“Insurance policy” in “Invoice form”). */
const fitsGroup = (title: string, groupTitle: string) => {
  const g = stems(groupTitle);
  return [...stems(title)].some((w) => g.has(w));
};
const AUTO = /^(.*?)\s[—-]\s(what its buttons do|field formats|required fields)\s*$/i;

/** A form's or page's name from an auto rule's title, without the record it was opened for. */
function genericForm(form: string): string {
  const page = /\spage$/i.test(form);
  const g = genericTitle(page ? form.replace(/\s+page$/i, '') : form);
  if (page) return g.startsWith("A record's") ? 'A record page' : `${g} page`;
  return g;
}

/** A crawl's test value in a text (“Ctdrqtg Gujn”): a made-up word and the made-up word after it. */
export function withoutGibberish(text: string): string {
  const MARK = '\u0000';
  return text
    .replace(/\b[A-Z]?[a-z]{3,}\b/g, (w) => (gibberish(w) ? MARK : w))
    .replace(new RegExp(`${MARK}(?:\\s+(?:[A-Z][a-z]{1,4}\\b|${MARK}))*`, 'g'), 'a test value');
}

/** The line's key in an auto rule: the button or field it is about (`- “Save”: …`, `- "NHI" (required): …`). */
const lineKey = (l: string) => l.match(/^- [“"]([^”"]+)[”"]/)?.[1]?.toLowerCase();

/**
 * Auto rules (“— what its buttons do”, “— field formats”, “— required fields”) under their record-free names, the
 * copies joined line by line (the newest line for a button kept), and the crawl's test values taken out. Free.
 */
export function cleanByCode(entries: KnowledgeEntry[], now = Date.now()): CleanupResult {
  const changes: CleanupChange[] = [];
  const groups = new Map<string, KnowledgeEntry[]>();
  const out: (KnowledgeEntry | string)[] = [];
  for (const e of entries) {
    const m = !mine(e) && e.kind === 'rule' ? e.title.match(AUTO) : null;
    if (!m) {
      out.push(e);
      continue;
    }
    const forms = [...new Set(m[1].split(' / ').map(genericForm))];
    const title = `${forms.join(' / ')} — ${m[2].toLowerCase()}`;
    const key = normTitle(title);
    if (!groups.has(key)) out.push(key);
    groups.set(key, [...(groups.get(key) ?? []), { ...e, title }]);
  }
  const merged = new Map<string, KnowledgeEntry>();
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
    const newest = sorted[sorted.length - 1];
    const original = entries.find((e) => e.id === newest.id)!;
    const head: string[] = [];
    const lines = new Map<string, string>();
    for (const e of sorted) {
      for (const l of e.content.split('\n')) {
        const k = lineKey(l);
        if (k) lines.set(k, l);
        else if (!head.length && l.trim()) head.push(l);
      }
    }
    const form = newest.title.replace(AUTO, '$1');
    const top = (head[0] ?? '').replace(/“[^”]*”/, `“${form}”`);
    let content = [top, ...lines.values()].filter(Boolean).join('\n');
    content = withoutGibberish(content);
    if (content.length > MAX_ENTRY * 1.5) content = content.slice(0, MAX_ENTRY * 1.5).replace(/\n[^\n]*$/, '');
    merged.set(key, { ...original, title: newest.title, content, updatedAt: list.length > 1 || newest.title !== original.title ? now : original.updatedAt });
    if (list.length > 1) changes.push({ what: 'merged', title: newest.title, detail: `${list.length} copies joined: ${[...new Set(list.map((e) => entries.find((x) => x.id === e.id)!.title))].slice(0, 6).join(' · ')}${list.length > 6 ? ' …' : ''}` });
    else if (newest.title !== original.title) changes.push({ what: 'renamed', title: newest.title, detail: `was “${original.title}”` });
  }
  const result = out.map((x) => (typeof x === 'string' ? merged.get(x)! : x));
  // Test values left in other crawl entries' text.
  const final = result.map((e) => {
    if (mine(e)) return e;
    const content = withoutGibberish(e.content);
    const title = withoutGibberish(e.title);
    if (content === e.content && title === e.title) return e;
    changes.push({ what: 'removed', title, detail: 'the crawl’s own test values taken out' });
    return { ...e, title, content, updatedAt: now };
  });
  return { entries: final, changes };
}

// ---------- The model's part

interface Grouping {
  groups: { ids: string[]; title: string; user?: string }[];
  records: { id: string; title: string }[];
  junk: { id: string; why: string }[];
  names: string[];
}

const GROUP_ROLE = `You tidy the knowledge base a website crawler wrote for a browser agent. Crawls wrote the same knowledge again under new titles, named entries after one record or person, and kept the crawler's own test records.
You get one kind of entry as lines "id | title | first words". Answer JSON only:
{"groups":[{"ids":["…","…"],"title":"…","user":"…"}],"records":[{"id":"…","title":"…"}],"junk":[{"id":"…","why":"…"}],"names":["…"]}
- groups: entries about the SAME topic (the same form, page, task or rule) that should be ONE entry — two or more ids each, an id in one group only. "title": the one title for it, naming the kind of thing, never a record or person. A form's requirements or required fields are titled "<Form name> — required fields" (e.g. "New practice member — required fields"). Different forms or screens are different topics, however alike: New and Edit of a thing, "New invoice" and "Insurance policy", "Resource categories" and "Service categories", a terminal and a template — never one group. When unsure, don't group. "user": the title of the user's own entry on the same topic, if one is listed, else "".
- records: an entry (not in a group) whose title names one record, person or item instead of its kind ("talha asghar page" → "Practice member record page", "Audit — Brian Dooley" → "Audit pop-up").
- junk: an entry that is only about the crawler's own test data (random words like "Ctdrqtg Gujn", test records) and teaches nothing about the site.
- names: every person's name seen in the titles or first words (patients, members, staff, providers) — exactly as written.
Only group what is clearly the same topic; leave the rest out.`;

const MERGE_ROLE = `You merge knowledge entries a website crawler wrote for a browser agent into ONE entry. Answer JSON only: {"title":"…","content":"markdown","trigger":"(workflows only)"} — or {"drop":true} when the user's entry already says everything.
- Keep every distinct fact: field names, required fields, formats with examples, exact control names in quotes, steps, server messages. Drop repeats and filler.
- Where they disagree, the newer entry wins; the user's entry (if given) always wins — never contradict it, and don't repeat what it already says.
- No person's or record's name, no ids, no test values (random words, test e-mails): write the kind of thing ("the practice member").
- At most ${Math.round(MAX_ENTRY * 0.85)} characters.`;

const kindLabel: Record<KnowledgeKind, string> = { rule: 'rule', page: 'page', navigation: 'navigation (how to reach a page)', workflow: 'workflow' };

function parseJson<T>(raw: string, fallback: T): T {
  const text = stripThinking(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return fallback;
  return { ...fallback, ...(parseArguments(text.slice(start, end + 1)).value as Partial<T>) };
}

export interface CleanupProgress {
  doing: string;
  done: number;
  total: number;
}

/**
 * The model's part: per kind, which entries are one topic, which are named after a record, which are test junk; then
 * each group merged into one entry (and each record-named or over-long entry written again). Hand and file entries are
 * shown as the user's — never changed. People's names it found are taken out of every crawl entry.
 */
export async function cleanWithModel(
  entries: KnowledgeEntry[],
  ai: { client: LlmClient; model: string; signal?: AbortSignal },
  onProgress: (p: CleanupProgress) => void = () => undefined,
  now = Date.now(),
): Promise<CleanupResult> {
  const changes: CleanupChange[] = [];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const ask = async (system: string, user: string, purpose: string) => {
    const res = await ai.client.chat({ model: ai.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] as ChatMessage[], tools: [], temperature: 0.1, signal: ai.signal, purpose });
    return res.content ?? '';
  };
  const kinds: KnowledgeKind[] = ['rule', 'page', 'workflow', 'navigation'];
  const plan: Grouping = { groups: [], records: [], junk: [], names: [] };
  let step = 0;
  const steps = kinds.length;
  for (const kind of kinds) {
    if (ai.signal?.aborted) throw new Error('Stopped');
    const crawl = entries.filter((e) => e.kind === kind && !mine(e) && !AUTO.test(e.title));
    const user = entries.filter((e) => e.kind === kind && mine(e));
    if (!crawl.length) continue;
    onProgress({ doing: `Reading the ${kind} entries (${crawl.length})`, done: step++, total: steps });
    const lines = crawl.map((e) => `${e.id} | ${e.title} | ${e.content.replace(/\s+/g, ' ').slice(0, 90)}`);
    const userLines = user.map((e) => `- ${e.title}`);
    const raw = await ask(GROUP_ROLE, [`Kind: ${kindLabel[kind]}`, userLines.length ? `The user's own entries (never changed):\n${userLines.join('\n')}` : '', `Entries:\n${lines.join('\n')}`].filter(Boolean).join('\n\n'), `Knowledge clean-up: grouping ${kind} entries`);
    const g = parseJson<Grouping>(raw, { groups: [], records: [], junk: [], names: [] });
    const used = new Set<string>();
    for (const grp of Array.isArray(g.groups) ? g.groups : []) {
      if (typeof grp?.title !== 'string' || !grp.title.trim()) continue;
      const title = kind === 'rule' ? requiredTitle(grp.title.trim()) : grp.title.trim();
      // Only entries that share a word with the group's title: the model put “Insurance policy requirements” into “Invoice form”.
      const ids = (Array.isArray(grp.ids) ? grp.ids : []).map(String).filter((id) => byId.get(id)?.kind === kind && !mine(byId.get(id)!) && !used.has(id) && fitsGroup(byId.get(id)!.title, title));
      if (ids.length < 2) continue;
      ids.forEach((id) => used.add(id));
      plan.groups.push({ ids, title: title.slice(0, 100), user: typeof grp.user === 'string' ? grp.user : '' });
    }
    for (const r of Array.isArray(g.records) ? g.records : []) if (r && byId.get(String(r.id))?.kind === kind && !used.has(String(r.id)) && typeof r.title === 'string' && r.title.trim()) (used.add(String(r.id)), plan.records.push({ id: String(r.id), title: (kind === 'rule' ? requiredTitle(r.title.trim()) : r.title.trim()).slice(0, 100) }));
    for (const j of Array.isArray(g.junk) ? g.junk : []) if (j && byId.get(String(j.id))?.kind === kind && !used.has(String(j.id)) && !mine(byId.get(String(j.id))!)) (used.add(String(j.id)), plan.junk.push({ id: String(j.id), why: String(j.why ?? '') }));
    for (const n of Array.isArray(g.names) ? g.names : []) if (typeof n === 'string' && n.trim().length >= 4 && n.trim().split(/\s+/).length <= 4) plan.names.push(n.trim());
    // Model rules titled as requirements that it left alone: still one per form, under the code's title.
    for (const e of crawl) if (kind === 'rule' && !used.has(e.id) && MODEL_REQUIREMENTS.test(e.title) && !OWN_RULE.test(e.title)) plan.records.push({ id: e.id, title: requiredTitle(e.title) });
  }
  // Each piece of work: a group to merge, a record-named or over-long entry to write again.
  const long = entries.filter((e) => !mine(e) && e.content.length > MAX_ENTRY && !plan.groups.some((g) => g.ids.includes(e.id)) && !plan.records.some((r) => r.id === e.id) && !plan.junk.some((j) => j.id === e.id));
  const work = [
    ...plan.groups.map((g) => ({ ids: g.ids, title: g.title, user: g.user ?? '', why: 'merged' as const })),
    ...plan.records.map((r) => ({ ids: [r.id], title: r.title, user: '', why: 'renamed' as const })),
    ...long.map((e) => ({ ids: [e.id], title: e.title, user: '', why: 'shortened' as const })),
  ];
  const result = new Map<string, KnowledgeEntry | null>();
  let done = 0;
  const total = work.length;
  const one = async (w: (typeof work)[number]) => {
    if (ai.signal?.aborted) return;
    const list = w.ids.map((id) => byId.get(id)!).sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
    const kind = list[0].kind;
    const userEntry = w.user ? entries.find((e) => mine(e) && e.kind === kind && normTitle(e.title) === normTitle(w.user)) : undefined;
    onProgress({ doing: `${w.why === 'merged' ? `Merging ${list.length} entries into` : w.why === 'renamed' ? 'Writing without names:' : 'Shortening'} “${w.title}”`, done, total: total + steps });
    const text = [
      `Kind: ${kindLabel[kind]}. The one title: "${w.title}".`,
      userEntry ? `The user's own entry (it wins, never contradict it):\n### ${userEntry.title}\n${userEntry.content}` : '',
      ...list.map((e, i) => `### Entry ${i + 1} (${new Date(e.updatedAt || e.createdAt || now).toISOString().slice(0, 10)}): ${e.title}${e.trigger ? `\nTrigger: ${e.trigger}` : ''}\n${e.content.slice(0, 9000)}`),
    ]
      .filter(Boolean)
      .join('\n\n');
    try {
      const raw = await ask(MERGE_ROLE, text, `Knowledge clean-up: ${w.title}`);
      const m = parseJson<{ title?: string; content?: string; trigger?: string; drop?: boolean }>(raw, {});
      const newest = list[list.length - 1];
      if (m.drop && userEntry) {
        for (const e of list) result.set(e.id, null);
        changes.push({ what: 'removed', title: w.title, detail: `${list.length} ${list.length > 1 ? 'entries say' : 'entry says'} only what your entry “${userEntry.title}” says` });
      } else if (typeof m.content === 'string' && m.content.trim().length > 20) {
        const content = m.content.trim().slice(0, MAX_ENTRY);
        result.set(newest.id, { ...newest, title: w.title, content, ...(kind === 'workflow' ? { trigger: (m.trigger || newest.trigger || '').trim() } : {}), source: 'crawl', updatedAt: now });
        for (const e of list.slice(0, -1)) result.set(e.id, null);
        changes.push(
          w.why === 'merged'
            ? { what: 'merged', title: w.title, detail: `${list.length} entries joined: ${list.map((e) => e.title).join(' · ')}` }
            : w.why === 'renamed'
              ? { what: 'renamed', title: w.title, detail: `was “${newest.title}”` }
              : { what: 'shortened', title: w.title, detail: `${newest.content.length} → ${content.length} characters` },
        );
      }
    } catch (err) {
      if (ai.signal?.aborted) return;
      changes.push({ what: 'merged', title: w.title, detail: `left as it was — the model failed: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}` });
    }
    done++;
  };
  // A few at a time: quicker, without a flood of calls.
  const queue = [...work];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let w = queue.shift(); w; w = queue.shift()) await one(w);
    }),
  );
  if (ai.signal?.aborted) throw new Error('Stopped');
  for (const j of plan.junk) {
    result.set(j.id, null);
    changes.push({ what: 'removed', title: byId.get(j.id)!.title, detail: j.why || 'the crawl’s own test data' });
  }
  let out = entries.flatMap((e) => {
    if (!result.has(e.id)) return [e];
    const r = result.get(e.id);
    return r ? [r] : [];
  });
  // People's names it saw, out of every crawl entry (the user's own are left as they are).
  const names = [...new Set(plan.names)].filter((n) => /\p{L}{3}/u.test(n)).sort((a, b) => b.length - a.length);
  if (names.length) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
    let touched = 0;
    out = out.map((e) => {
      if (mine(e)) return e;
      const title = e.title.replace(re, 'a person');
      const content = e.content.replace(re, 'a person');
      const trigger = e.trigger?.replace(re, 'a person');
      if (title === e.title && content === e.content && trigger === e.trigger) return e;
      touched++;
      return { ...e, title, content, ...(trigger !== undefined ? { trigger } : {}), updatedAt: now };
    });
    if (touched) changes.push({ what: 'names', title: `${names.length} people's names`, detail: `taken out of ${touched} entries: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' …' : ''}` });
  }
  return { entries: out, changes };
}
