import { modelLabel, REFERENCE_PRICE } from '../constants/providers';
import type { ModelCallRecord, ModelTier, TaskRoute } from '../types/history';
import { formatDuration } from './index';

/** A task's model calls added up. `cost` counts only the calls whose server reported one (`priced` of them). */
export interface CostSummary {
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cost: number;
  priced: number;
}

export function summarizeCalls(calls: ModelCallRecord[] = []): CostSummary {
  const sum: CostSummary = { calls: calls.length, inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0, cost: 0, priced: 0 };
  for (const c of calls) {
    sum.inputTokens += c.inputTokens ?? 0;
    sum.cachedTokens += c.cachedTokens ?? 0;
    sum.outputTokens += c.outputTokens ?? 0;
    sum.reasoningTokens += c.reasoningTokens ?? 0;
    if (typeof c.cost === 'number') {
      sum.cost += c.cost;
      sum.priced++;
    }
  }
  return sum;
}

/** “$0.0123” — four places under a cent, so a tenth of a cent still shows. */
export function formatCost(dollars: number): string {
  if (dollars === 0) return '$0';
  return dollars < 0.01 ? `$${dollars.toFixed(4)}` : dollars < 1 ? `$${dollars.toFixed(3)}` : `$${dollars.toFixed(2)}`;
}

/**
 * What these calls would cost on OpenRouter's default model (REFERENCE_PRICE), for a server that reports no cost:
 * `plain` with no prompt cache, `cached` with the part of the prompt that stays the same all task (instructions,
 * knowledge, tools) read from the cache from the second call of each kind on — the cache's price, about a tenth.
 */
export function estimateCost(calls: ModelCallRecord[] = []): { plain: number; cached: number } {
  const p = REFERENCE_PRICE;
  const seen = new Set<string>();
  let plain = 0;
  let cached = 0;
  for (const c of calls) {
    const input = c.inputTokens ?? 0;
    const output = (c.outputTokens ?? 0) * p.output;
    plain += ((input - (c.cachedTokens ?? 0)) * p.input + (c.cachedTokens ?? 0) * p.cachedInput + output) / 1e6;
    // Calls with another prompt start (the decision model's, an answer written without tools) have their own cache.
    const kind = `${c.role}${c.parts.tools ? '' : ' no tools'}`;
    const total = c.parts.system + c.parts.knowledge + c.parts.tools + c.parts.pages + c.parts.rest;
    const fixed = seen.has(kind) && total ? Math.round((input * (c.parts.system + c.parts.knowledge + c.parts.tools)) / total) : 0;
    seen.add(kind);
    const hit = Math.max(fixed, c.cachedTokens ?? 0);
    cached += ((input - hit) * p.input + hit * p.cachedInput + output) / 1e6;
  }
  return { plain, cached };
}

/** “about $0.015 (with the cache) to $0.029 on Gemini 3.8 Flash” — for calls whose server reported no cost. */
export function describeEstimate(calls: ModelCallRecord[] = []): string {
  if (!calls.length || calls.some((c) => typeof c.cost === 'number')) return '';
  const { plain, cached } = estimateCost(calls);
  const range = formatCost(cached) === formatCost(plain) ? formatCost(plain) : `${formatCost(cached)} (with the cache) to ${formatCost(plain)}`;
  return `on OpenRouter's ${REFERENCE_PRICE.model} about ${range}`;
}

