import type { KnowledgeEntry, KnowledgeKind } from '@/shared/types/config';

/** A title without case or punctuation: “Add holiday — field formats” and “add holiday field formats” are one. */
export const normTitle = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The page a “way to” entry is for, however the model worded it: “How to reach the Diagnoses page”, “How to reach
 * Diagnoses” and “Reach Diagnoses” are one — each crawl wrote it anew, and 33 duplicates built up.
 */
function wayTitle(title: string): string {
  return normTitle(title)
    .replace(/^(how to )?(reach|get to|getting to|go to|open|find)\s+/, '')
    .replace(/\b(the|page|screen|view)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** An entry's identity in a knowledge base: its kind and its title (for a way to a page, the page it goes to). */
export const entryKey = (kind: KnowledgeKind, title: string) => `${kind}:${kind === 'navigation' ? wayTitle(title) : normTitle(title)}`;

/**
 * One entry per topic: of entries with the same kind and title (worded differently, for a way to a page), the one the
 * user's file gave, else the newest. Their order is kept.
 */
export function withoutDuplicates<E extends Pick<KnowledgeEntry, 'kind' | 'title' | 'source' | 'updatedAt'>>(entries: E[]): E[] {
  const best = new Map<string, E>();
  for (const e of entries) {
    const k = entryKey(e.kind, e.title);
    const was = best.get(k);
    const fromFile = (x: E) => x.source === 'md';
    const better = !was || (fromFile(e) !== fromFile(was) ? fromFile(e) : (e.updatedAt ?? 0) >= (was.updatedAt ?? 0));
    if (better) best.set(k, e);
  }
  const keep = new Set(best.values());
  return entries.filter((e) => keep.has(e));
}
