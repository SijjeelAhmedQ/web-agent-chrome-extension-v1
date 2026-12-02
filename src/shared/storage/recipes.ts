import type { ElementInfo } from '../types/page';
import { getItem, setItem } from './storage';

/**
 * A request that was done before, and the steps that did it: the same request on the same site is done again by
 * those steps, without the model (each through the same guards and approvals), and the model only checks the end.
 * Kept in this browser only — never sent to the cloud: typed values may name a patient.
 */

export const RECIPES_KEY = 'wa.recipes';
const MAX_RECIPES = 200;

/** A control as the step found it: looked up again by these (ids change every time a page is read). */
export interface RecipeTarget {
  role: string;
  name: string;
  context?: string;
}

export interface RecipeStep {
  tool: string;
  /** Its arguments, without the control's id (`target` stands for it). */
  args: Record<string, unknown>;
  target?: RecipeTarget;
  /** What the step showed (its label), for the activity and the model. */
  label: string;
}

export interface Recipe {
  key: string;
  site: string;
  /** Where the request was started (the page's path). */
  startPath: string;
  request: string;
  steps: RecipeStep[];
  at: number;
  uses: number;
  /** Replays that didn't get through; at 2 it is not used again (until the model does the request anew). */
  fails: number;
}

/** The same request, whatever its case, spacing and end punctuation. */
export const recipeKey = (site: string, request: string) =>
  `${site.toLowerCase()}|${request
    .toLowerCase()
    .replace(/[“”"']/g, '')
    .replace(/[.!?]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()}`;

export const targetOf = (e: Pick<ElementInfo, 'role' | 'name' | 'context'> | undefined): RecipeTarget | undefined =>
  e ? { role: e.role, name: e.name.trim(), ...(e.context ? { context: e.context } : {}) } : undefined;

/**
 * The control a step was done on, on the page as it is now: same role and name — and its place when several share
 * them. Null when it isn't there, or two are and nothing tells them apart (a replay never guesses).
 */
export function findTarget(t: RecipeTarget, elements: Iterable<ElementInfo>): ElementInfo | null {
  const name = t.name.toLowerCase();
  const same = [...elements].filter((e) => e.role === t.role && e.name.trim().toLowerCase() === name);
  if (same.length === 1) return same[0];
  const here = same.filter((e) => (e.context ?? '') === (t.context ?? ''));
  return here.length === 1 ? here[0] : null;
}

async function all(): Promise<Recipe[]> {
  return (await getItem<Recipe[]>(RECIPES_KEY).catch(() => undefined)) ?? [];
}

/** The words of a request as said (punctuation at their edges off): values keep their case. */
const saidWords = (s: string) =>
  s
    .replace(/[“”"]/g, '')
    .split(/\s+/)
    .map((w) => w.replace(/^[([]+|[.,;:!?)\]]+$/g, ''))
    .filter(Boolean);
/** The words of a request, as matched. */
const wordsOf = (s: string) => saidWords(s).map((w) => w.toLowerCase());

/**
 * The request as a pattern: the values its steps typed or chose (a name, a phone, a date) that the request says are
 * slots; the rest must be said the same. Only typed and chosen values — never a button's name (“…and save” must not
 * match “…and delete”). Null when no value is in the request, or too little of it is left to say what it is.
 */
export function templateOf(request: string, steps: RecipeStep[]): { template: string[]; slots: string[] } | null {
  const words = wordsOf(request);
  const values = [
    ...new Set(
      steps
        .filter((s) => s.tool === 'type' || s.tool === 'select_option')
        .map((s) => String(s.tool === 'type' ? (s.args.text ?? '') : (s.args.option ?? '')).trim())
        .filter((v) => v.length >= 2),
    ),
  ].sort((a, b) => b.length - a.length);
  const template = [...words];
  const slots: string[] = [];
  for (const v of values) {
    const vw = wordsOf(v);
    for (let i = 0; i + vw.length <= template.length; i++) {
      if (vw.every((w, k) => template[i + k] === w)) {
        template.splice(i, vw.length, `{${slots.length}}`);
        slots.push(v);
        break;
      }
    }
  }
  const literal = template.filter((w) => !/^\{\d+\}$/.test(w)).length;
  // Mostly values, or nothing but a value or two: too general to be the same request.
  if (!slots.length || literal < 2 || literal < template.length * 0.4) return null;
  return { template, slots };
}

/** The new values of a request said the way of `template` (the same words around the slots), or null. */
export function valuesFor(template: string[], request: string): string[] | null {
  const words = wordsOf(request);
  const said = saidWords(request);
  const values: string[] = [];
  const match = (ti: number, wi: number): boolean => {
    if (ti === template.length) return wi === words.length;
    const slot = /^\{(\d+)\}$/.exec(template[ti]);
    if (!slot) return words[wi] === template[ti] && match(ti + 1, wi + 1);
    // A slot takes one word or more — up to where the next fixed word fits.
    for (let end = wi + 1; end <= words.length; end++) {
      values[Number(slot[1])] = said.slice(wi, end).join(' ');
      if (match(ti + 1, end)) return true;
    }
    return false;
  };
  return match(0, 0) ? values : null;
}

/** A recipe with its values replaced: what was typed or chosen, and the controls named after them (“Open Jane Doe's profile”). */
export function withValues(r: Recipe, from: string[], to: string[]): Recipe {
  const swap = (s: string) => from.reduce((acc, f, i) => (to[i] === undefined ? acc : acc.replace(new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), to[i])), s);
  return {
    ...r,
    steps: r.steps.map((s) => ({
      ...s,
      args: Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, typeof v === 'string' ? swap(v) : v])),
      ...(s.target ? { target: { ...s.target, name: swap(s.target.name), ...(s.target.context ? { context: swap(s.target.context) } : {}) } } : {}),
      label: swap(s.label),
    })),
  };
}

