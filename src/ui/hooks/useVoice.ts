import { useMemo } from 'react';
import type { VoiceRun } from '@/shared/types/config';
import { useAppSelector } from '@/store';

/** The voice settings, with the OpenRouter key of Models added for the OpenRouter engine (never saved with them). */
export function useVoice(): VoiceRun {
  const voice = useAppSelector((s) => s.config.config.settings.voice);
  const providers = useAppSelector((s) => s.config.config.providers);
  const cloudKey = providers.find((p) => p.preset === 'openrouter' && p.apiKey.trim())?.apiKey;
  return useMemo(() => ({ ...voice, ...(cloudKey ? { cloudKey } : {}) }), [voice, cloudKey]);
}
