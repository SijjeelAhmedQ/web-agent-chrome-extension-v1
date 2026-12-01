import { describe, expect, it } from 'vitest';
import { rankActionModels } from './useModelList';

describe('action models in the picker', () => {
  it('only models that can act; ours on top (cheapest first), then the rest cheapest first; prices in words', () => {
    const ranked = rankActionModels([
      { id: 'x/pricey', name: 'Pricey', price: { input: 3, output: 15 }, tools: true },
      { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', price: { input: 0.1, output: 0.5 }, tools: true },
      { id: 'x/no-tools', name: 'No tools', price: { input: 0.01, output: 0.01 }, tools: false },
      { id: '~deepseek/deepseek-flash-latest', name: 'DeepSeek', price: { input: 0.02, output: 0.2 }, tools: true },
      { id: 'x/cheap', name: 'Cheap', price: { input: 0.05, output: 0.1 }, tools: true },
      { id: 'x/free', name: 'Free one', price: { input: 0, output: 0 }, tools: true },
    ]);
    expect(ranked.map((m) => m.id)).not.toContain('x/no-tools');
    expect(ranked.filter((m) => m.recommended).map((m) => m.id).slice(0, 2)).toEqual(['~deepseek/deepseek-flash-latest', 'anthropic/claude-haiku-5.5']);
    expect(ranked.filter((m) => !m.recommended).map((m) => m.id)).toEqual(['x/free', 'x/cheap', 'x/pricey']);
    expect(ranked.find((m) => m.id === 'x/free')?.price).toBe('free');
    expect(ranked.find((m) => m.id === 'x/cheap')?.price).toBe('$0.05 in · $0.1 out / M tokens');
  });
});
