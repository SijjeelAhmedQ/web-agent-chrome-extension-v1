import { describe, expect, it } from 'vitest';
import { GENERAL_AGENT_ID, OLD_READER_ID } from '@/shared/constants/defaults';
import type { AgentConfig, AppConfig, SiteProfile } from '@/shared/types/config';
import { normalizeConfig, withoutIndiciAgents } from './configStore';

const agent = (id: string, name: string, extra: Partial<AgentConfig> = {}): AgentConfig =>
  ({ id, name, description: '', avatar: { icon: 'Bot', color: '#000' }, instructions: '', providerId: null, model: '', temperature: 0.2, maxSteps: 25, confirmation: 'smart', toolIds: ['read_page'], skillIds: [], createdAt: 1, updatedAt: 1, ...extra }) as AgentConfig;
const site = (id: string, agentIds: string[]) =>
  ({ id, name: id, sites: [`${id}.test`], enabled: true, agentIds, knowledge: [], neverClick: [], skillIds: [], customToolIds: [], disabledSkillIds: [], disabledToolIds: [], createdAt: 1, updatedAt: 1 }) as unknown as SiteProfile;

describe('the General Agent (Assistant + Reader in one)', () => {
  it('a new user has the General Agent only', () => {
    const c = normalizeConfig(undefined);
    expect(c.agents.map((a) => [a.id, a.name])).toEqual([[GENERAL_AGENT_ID, 'General Agent']]);
    expect(c.settings.defaultAgentId).toBe(GENERAL_AGENT_ID);
  });

  it('an old setup: the Assistant becomes it, keeping its model; the Reader goes; sites and the default follow', () => {
    const raw = {
      agents: [agent(GENERAL_AGENT_ID, 'Assistant', { model: 'my/model', skillIds: ['skill-forms'], description: 'Does tasks on any website — x' }), agent(OLD_READER_ID, 'Reader', { skillIds: ['skill-summaries'] }), agent('agent-octans', 'Octans')],
      sites: [site('a', [OLD_READER_ID, 'agent-octans'])],
      settings: { defaultAgentId: OLD_READER_ID },
    } as unknown as Partial<AppConfig>;
    const c = normalizeConfig(raw);
    expect(c.agents.map((a) => a.id)).toEqual([GENERAL_AGENT_ID, 'agent-octans']);
    const g = c.agents[0];
    expect([g.name, g.model]).toEqual(['General Agent', 'my/model']);
    expect(g.skillIds).toEqual(['skill-forms', 'skill-summaries']);
    expect(c.sites[0].agentIds).toEqual([GENERAL_AGENT_ID, 'agent-octans']);
    expect(c.settings.defaultAgentId).toBe(GENERAL_AGENT_ID);
    // What was read is left as it was.
    expect((raw.agents as AgentConfig[])[0].name).toBe('Assistant');
  });

  it('a name the user gave the Assistant stays', () => {
    const c = normalizeConfig({ agents: [agent(GENERAL_AGENT_ID, 'My helper')] } as Partial<AppConfig>);
    expect(c.agents[0].name).toBe('My helper');
  });
});

describe('the Indici agents: sijjeeladmin only', () => {
  const setup = () =>
    normalizeConfig({
      agents: [agent(GENERAL_AGENT_ID, 'General Agent'), agent('agent-indici', 'indici agent'), agent('agent-smart-inbox', 'indici smart inbox agent')],
      sites: [site('site_indici', ['agent-indici']), site('site-smart-inbox', ['agent-smart-inbox'])],
      settings: { defaultAgentId: 'agent-indici' },
    } as unknown as Partial<AppConfig>);

  it('taken away from another account; its Indici sites stay', () => {
    const c = withoutIndiciAgents(setup(), 'waleedcontroller');
    expect(c.agents.map((a) => a.id)).toEqual([GENERAL_AGENT_ID]);
    expect(c.sites.map((s) => [s.id, s.agentIds])).toEqual([['site_indici', []], ['site-smart-inbox', []]]);
    expect(c.settings.defaultAgentId).toBe(GENERAL_AGENT_ID);
    expect(c.settings.indiciAgentsRemoved).toBe(true);
  });

  it('kept for sijjeeladmin', () => {
    const before = setup();
    expect(withoutIndiciAgents(before, 'SijjeelAdmin')).toBe(before);
  });

  it('once: an Indici agent added again later stays', () => {
    const once = withoutIndiciAgents(setup(), 'waleedcontroller');
    const again = { ...once, agents: [...once.agents, agent('agent-indici', 'indici agent')] };
    expect(withoutIndiciAgents(again, 'waleedcontroller')).toBe(again);
  });
});
