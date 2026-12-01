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

export async function findRecipe(site: string, request: string): Promise<Recipe | null> {
  const key = recipeKey(site, request);
  return (await all()).find((r) => r.key === key && r.fails < 2) ?? null;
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
