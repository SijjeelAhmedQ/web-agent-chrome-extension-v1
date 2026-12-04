import { describe, expect, it } from 'vitest';
import { appName, cleanAppName, DEFAULT_APP_NAME, keepAppName, subscribeAppName } from './appName';

describe('the extension’s name', () => {
  it('is “Web Agent” until changed', () => expect(DEFAULT_APP_NAME).toBe('Web Agent'));

  it('is tidied: one space between words, at most 40 letters', () => {
    expect(cleanAppName('  Care   Flow  ')).toBe('Care Flow');
    expect(cleanAppName('x'.repeat(60))).toHaveLength(40);
  });

  it('changes for every page that shows it, and an empty one is the default', async () => {
    let seen = 0;
    const stop = subscribeAppName(() => seen++);
    await keepAppName('Care Flow').catch(() => undefined);
    expect(appName()).toBe('Care Flow');
    await keepAppName('   ').catch(() => undefined);
    expect(appName()).toBe(DEFAULT_APP_NAME);
    expect(seen).toBe(2);
    stop();
  });
});
