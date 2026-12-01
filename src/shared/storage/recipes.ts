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

/**
 * The recipe for this request: the same request, or — the same words with other values (“add practice member John Roe”
 * after “… Jane Doe”) — one whose values are swapped for these. Its `key` stays the original's (its uses and fails).
 */
export async function findRecipe(site: string, request: string): Promise<Recipe | null> {
  const key = recipeKey(site, request);
  const list = (await all()).filter((r) => r.fails < 2);
  const same = list.find((r) => r.key === key);
  if (same) return same;
  const host = site.toLowerCase();
  for (const r of list) {
    if (r.site.toLowerCase() !== host) continue;
    const t = templateOf(r.request, r.steps);
    if (!t) continue;
    const values = valuesFor(t.template, request);
    if (values && values.length === t.slots.length && values.every(Boolean)) return withValues(r, t.slots, values);
  }
  return null;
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
