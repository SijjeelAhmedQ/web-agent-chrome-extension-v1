import { crawlerSettings } from '@/shared/constants/defaults';
import type { AppConfig, ProviderConfig } from '@/shared/types/config';
import { resolveProvider } from './agentRun';

/**
 * The model for knowledge work that is not a task (clean-up, lessons): the crawler's (Knowledge Gather Agent settings),
 * else the default agent's for that address.
 */
export function workerModel(config: AppConfig, url: string): { provider: ProviderConfig; model: string } {
  const s = crawlerSettings(config.settings);
  const own = s.providerId ? config.providers.find((p) => p.id === s.providerId) : undefined;
  if (own) return { provider: own, model: s.model.trim() || own.defaultModel.trim() };
  const agent = config.agents.find((a) => a.id === config.settings.defaultAgentId) ?? config.agents[0];
  const r = resolveProvider(agent, config, url);
  return { provider: r.provider, model: s.model.trim() || r.model };
}
