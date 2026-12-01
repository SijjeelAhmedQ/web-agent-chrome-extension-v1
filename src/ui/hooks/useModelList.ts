import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/agent/llm';
import { fetchOpenRouterModels, type OpenRouterModel } from '@/agent/llm/openRouterModels';
import { OPENROUTER_MODELS, presetById } from '@/shared/constants/providers';
import type { ProviderConfig } from '@/shared/types/config';
import { toAgentError } from '@/shared/utils/errors';
import { fetchVoiceModels } from '@/shared/voice/cloudSpeech';

/**
 * The models a picker offers — one design for every model field, two kinds that never mix: voice (speech to text)
 * models on the Voice page, action models (ones that can use tools) everywhere an agent's model is chosen.
 */
export interface PickerModel {
  id: string;
  name: string;
  /** Its price, in words (“$0.0002 / min”, “$0.1 in · $0.5 out / M tokens”, “price varies”). */
  price: string;
  recommended: boolean;
  /** Why it is recommended, or what it is. */
  why?: string;
  /** A price that looks wrong: said so, and last. */
  odd?: boolean;
}

export interface ModelList {
  models: PickerModel[];
  status: 'loading' | 'ok' | 'error';
  message?: string;
  refresh: () => void;
}

/** Voice models: OpenRouter's speech-to-text list, fresh each time it is asked for. */
export function useVoiceModels(): ModelList {
  const [state, setState] = useState<Omit<ModelList, 'refresh'>>({ models: [], status: 'loading' });
  const refresh = useCallback(() => {
    setState((s) => ({ ...s, status: 'loading' }));
    fetchVoiceModels()
      .then((list) => setState({ status: 'ok', models: list.map((m) => ({ id: m.id, name: m.name, price: m.price, recommended: m.recommended, ...(m.why ? { why: m.why } : { why: m.description.split('. ')[0] }), odd: m.odd })) }))
      .catch((err) => setState((s) => ({ ...s, status: 'error', message: toAgentError(err).userMessage })));
  }, []);
  useEffect(refresh, [refresh]);
  return { ...state, refresh };
}

const isOpenRouter = (p?: Pick<ProviderConfig, 'baseUrl'>) => !!p && /openrouter\.ai/i.test(p.baseUrl);
const money = (n: number) => `$${n < 0.1 ? n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`;

/** OpenRouter models that can use tools, ranked: ours first (cheapest first), then all the others cheapest first. */
export function rankActionModels(listed: OpenRouterModel[]): PickerModel[] {
  const ours = new Map(OPENROUTER_MODELS.filter((m) => m.tools).map((m) => [m.id.toLowerCase(), m]));
  const cost = (m: OpenRouterModel) => (m.price && m.price.input >= 0 ? m.price.input + m.price.output / 4 : Number.POSITIVE_INFINITY);
  const out = listed
    // Action models only: they must call tools (no voice model is in OpenRouter's main list, nor one without tools).
    .filter((m) => m.tools || ours.has(m.id.toLowerCase()))
    .map((m) => {
      const known = ours.get(m.id.toLowerCase());
      return {
        model: m,
        pick: {
          id: m.id,
          name: known?.label ?? m.name.replace(/^[^:]+:\s*/, ''),
          price: !m.price ? 'price varies' : m.price.input === 0 && m.price.output === 0 ? 'free' : `${money(m.price.input)} in · ${money(m.price.output)} out / M tokens`,
          recommended: !!known,
          ...(known ? { why: known.note } : {}),
        } satisfies PickerModel,
      };
    });
  // A model of ours OpenRouter didn't list (a router): still offered, at the end of the recommended ones.
  for (const k of ours.values()) if (!out.some((o) => o.pick.id.toLowerCase() === k.id.toLowerCase())) out.push({ model: { id: k.id, name: k.label, tools: true }, pick: { id: k.id, name: k.label, price: 'price varies', recommended: true, why: k.note } });
  return out.sort((a, b) => +b.pick.recommended - +a.pick.recommended || cost(a.model) - cost(b.model) || a.pick.name.localeCompare(b.pick.name)).map((o) => o.pick);
}

/** OpenRouter's list is long and the same for a while: fetched once, then kept for ten minutes. */
let routerCache: { at: number; list: OpenRouterModel[] } | null = null;

/**
 * Action models for a connection: on OpenRouter its whole list of models that can act, with prices (fresh when
 * asked); on another server the models it lists (and the ones we know for it first) — they run there, no price.
 */
export function useActionModels(provider: ProviderConfig | undefined): ModelList {
  const [state, setState] = useState<Omit<ModelList, 'refresh'>>({ models: [], status: 'loading' });
  const key = provider ? `${provider.kind}|${provider.baseUrl}|${provider.apiKey ? 'k' : ''}|${provider.preset}` : '';
  const load = useCallback(
    (fresh: boolean) => {
      if (!provider) return setState({ models: [], status: 'ok' });
      setState((s) => ({ ...s, status: 'loading' }));
      if (isOpenRouter(provider)) {
        if (!fresh && routerCache && Date.now() - routerCache.at < 600_000) return setState({ status: 'ok', models: rankActionModels(routerCache.list) });
        fetchOpenRouterModels(provider)
          .then((list) => {
            routerCache = { at: Date.now(), list };
            setState({ status: 'ok', models: rankActionModels(list) });
          })
          .catch((err) => setState((s) => ({ status: 'error', models: s.models.length ? s.models : rankActionModels([]), message: toAgentError(err).userMessage })));
        return;
      }
      // Another server: ours for it first (with what each is for), then every model it lists.
      const preset = presetById(provider.preset);
      const where = provider.kind === 'ollama' || provider.preset === 'kaggle' ? 'runs on your server' : '';
      const ours: PickerModel[] = (preset.models ?? []).filter((m) => m.tools !== false).map((m) => ({ id: m.id, name: m.label, price: where, recommended: true, why: m.note }));
      setState({ status: 'loading', models: ours });
      createClient(provider)
        .listModels()
        .then((ids) => setState({ status: 'ok', models: [...ours, ...ids.filter((id) => !ours.some((o) => o.id === id)).sort().map((id) => ({ id, name: id, price: where, recommended: false }))] }))
        .catch((err) => setState({ status: ours.length ? 'ok' : 'error', models: ours, message: toAgentError(err).userMessage }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  // A connection being typed in (its address, its key): asked once it stops changing.
  useEffect(() => {
    const t = setTimeout(() => load(false), 400);
    return () => clearTimeout(t);
  }, [load]);
  return { ...state, refresh: () => load(true) };
}
