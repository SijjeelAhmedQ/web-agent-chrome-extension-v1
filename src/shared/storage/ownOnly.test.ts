import { describe, expect, it } from 'vitest';
import type { AgentConfig, AppConfig, CustomToolConfig, SkillConfig } from '@/shared/types/config';
import { defaultConfig, GENERAL_AGENT_ID, INTERNAL_SKILLS } from '@/shared/constants/defaults';
import { buildToolset } from '@/agent/tools/registry';
import { withSharedTools, toolsText } from '@/shared/firebase/sharedTools';
import { normalizeConfig, withOnlyOwnAgentsAndSkills } from './configStore';

const agent = (id: string, extra: Partial<AgentConfig> = {}): AgentConfig => ({ ...defaultConfig().agents[0], id, name: id, ...extra });
const skill = (id: string): SkillConfig => ({ id, name: id, description: '', instructions: 'x', activation: 'on-demand', sites: [], createdAt: 0, updatedAt: 0 });
const tool = (id: string): CustomToolConfig => ({ id, name: id, label: id, description: 'd', method: 'POST', url: 'https://x.test', headers: '', params: [], needsApproval: true, createdAt: 0, updatedAt: 0 });

/** An account from before: the extension's agents and skills, and some of its own. */
function before(): AppConfig {
  const c = normalizeConfig({});
  c.agents = [
    agent(GENERAL_AGENT_ID, { skillIds: ['skill-forms', 'skill-summaries', 'skill-records'] }),
    agent('agent-indici'),
    agent('agent-octans-old'),
    agent('agent_mine1', { skillIds: ['skill_mine', 'skill-records'] }),
    agent('agent_team', { team: { memberIds: ['agent_mine1', 'agent-indici'], parallel: true, maxParallel: 2, tidyUp: true } }),
  ];
  c.skills = [skill('skill-forms'), skill('skill-summaries'), skill('skill-records'), skill('skill_mine')];
  c.sites = [{ ...normalizeConfig({ sites: [{ id: 's', name: 's', sites: ['a.test'] } as never] }).sites[0], agentIds: ['agent-indici', 'agent_mine1'], skillIds: ['skill-records', 'skill_mine'] }];
  c.settings.defaultAgentId = 'agent-indici';
  return c;
}

describe('only the agents and skills the user made', () => {
  it('a new user has the General Agent and no skills', () => {
    const c = normalizeConfig({});
    expect(c.agents.map((a) => a.id)).toEqual([GENERAL_AGENT_ID]);
    expect(c.skills).toEqual([]);
  });

  it('the General Agent still loads form filling and summaries when it needs them, unseen in the list', () => {
    const c = normalizeConfig({});
    const ids = buildToolset(c.agents[0], c, 'https://x.test').onDemandSkills.map((s) => s.id);
    expect(ids).toEqual(INTERNAL_SKILLS.map((s) => s.id));
  });

  it('takes away what the extension brought, keeps what the user made, and fixes what pointed at it', () => {
    const c = withOnlyOwnAgentsAndSkills(before(), 'waleedcontroller');
    expect(c.agents.map((a) => a.id)).toEqual([GENERAL_AGENT_ID, 'agent_mine1', 'agent_team']);
    expect(c.skills.map((s) => s.id)).toEqual(['skill_mine']);
    expect(c.agents[0].skillIds).toEqual(['skill-forms', 'skill-summaries']);
    expect(c.agents[1].skillIds).toEqual(['skill_mine']);
    expect(c.agents[2].team?.memberIds).toEqual(['agent_mine1']);
    expect(c.sites[0].agentIds).toEqual(['agent_mine1']);
    expect(c.sites[0].skillIds).toEqual(['skill_mine']);
    expect(c.settings.defaultAgentId).toBe(GENERAL_AGENT_ID);
    expect(c.settings.defaultsRemoved).toBe(true);
  });

  it('leaves sijjeeladmin as is, and runs once', () => {
    const b = before();
    expect(withOnlyOwnAgentsAndSkills(b, 'SijjeelAdmin')).toBe(b);
    const once = withOnlyOwnAgentsAndSkills(before(), 'feroz');
    once.agents.push(agent('agent-later'));
    expect(withOnlyOwnAgentsAndSkills(once, 'feroz')).toBe(once);
  });
});

describe('one tool list for everyone', () => {
  it('takes the shared tools and edits; one only this browser had is kept aside, unused', () => {
    const c = normalizeConfig({});
    c.customTools = [tool('tool_mine'), tool('tool_shared')];
    const next = withSharedTools(c, { customTools: [tool('tool_shared'), tool('tool_new')], toolOverrides: { click: { alwaysAsk: true } } });
    expect(next.customTools.map((t) => t.id)).toEqual(['tool_shared', 'tool_new']);
    expect(next.settings.toolOverrides).toEqual({ click: { alwaysAsk: true } });
    expect(next.settings.retiredCustomTools?.map((t) => t.id)).toEqual(['tool_mine']);
    expect(next.settings.retiredToolOverrides).toBeUndefined();
    expect(toolsText(next)).toBe(toolsText(withSharedTools(next, { customTools: next.customTools, toolOverrides: { click: { alwaysAsk: true } } })));
  });

  it('keeps its own edits to the built-in tools aside, the first time', () => {
    const c = normalizeConfig({});
    c.settings.toolOverrides = { type: { description: 'mine' } };
    const next = withSharedTools(c, { customTools: [], toolOverrides: {} });
    expect(next.settings.toolOverrides).toEqual({});
    expect(next.settings.retiredToolOverrides).toEqual({ type: { description: 'mine' } });
  });

  it('keeps each user’s own switches (a tool off for them)', () => {
    const c = normalizeConfig({});
    c.settings.disabledToolIds = ['click'];
    expect(withSharedTools(c, { customTools: [], toolOverrides: {} }).settings.disabledToolIds).toEqual(['click']);
  });
});
