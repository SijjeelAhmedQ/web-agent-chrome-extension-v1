import type { VoiceRun } from '../types/config';
import { AgentError } from '../utils/errors';

/**
 * Speech to text on OpenRouter, with the OpenRouter key of Models — no server to run. Its list of speech models is
 * fetched fresh (`/models?output_modalities=transcription`: voice models only, no chat models), and a recording goes
 * to `/audio/transcriptions` as a WAV file.
 */

const OPENROUTER = 'https://openrouter.ai/api/v1';

/** The default, and the first of the recommended ones: Whisper large-v3 turbo — what the Kaggle notebook runs. */
export const DEFAULT_CLOUD_MODEL = 'openai/whisper-large-v3-turbo';

/** Ours, at the top in this order: the cheapest Whisper, a cheap and strong one, the medical one. */
export const RECOMMENDED_VOICE_MODELS: { id: string; why: string }[] = [
  { id: DEFAULT_CLOUD_MODEL, why: 'Cheapest — the same Whisper as the Kaggle notebook.' },
  { id: 'openai/gpt-4o-mini-transcribe', why: 'Cheap, and strong with accents and noise.' },
  { id: 'elevenlabs/scribe-v2-medical', why: 'Tuned for medical terms.' },
];

export interface VoiceModel {
  id: string;
  name: string;
  description: string;
  /** Dollars per minute of audio, when it is priced by time (null: priced by tokens, or a price that looks wrong). */
  perMinute: number | null;
  /** What the price is, in words: “$0.0002 / min”, “priced per token”. */
  price: string;
  recommended: boolean;
  /** Why it is recommended (ours). */
  why?: string;
  /** Its price looks wrong (dollars a minute): shown last, said so. */
  odd: boolean;
}

interface OpenRouterModel {
  id: string;
  name?: string;
  description?: string;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { output_modalities?: string[] };
}

const per = (n: number) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);

/** OpenRouter's speech models, ranked: ours first, then the cheapest; token-priced after; odd prices last. */
export function rankVoiceModels(models: OpenRouterModel[]): VoiceModel[] {
  const out: VoiceModel[] = [];
  for (const m of models) {
    // Voice only: a model that writes text from audio — never a chat model that happens to be in the list.
    if (!m.architecture?.output_modalities?.includes('transcription')) continue;
    const prompt = Number(m.pricing?.prompt ?? NaN);
    const completion = Number(m.pricing?.completion ?? 0);
    const byTime = Number.isFinite(prompt) && !(completion > 0);
    const perMinute = byTime ? prompt * 60 : null;
    // More than a dollar a minute is not a real per-minute price (a unit the list doesn't say).
    const odd = perMinute !== null && perMinute > 1;
    const rec = RECOMMENDED_VOICE_MODELS.find((r) => r.id === m.id);
    out.push({
      id: m.id,
      name: (m.name ?? m.id).replace(/^[^:]+:\s*/, ''),
      description: (m.description ?? '').replace(/\s+/g, ' ').trim(),
      perMinute: odd ? null : perMinute,
      price: odd ? 'price unclear' : perMinute !== null ? `${per(perMinute)} / min` : 'priced per token',
      recommended: !!rec,
      ...(rec ? { why: rec.why } : {}),
      odd,
    });
  }
  const rank = (v: VoiceModel) => (v.recommended ? RECOMMENDED_VOICE_MODELS.findIndex((r) => r.id === v.id) : v.odd ? 3000 : v.perMinute === null ? 2000 : 1000);
  return out.sort((a, b) => rank(a) - rank(b) || (a.perMinute ?? 0) - (b.perMinute ?? 0) || a.id.localeCompare(b.id));
}

/** The speech models OpenRouter has now (no key needed to list them). */
export async function fetchVoiceModels(signal?: AbortSignal): Promise<VoiceModel[]> {
  let res: Response;
  try {
    res = await fetch(`${OPENROUTER}/models?output_modalities=transcription`, { signal });
  } catch (err) {
    if (signal?.aborted) throw new AgentError('cancelled', 'Stopped.');
    throw new AgentError('model_unreachable', "Can't reach OpenRouter to list its voice models.", String(err));
  }
  if (!res.ok) throw new AgentError('model_error', `OpenRouter didn't list its voice models (${res.status}).`);
  const data = (await res.json()) as { data?: OpenRouterModel[] };
  return rankVoiceModels(data.data ?? []);
}

/** 16-bit mono PCM as a WAV file. */
export function pcmToWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const v = new DataView(buf);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, 36 + bytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, bytes, true);
  new Int16Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** What was said, by the chosen OpenRouter model. */
export async function transcribeCloud(voice: VoiceRun, pcm: Int16Array, sampleRate: number, signal?: AbortSignal): Promise<{ text: string; ms: number }> {
  const key = voice.cloudKey?.trim();
  if (!key) throw new AgentError('model_auth', 'Add your OpenRouter key in Models to use OpenRouter for voice.');
  const started = Date.now();
  const body = {
    model: voice.cloudModel?.trim() || DEFAULT_CLOUD_MODEL,
    input_audio: { data: base64(pcmToWav(pcm, sampleRate)), format: 'wav' },
    language: (voice.lang || 'en-US').split('-')[0],
    ...(voice.vocabulary.trim() ? { prompt: voice.vocabulary.trim().slice(0, 1000) } : {}),
    // Patients' names may be in what is said: by default only providers that keep no data hear it.
    ...(voice.noDataKept !== false ? { provider: { zdr: true } } : {}),
  };
  let res: Response;
  try {
    res = await fetch(`${OPENROUTER}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (signal?.aborted) throw new AgentError('cancelled', 'Stopped.');
    throw new AgentError('model_unreachable', "Can't reach OpenRouter.", String(err));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    if (res.status === 401) throw new AgentError('model_auth', 'OpenRouter rejected the key — check it in Models.', detail);
    if (res.status === 402) throw new AgentError('model_error', 'Your OpenRouter credit has run out.', detail);
    if (res.status === 404 && voice.noDataKept !== false)
      throw new AgentError('model_not_found', 'No provider of this voice model keeps no data. Pick another model, or turn off “Only providers that keep no data”.', detail);
    throw new AgentError('model_error', `OpenRouter couldn't transcribe (${res.status}).`, detail);
  }
  const data = (await res.json()) as { text?: string };
  return { text: (data.text ?? '').trim(), ms: Date.now() - started };
}