/** Words that don't change what is asked (“please”, “can you”, “the … page”). */
const FILLER = new Set(['please', 'kindly', 'can', 'could', 'would', 'will', 'you', 'for', 'me', 'us', 'the', 'a', 'an', 'page', 'screen', 'list', 'section', 'area', 'module', 'now', 'just', 'quickly', 'up', 'thanks', 'thank']);

/**
 * What a request asks, said any of the usual ways: “Go to the Practice members page”, “please open practice members”
 * and “Take me to practice members” are one (“open practice members”). Verbs that only take the user somewhere become
 * “open”; other words stay — “add” is never “open”.
 */
export function intentKey(request: string): string {
  const s = request
    .toLowerCase()
    .replace(/[“”"'’]/g, '')
    .replace(/[.!?,;:]+/g, ' ')
    .replace(/\b(go|navigate|head|take me|bring me|get me|switch)\s+(to|over to)\b/g, ' open ')
    .replace(/\b(show me|show|open up|bring up|pull up|display|view|visit)\b/g, ' open ');
  const words = s.split(/\s+/).filter((w) => w && !FILLER.has(w));
  // “open open …”: one.
  return words.filter((w, i) => !(w === 'open' && words[i - 1] === 'open')).join(' ');
}

/**
 * The recipe for this request: the same request, said the same or another usual way, or — the same words with other values (“add practice member John Roe”
 * after “… Jane Doe”) — one whose values are swapped for these. Its `key` stays the original's (its uses and fails).
 */
export async function findRecipe(site: string, request: string): Promise<Recipe | null> {
  const key = recipeKey(site, request);
  const list = (await all()).filter((r) => r.fails < 2);
  const same = list.find((r) => r.key === key);
  if (same) return same;
  const host = site.toLowerCase();
  // Said another way (“go to the X page” for “open X”): the same intent, on the same site.
  const intent = intentKey(request);
  const reworded = intent.split(' ').length >= 2 ? list.find((r) => r.site.toLowerCase() === host && intentKey(r.request) === intent) : undefined;
  if (reworded) return reworded;
  for (const r of list) {
    if (r.site.toLowerCase() !== host) continue;
    const t = templateOf(r.request, r.steps);
    if (!t) continue;
    const values = valuesFor(t.template, request);
    if (values && values.length === t.slots.length && values.every(Boolean)) return withValues(r, t.slots, values);
  }
  return null;
}

/** A step that writes or changes something (its model check stays), by its tool or what it pressed. */
const WRITES = /\b(save|delete|remove|submit|send|pay|confirm|approve|reject|book|create|add|update|apply|sign|log ?out|cancel)\b/i;

/**
 * A recipe that only moves around and opens things (clicks on menus, links, tabs; going to a page): when every step of
 * its replay went through, the request is done — no model call is needed to say so. Not one that types, chooses or
 * saves (the model checks what those left), nor a request that asks something (the model answers it).
 */
export function onlyMoves(r: Pick<Recipe, 'steps'>, request: string): boolean {
  // A question anywhere in it (“Click Start and tell me the text”): the model answers.
  const asks =
    /\?|^\s*(what|which|who|whom|whose|how|when|where|why|is|are|was|were|does|do|did|can|could|tell|list|count|find out|check|compare|summari[sz]e|explain)\b/i.test(request) ||
    /\b(tell me|let me know|how many|how much|what|which|who|list|count|read out|say|report|compare|summari[sz]e|explain|find out|check (whether|if))\b/i.test(request);
  if (asks || !r.steps.length) return false;
  // A tick box, switch or radio: clicking it again turns it the other way when it is already on — not a move.
  const TOGGLES = /^(checkbox|switch|radio|option|menuitemcheckbox|menuitemradio)$/;
  return r.steps.every((s) => ['click', 'navigate', 'open_menu', 'go_back', 'scroll', 'open_link'].includes(s.tool) && !WRITES.test(`${s.label} ${s.target?.name ?? ''}`) && !TOGGLES.test(s.target?.role ?? '') && !/\b(tick|untick|check|uncheck|toggle|switch)\b/i.test(s.label));
}

/** Kept (or replaced) after the request was done — the newest first, the oldest dropped past 200. */
export async function saveRecipe(r: Omit<Recipe, 'key' | 'at' | 'uses' | 'fails'>): Promise<void> {
  const key = recipeKey(r.site, r.request);
  const list = (await all()).filter((x) => x.key !== key);
  await setItem(RECIPES_KEY, [{ ...r, key, at: Date.now(), uses: 0, fails: 0 }, ...list].slice(0, MAX_RECIPES));
}

/** How its replay went: a success counts a use; a failure counts toward dropping it. */
export async function noteReplay(key: string, ok: boolean): Promise<void> {
  const list = await all();
  const r = list.find((x) => x.key === key);
  if (!r) return;
  if (ok) {
    r.uses++;
    r.fails = 0;
  } else r.fails++;
  await setItem(RECIPES_KEY, list);
}
