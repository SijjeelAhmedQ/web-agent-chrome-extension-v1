import { describe, expect, it } from 'vitest';
import type { AppConfig, KnowledgeBase } from '@/shared/types/config';
import { normalizeConfig } from '@/shared/storage/configStore';
import { configActions, configSlice } from '@/store/configSlice';
import { cloudConfig, oneBasePerSite, toDeleteInCloud, withLocal } from './sync';

const kb = (id: string, updatedAt: number, entries: { title: string; source?: 'md' | 'crawl'; updatedAt: number }[]): KnowledgeBase =>
  ({ id, name: 'site', sites: ['site.test'], startUrl: '', enabled: true, neverClick: [], pages: [], createdAt: 0, updatedAt, entries: entries.map((e, i) => ({ id: `${id}${i}`, kind: 'rule', content: 'x', enabled: true, createdAt: 0, ...e })) }) as KnowledgeBase;

describe('the cloud copy of the setup', () => {
  it('is the same text however its keys were ordered (chrome.storage sorts them; a setup made in memory does not)', () => {
    const a = normalizeConfig({});
    const sorted = JSON.parse(JSON.stringify(a, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v)));
    expect(cloudConfig(sorted)).toBe(cloudConfig(a));
  });

  it('never holds an API key, and the browser keeps its own', () => {
    const local = normalizeConfig({});
    local.providers = [{ ...local.providers[0], id: 'p1', apiKey: 'sk-or-secret', headroomToken: 'tok' } as never, ...local.providers.slice(1)];
    const up = cloudConfig(local);
    expect(up).not.toContain('sk-or-secret');
    expect(up).not.toContain('"tok"');
    const back = withLocal(JSON.parse(up) as Omit<AppConfig, 'knowledgeBases'>, local);
    expect(back.providers.find((p) => p.id === 'p1')?.apiKey).toBe('sk-or-secret');
  });

  it('keeps this browser’s key when the cloud’s connection has another id, and a connection only here', () => {
    const local = normalizeConfig({});
    const base = local.providers[0] ?? ({ preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', kind: 'openai', name: 'OpenRouter', defaultModel: 'x', createdAt: 0 } as never);
    local.providers = [
      { ...base, id: 'mine', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-mine' } as never,
      { ...base, id: 'ollama-here', preset: 'ollama', baseUrl: 'http://localhost:11434', apiKey: 'k2' } as never,
    ];
    const remote = JSON.parse(cloudConfig({ ...local, providers: [{ ...base, id: 'theirs', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1/', apiKey: '' } as never] }));
    const back = withLocal(remote, local);
    expect(back.providers.find((p) => p.id === 'theirs')?.apiKey).toBe('sk-or-mine');
    expect(back.providers.find((p) => p.id === 'ollama-here')?.apiKey).toBe('k2');
    expect(back.providers.some((p) => p.id === 'mine')).toBe(false);
  });

  it('joins two knowledge bases of one site, the user’s own entries kept', () => {
    const mine = kb('a', 1, [{ title: 'Tags are deactivated', source: 'md', updatedAt: 1 }, { title: 'Old rule', updatedAt: 1 }]);
    const theirs = kb('b', 9, [{ title: 'Tags are deactivated', source: 'crawl', updatedAt: 9 }, { title: 'New rule', updatedAt: 9 }]);
    const [one, ...more] = oneBasePerSite([mine, theirs]);
    expect(more).toHaveLength(0);
    expect(one.id).toBe('b');
    expect(one.entries.map((e) => `${e.title}:${e.source}`).sort()).toEqual(['New rule:undefined', 'Old rule:undefined', 'Tags are deactivated:md'].sort());
  });
});

describe('deleting knowledge in the cloud', () => {
  const withBases = (...ids: string[]) => ({ ...normalizeConfig({}), knowledgeBases: ids.map((id) => kb(id, 1, [])) });
  const state = (config: AppConfig) => ({ config, hydrated: true, revision: 0 });

  it('never deletes the cloud’s knowledge because this browser’s data was emptied (2026-12-02: an account lost its knowledge)', () => {
    expect(toDeleteInCloud(['octans', 'indici'], normalizeConfig({}))).toEqual([]);
  });

  it('deletes in the cloud only the knowledge base the user deleted', () => {
    const after = configSlice.reducer(state(withBases('octans', 'indici')), configActions.deleteKnowledgeBase('octans')).config;
    expect(after.settings.deletedKnowledgeBaseIds).toEqual(['octans']);
    expect(toDeleteInCloud(['octans', 'indici'], after)).toEqual(['octans']);
  });

  it('brings a deleted knowledge base back when it is added again', () => {
    let s = configSlice.reducer(state(withBases('octans')), configActions.deleteKnowledgeBase('octans'));
    s = configSlice.reducer(s, configActions.upsertKnowledgeBase(kb('octans', 2, [])));
    expect(s.config.settings.deletedKnowledgeBaseIds).toEqual([]);
    expect(toDeleteInCloud(['octans'], s.config)).toEqual([]);
  });

  it('a replaced setup deletes the bases it drops and keeps the ones it has', () => {
    const s = configSlice.reducer(state(withBases('a', 'b')), configActions.replaceConfig(withBases('b', 'c')));
    expect(s.config.settings.deletedKnowledgeBaseIds).toEqual(['a']);
  });

  it('keeps the deletions of both browsers', () => {
    const local = withBases();
    local.settings.deletedKnowledgeBaseIds = ['here'];
    const remote = withBases();
    remote.settings.deletedKnowledgeBaseIds = ['there'];
    expect(withLocal(JSON.parse(cloudConfig(remote)), local).settings.deletedKnowledgeBaseIds?.sort()).toEqual(['here', 'there']);
  });
});
