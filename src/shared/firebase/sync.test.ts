import { describe, expect, it } from 'vitest';
import type { AppConfig, KnowledgeBase } from '@/shared/types/config';
import { normalizeConfig } from '@/shared/storage/configStore';
import { cloudConfig, oneBasePerSite, withLocal } from './sync';

const kb = (id: string, updatedAt: number, entries: { title: string; source?: 'md' | 'crawl'; updatedAt: number }[]): KnowledgeBase =>
  ({ id, name: 'site', sites: ['site.test'], startUrl: '', enabled: true, neverClick: [], pages: [], createdAt: 0, updatedAt, entries: entries.map((e, i) => ({ id: `${id}${i}`, kind: 'rule', content: 'x', enabled: true, createdAt: 0, ...e })) }) as KnowledgeBase;

describe('the cloud copy of the setup', () => {
  it('never holds an API key, and the browser keeps its own', () => {
    const local = normalizeConfig({});
    local.providers = [{ ...local.providers[0], id: 'p1', apiKey: 'sk-or-secret', headroomToken: 'tok' } as never, ...local.providers.slice(1)];
    const up = cloudConfig(local);
    expect(up).not.toContain('sk-or-secret');
    expect(up).not.toContain('"tok"');
    const back = withLocal(JSON.parse(up) as Omit<AppConfig, 'knowledgeBases'>, local);
    expect(back.providers.find((p) => p.id === 'p1')?.apiKey).toBe('sk-or-secret');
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