/** “12.3k” tokens. */
export function formatTokens(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

const TIER_NAME: Record<ModelTier | 'chooser', string> = { small: 'Small model', medium: 'Medium model', big: 'Big model', chooser: 'Jev' };

/** Why a task got its models, then each model's part: “Small model · deepseek… · 15 calls · 200000 in · 900 out · $0.0021”. */
export function describeRoute(route: TaskRoute | undefined, calls: ModelCallRecord[] = []): string[] {
  if (!route) return [];
  const said = route.word ? ` (“${route.word}”)` : '';
  if (!route.tier) return describePicked(route, said, calls);
  const head = {
    code: `Small task${said}: the code did it with no model, so 0 tokens and $0.0000.`,
    clicks: `Small task, only UI clicks${said}: the small model did it, without Jev.`,
    analysis: `Data analysis${said}: the small model did the clicks and the reading; Jev chose the ${route.tier} model to write the analysis.`,
    judged: `Changes a record or needs decisions${said}: Jev chose the ${route.tier} model and decided each step.`,
  }[route.kind];
  const stuck = route.stuckTier ? ` The small model got stuck, so Jev took over with the ${route.stuckTier} model.` : '';
  const parts = (['small', 'medium', 'big', 'chooser'] as const).flatMap((tier) => {
    const own = calls.filter((c) => c.tier === tier);
    if (!own.length) return [];
    const s = summarizeCalls(own);
    const cost = s.priced ? formatCost(s.cost) : 'cost not reported';
    return [`${TIER_NAME[tier]} · ${own[0].model} · ${s.calls} call${s.calls === 1 ? '' : 's'} · ${s.inputTokens} in (${s.cachedTokens} cached) · ${s.outputTokens} out · ${cost}`];
  });
  return [`${head}${stuck}`, ...parts];
}

/** The same, for a model picked from the user's list: then each model's part, the decision model's apart. */
function describePicked(route: TaskRoute, said: string, calls: ModelCallRecord[]): string[] {
  const name = (id?: string) => (id ? modelLabel(id) : 'the model');
  const chooser = route.chooser ? `the decision model (${name(route.chooser)})` : 'the decision model';
  const head = {
    code: `Small task${said}: the code did it with no model, so 0 tokens and $0.0000.`,
    clicks: `Small task, only UI clicks${said}: the cheapest model on your list (${name(route.model)}) did it, without asking the decision model.`,
    analysis: route.fallback
      ? `Data analysis${said}: ${name(route.reader)} did the clicks and the reading; ${chooser} named no model on your list, so the agent's own model (${name(route.model)}) wrote the analysis.`
      : `Data analysis${said}: ${name(route.reader)} did the clicks and the reading; ${chooser} chose ${name(route.model)} to write the analysis.`,
    judged: route.fallback
      ? `Changes a record or needs care${said}: ${chooser} named no model on your list, so the agent's own model (${name(route.model)}) did it.`
      : `Changes a record or needs care${said}: ${chooser} chose ${name(route.model)} to do it.`,
  }[route.kind];
  const stuck = route.stuckModel ? ` ${name(route.kind === 'analysis' ? route.reader : route.model)} got stuck, so ${chooser} chose ${name(route.stuckModel)} to carry on.` : '';
  const groups = new Map<string, ModelCallRecord[]>();
  for (const c of calls) {
    const key = c.role === 'decider' ? `Decision model · ${c.model}` : modelLabel(c.model) === c.model ? c.model : `${modelLabel(c.model)} · ${c.model}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const parts = [...groups].map(([key, own]) => {
    const s = summarizeCalls(own);
    const cost = s.priced ? formatCost(s.cost) : 'cost not reported';
    return `${key} · ${s.calls} call${s.calls === 1 ? '' : 's'} · ${s.inputTokens} in (${s.cachedTokens} cached) · ${s.outputTokens} out · ${cost}`;
  });
  return [`${head}${stuck}`, ...parts];
}

/** One line of the log, as text: for Copy steps and reports. */
export function describeCall(c: ModelCallRecord, i: number): string {
  const served = c.servedBy && c.servedBy !== c.model ? `${c.model} → ${c.servedBy}` : c.model;
  const model = c.tier ? `${TIER_NAME[c.tier]} ${served}` : c.role === 'decider' ? `Decision model ${served}` : served;
  const tokens = [
    `in ${c.inputTokens ?? '?'}${c.estimated ? ' (estimated)' : ''}`,
    c.cachedTokens ? `cached ${c.cachedTokens}` : '',
    `out ${c.outputTokens ?? '?'}`,
    c.reasoningTokens ? `thinking ${c.reasoningTokens}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const p = c.parts;
  const parts = `prompt: knowledge ${p.knowledge}, rules ${p.system}, tools ${p.tools}, pages ${p.pages}, steps ${p.rest}`;
  const cost = typeof c.cost === 'number' ? formatCost(c.cost) : 'cost not reported';
  return `${i + 1}. ${c.purpose} · ${model} · ${formatDuration(c.durationMs)} · ${tokens} · ${cost} · ${parts}${c.did ? `\n   → ${c.did}` : ''}`;
}

/** The whole log as text, with its total first, then why these models and what each part cost. */
export function describeCalls(calls: ModelCallRecord[] = [], route?: TaskRoute): string {
  if (!calls.length) return describeRoute(route).join('\n');
  const s = summarizeCalls(calls);
  const estimate = describeEstimate(calls);
  const total = `Model calls: ${s.calls} · ${s.inputTokens} tokens in (${s.cachedTokens} cached) · ${s.outputTokens} out · ${s.priced ? formatCost(s.cost) : 'cost not reported'}${estimate ? ` (${estimate})` : ''}`;
  return [total, ...describeRoute(route, calls), ...calls.map(describeCall)].join('\n');
}

/** What a task cost, as its server reported (null when none of its calls was priced). */
export function taskCost(t: { calls?: ModelCallRecord[] }): number | null {
  const s = summarizeCalls(t.calls);
  return s.priced ? s.cost : null;
}

/**
 * Cost per finished task — what a task that worked costs on average — and what went on tasks that failed or were
 * stopped (spent for nothing). Only priced tasks count.
 */
export function costPerSuccess(tasks: { status: string; calls?: ModelCallRecord[] }[]): { done: number; doneCost: number; perDone: number; wasted: number; wastedTasks: number } {
  let done = 0;
  let doneCost = 0;
  let wasted = 0;
  let wastedTasks = 0;
  for (const t of tasks) {
    const c = taskCost(t);
    if (c === null) continue;
    if (t.status === 'done') {
      done++;
      doneCost += c;
    } else if (t.status === 'failed' || t.status === 'cancelled') {
      wastedTasks++;
      wasted += c;
    }
  }
  // Each success carries the failures' cost too: what getting one thing done really costs.
  return { done, doneCost, perDone: done ? (doneCost + wasted) / done : 0, wasted, wastedTasks };
}
