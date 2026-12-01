import { describe, expect, it } from 'vitest';
import { pcmToWav, rankVoiceModels } from './cloudSpeech';

const m = (id: string, prompt: string, completion = '0', out = ['transcription']) => ({ id, name: id, pricing: { prompt, completion }, architecture: { output_modalities: out } });

describe('OpenRouter voice models', () => {
  it('voice only; ours first, then cheapest, per-token after, odd prices last', () => {
    const ranked = rankVoiceModels([
      m('openai/whisper-1', '0.0001'),
      m('microsoft/mai-transcribe-2', '0.1'),
      m('google/gemini-3.5-transcribe', '0.000002', '0.000012'),
      m('anthropic/claude-x', '0.000003', '0.000015', ['text']),
      m('elevenlabs/scribe-v2-medical', '0.0000611'),
      m('qwen/qwen3-asr-0.6b', '0.0000033'),
      m('openai/whisper-large-v3-turbo', '0.0000033'),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(['openai/whisper-large-v3-turbo', 'elevenlabs/scribe-v2-medical', 'qwen/qwen3-asr-0.6b', 'openai/whisper-1', 'google/gemini-3.5-transcribe', 'microsoft/mai-transcribe-2']);
    expect(ranked[0]).toMatchObject({ recommended: true, price: '$0.0002 / min' });
    expect(ranked.find((r) => r.id.includes('gemini'))?.price).toBe('priced per token');
    expect(ranked.at(-1)).toMatchObject({ odd: true, price: 'price unclear' });
  });

  it('a recording as a WAV file', () => {
    const wav = pcmToWav(new Int16Array([1, -1, 300]), 16000);
    expect(wav.length).toBe(44 + 6);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16000);
  });
});
