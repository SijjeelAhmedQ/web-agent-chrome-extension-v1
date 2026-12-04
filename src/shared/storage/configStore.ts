import { withoutDuplicates } from '@/shared/utils/knowledgeKeys';
import { BUILT_IN_AGENTS, BUILT_IN_SITES, BUILT_IN_SKILLS, BUILT_IN_STAMP } from '../constants/builtIn';
import { defaultConfig, DEFAULT_SETTINGS, GENERAL_AGENT_DESCRIPTION, GENERAL_AGENT_ID, GENERAL_AGENT_NAME, INTERNAL_SKILLS, OLD_READER_ID } from '../constants/defaults';
import { DEFAULT_DECISION_MODEL, DEFAULT_PICKABLE_MODELS } from '../constants/providers';
import { BUILT_IN_TOOL_IDS, BUILT_IN_TOOLS, LEGACY_TOOL_IDS } from '../constants/tools';
import type { AppConfig, KnowledgeBase, SiteProfile } from '../types/config';
import { getItem, setItem, watchItem } from './storage';

export const CONFIG_KEY = 'wa.config';
/** When the automatic backup file was last written. */
export const BACKUP_AT_KEY = 'wa.backupAt';
/** Set when the extension has just been installed: the options page offers to restore a backup. */
export const FRESH_INSTALL_KEY = 'wa.freshInstall';

/** Fills in anything missing from an older or imported config. */
/** The setup without secrets: API keys and custom tools' headers emptied — for files that leave the browser. */
export function stripKeys(config: AppConfig): AppConfig {
  const copy = structuredClone(config);
  copy.providers = copy.providers.map((p) => ({ ...p, apiKey: '', ...(p.headroomToken ? { headroomToken: '' } : {}) }));
  copy.customTools = copy.customTools.map((t) => ({ ...t, headers: '' }));
  // The speech server's key (the Kaggle notebook's): it went into every backup file, in plain text.
  if (copy.settings?.voice) copy.settings.voice = { ...copy.settings.voice, key: '' };
  return copy;
}

/**
 * Adds a file's agents, skills, custom tools and sites to the current setup — the file's version
 * wins for the same id — and connections it has that are not here yet (their keys stay empty).
 * Settings, existing connections and their keys are left as they are.
 */
export function mergeConfig(current: AppConfig, raw: Partial<AppConfig>): { config: AppConfig; added: Record<'agents' | 'skills' | 'customTools' | 'sites', number> } {
  // Only what the file holds: the setup that comes with the extension isn't in it.
  const incoming = normalizeConfig({ ...raw, agents: raw.agents ?? [] }, false);
  const byId = <T extends { id: string }>(mine: T[], theirs: T[]) => {
    const out = [...mine];
    for (const t of theirs) {
      const i = out.findIndex((m) => m.id === t.id);
      if (i >= 0) out[i] = t;
      else out.push(t);
    }
    return out;
  };
  const fromFile = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  // A connection to an address already set up here is that one (with its key): the file's agents and
  // sites use it. Only connections to new addresses are added (their keys are left empty).
  const sameAs = new Map<string, string>();
  const keys = new Map<string, string>();
  const newProviders = (Array.isArray(raw.providers) ? incoming.providers : []).filter((p) => {
    const here = current.providers.find((c) => c.id === p.id || (c.baseUrl.replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, '') && c.preset === p.preset));
    if (here) {
      sameAs.set(p.id, here.id);
      if (!here.apiKey && p.apiKey) keys.set(here.id, p.apiKey);
    }
    return !here;
  });
  const provider = (id: string | null) => (id && sameAs.has(id) ? sameAs.get(id)! : id);
  const config: AppConfig = {
    ...current,
    agents: byId(current.agents, Array.isArray(raw.agents) ? incoming.agents.map((a) => ({ ...a, providerId: provider(a.providerId) })) : []),
    skills: byId(current.skills, Array.isArray(raw.skills) ? incoming.skills : []),
    customTools: byId(current.customTools, Array.isArray(raw.customTools) ? incoming.customTools : []),
    sites: byId(current.sites, incoming.sites.map((s) => ({ ...s, providerId: provider(s.providerId) }))),
    knowledgeBases: byId(current.knowledgeBases ?? [], incoming.knowledgeBases),
    providers: [...current.providers.map((p) => (keys.has(p.id) ? { ...p, apiKey: keys.get(p.id)! } : p)), ...newProviders],
  };
  return { config: normalizeConfig(config, false), added: { agents: fromFile(raw.agents), skills: fromFile(raw.skills), customTools: fromFile(raw.customTools), sites: fromFile(raw.sites) } };
}

/**
 * Keeps the setup that came with earlier versions of the extension (the Indici sites, their agents and shortcuts) up to
 * date, once per version — only where the user has it already. A new user gets none of it: tools and the plain
 * agents, no site and no knowledge (the user's decision, 2026-12-02 — every site is learned or added by its user).
 * What the user chose stays: the connection, the model, “Pick the model per task”, a site turned off.
 */
function withBuiltIns(config: AppConfig): AppConfig {
  if (config.settings.builtInStamp === BUILT_IN_STAMP) return config;
  const sites = [...config.sites];
  for (const built of BUILT_IN_SITES) {
    const site = normalizeSite(built);
    const i = sites.findIndex((s) => s.id === site.id);
    if (i >= 0) sites[i] = { ...site, providerId: sites[i].providerId, model: sites[i].model, enabled: sites[i].enabled };
  }
  const agents = [...config.agents];
  for (const built of BUILT_IN_AGENTS) {
    const i = agents.findIndex((a) => a.id === built.id);
    if (i >= 0) {
      const { name, description, avatar, instructions } = built;
      agents[i] = { ...agents[i], name, description, avatar, instructions, toolIds: [...new Set([...built.toolIds, ...agents[i].toolIds])] };
    }
  }
  // A built-in shortcut the user has: kept up to date; none added.
  const skills = config.skills.map((s) => BUILT_IN_SKILLS.find((b) => b.id === s.id) ?? s);
  return { ...config, sites, agents, skills, settings: { ...config.settings, builtInStamp: BUILT_IN_STAMP } };
}

export function normalizeConfig(raw: Partial<AppConfig> | undefined, builtIns = true): AppConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object') return builtIns ? withBuiltIns(base) : base;
  const config: AppConfig = {
    version: 1,
    providers: Array.isArray(raw.providers) ? raw.providers : base.providers,
    agents: Array.isArray(raw.agents) && raw.agents.length ? raw.agents : base.agents,
    skills: Array.isArray(raw.skills) ? raw.skills : base.skills,
    customTools: Array.isArray(raw.customTools) ? raw.customTools : base.customTools,
    sites: Array.isArray(raw.sites) ? raw.sites.map(normalizeSite) : [],
    knowledgeBases: Array.isArray(raw.knowledgeBases) ? raw.knowledgeBases.map(normalizeKnowledgeBase) : [],
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}), voice: { ...DEFAULT_SETTINGS.voice, ...(raw.settings?.voice ?? {}) } },
  };
  // Tools added since this config was saved: agents that read pages get the new read tools.
  const known = new Set(config.settings.knownToolIds ?? LEGACY_TOOL_IDS);
  const added = BUILT_IN_TOOLS.filter((t) => !known.has(t.id));
  if (added.length) {
    config.agents = config.agents.map((a) => {
      if (!a.toolIds.includes('read_page')) return a;
      const extra = added.filter((t) => t.risk === 'read' || a.toolIds.includes('click')).map((t) => t.id);
      return { ...a, toolIds: [...new Set([...a.toolIds, ...extra])] };
    });
  }
  config.settings.knownToolIds = BUILT_IN_TOOL_IDS;
  moveOldDecisionModels(config);
  intoGeneralAgent(config);
  if (!config.agents.some((a) => a.id === config.settings.defaultAgentId)) {
    config.settings.defaultAgentId = config.agents[0].id;
  }
  if (config.settings.defaultProviderId && !config.providers.some((p) => p.id === config.settings.defaultProviderId)) {
    config.settings.defaultProviderId = config.providers[0]?.id ?? null;
  }
  return knowledgeIntoBases(builtIns ? withBuiltIns(config) : config);
}

/**
 * The Assistant and the Reader are one agent now, the General Agent (the user's decision, 2026-12-04): the Assistant
 * (its id, its model, its instructions) becomes it, with the Reader's shortcuts; the Reader goes. A site or the
 * default that named the Reader names the General Agent. A name the user gave the Assistant themselves stays.
 */
export function intoGeneralAgent(config: AppConfig): void {
  if (!config.agents.some((a) => a.id === OLD_READER_ID || (a.id === GENERAL_AGENT_ID && a.name === 'Assistant'))) return;
  // Copies: the objects came from what was read (the cloud's copy, a file) and stay as they were.
  config.agents = config.agents.map((a) => ({ ...a }));
  const reader = config.agents.find((a) => a.id === OLD_READER_ID);
  let general = config.agents.find((a) => a.id === GENERAL_AGENT_ID);
  if (!general && reader) {
    // Only the Reader is left: it becomes the General Agent, with every tool.
    general = { ...reader, id: GENERAL_AGENT_ID, toolIds: [...BUILT_IN_TOOL_IDS], instructions: reader.instructions.startsWith('You only read and navigate.') ? '' : reader.instructions };
    config.agents = config.agents.map((a) => (a.id === OLD_READER_ID ? general! : a));
  }
  if (!general) return;
  if (general.name === 'Assistant') {
    general.name = GENERAL_AGENT_NAME;
    if (general.description.startsWith('Does tasks on any website') || general.description.startsWith('Reads, researches')) general.description = GENERAL_AGENT_DESCRIPTION;
    general.avatar = { icon: 'Sparkles', color: '#10b981' };
  }
  if (reader && reader.id !== general.id) {
    general.skillIds = [...new Set([...general.skillIds, ...reader.skillIds])];
    general.toolIds = [...new Set([...general.toolIds, ...reader.toolIds])];
    config.agents = config.agents.filter((a) => a.id !== OLD_READER_ID);
  }
  config.sites = config.sites.map((s) =>
    s.agentIds.includes(OLD_READER_ID) ? { ...s, agentIds: [...new Set(s.agentIds.map((id) => (id === OLD_READER_ID ? GENERAL_AGENT_ID : id)))] } : s,
  );
  if (config.settings.defaultAgentId === OLD_READER_ID) config.settings.defaultAgentId = GENERAL_AGENT_ID;
}

/** The built-in Indici agents (the Indici training site's and its Smart Inbox's). */
export const INDICI_AGENT_IDS = ['agent-indici', 'agent-smart-inbox'];
/** The one account that keeps the Indici agents (the user's decision, 2026-12-04). */
export const INDICI_AGENTS_KEEPER = 'sijjeeladmin';

/**
 * The Indici agents taken away from every account but sijjeeladmin's — once per account (a flag in its settings): the
 * Indici sites and their knowledge stay; on them the General Agent works. Whether it changed anything.
 */
export function withoutIndiciAgents(config: AppConfig, username: string): AppConfig {
  if (config.settings.indiciAgentsRemoved || username.trim().toLowerCase() === INDICI_AGENTS_KEEPER) return config;
  const agents = config.agents.filter((a) => !INDICI_AGENT_IDS.includes(a.id));
  const next: AppConfig = {
    ...config,
    agents: agents.length ? agents : defaultConfig().agents,
    sites: config.sites.map((s) => (s.agentIds.some((id) => INDICI_AGENT_IDS.includes(id)) ? { ...s, agentIds: s.agentIds.filter((id) => !INDICI_AGENT_IDS.includes(id)) } : s)),
    settings: { ...config.settings, indiciAgentsRemoved: true },
  };
  if (INDICI_AGENT_IDS.includes(next.settings.defaultAgentId)) next.settings.defaultAgentId = next.agents.find((a) => a.id === GENERAL_AGENT_ID)?.id ?? next.agents[0].id;
  return next;
}

/** Made by the user (their ids are made with uid('agent_') / uid('skill_')); the extension's own have a dash. */
const isUsersAgent = (id: string) => !id.startsWith('agent-');
const isUsersSkill = (id: string) => !id.startsWith('skill-');

/**
 * Every account but sijjeeladmin's keeps only the General Agent, the agents it made and the skills it made (the user's
 * decision, 2026-12-04 — the Knowledge Gather Agent isn't in the list; it is always shown). Once per account (a flag in
 * its settings). The extension's own form-filling and summary skills stay with the agents that had them, by id, as
 * internal skills no one sees in the list. Sites, defaults and teams that named what went, no longer do.
 */
export function withOnlyOwnAgentsAndSkills(config: AppConfig, username: string): AppConfig {
  if (config.settings.defaultsRemoved || username.trim().toLowerCase() === INDICI_AGENTS_KEEPER) return config;
  const general = config.agents.find((a) => a.id === GENERAL_AGENT_ID) ?? defaultConfig().agents[0];
  const agents = [general, ...config.agents.filter((a) => a.id !== GENERAL_AGENT_ID && isUsersAgent(a.id))];
  const agentIds = new Set(agents.map((a) => a.id));
  const skills = config.skills.filter((s) => isUsersSkill(s.id));
  const goneSkills = new Set(config.skills.filter((s) => !isUsersSkill(s.id)).map((s) => s.id));
  const internal = new Set(INTERNAL_SKILLS.map((s) => s.id));
  const keepSkill = (id: string) => !goneSkills.has(id) || internal.has(id);
  return {
    ...config,
    agents: agents.map((a) => ({
      ...a,
      skillIds: a.skillIds.filter(keepSkill),
      ...(a.team ? { team: { ...a.team, memberIds: a.team.memberIds.filter((id) => agentIds.has(id)) } } : {}),
    })),
    skills,
    sites: config.sites.map((s) => ({
      ...s,
      agentIds: s.agentIds.filter((id) => agentIds.has(id)),
      skillIds: s.skillIds.filter((id) => !goneSkills.has(id)),
      disabledSkillIds: (s.disabledSkillIds ?? []).filter((id) => !goneSkills.has(id)),
    })),
    settings: { ...config.settings, defaultsRemoved: true, defaultAgentId: agentIds.has(config.settings.defaultAgentId) ? config.settings.defaultAgentId : GENERAL_AGENT_ID },
  };
}

/**
 * All knowledge lives in knowledge bases:a site's own entries (written by hand, or built in) and its never-click list
 * move into the knowledge base of its address — made for it when there is none — marked as written by hand, so a crawl
 * never overwrites them. Once: the site keeps none after. (The agent read a site's knowledge base in place of the
 * site's own anyway.)
 */
export function knowledgeIntoBases(config: AppConfig): AppConfig {
  if (!config.sites.some((s) => s.knowledge.length || s.neverClick?.length)) return config;
  const bases = [...config.knowledgeBases];
  const sites = config.sites.map((site) => {
    if (!site.knowledge.length && !site.neverClick?.length) return site;
    const hosts = site.sites.map((h) => h.toLowerCase());
    const i = bases.findIndex((k) => k.sites.some((h) => hosts.includes(h.toLowerCase())));
    const moved = site.knowledge.map((e) => ({ ...e, source: e.source ?? ('hand' as const) }));
    if (i < 0) {
      bases.push(
        normalizeKnowledgeBase({
          id: `kbase_${site.id}`,
          name: site.name,
          sites: [...site.sites],
          startUrl: site.sites[0] ? `https://${site.sites[0].replace(/^\*\./, '')}/` : '',
          enabled: site.enabled,
          entries: moved,
          neverClick: [...(site.neverClick ?? [])],
          pages: [],
          createdAt: site.createdAt,
          updatedAt: Date.now(),
        }),
      );
    } else {
      const kb = bases[i];
      const key = (e: { kind: string; title: string }) => `${e.kind}|${e.title.trim().toLowerCase()}`;
      const entries = [...kb.entries];
      for (const e of moved) {
        const j = entries.findIndex((x) => key(x) === key(e));
        // A crawl's entry of the same title gives way to the one written by hand; one the user edited there stays.
        if (j < 0) entries.push(e);
        else if (entries[j].source === 'crawl' || !entries[j].source) entries[j] = { ...e, id: entries[j].id };
      }
      const never = [...kb.neverClick];
      for (const n of site.neverClick ?? []) if (!never.some((x) => x.toLowerCase() === n.toLowerCase())) never.push(n);
      bases[i] = normalizeKnowledgeBase({ ...kb, entries, neverClick: never, updatedAt: Date.now() });
    }
    return { ...site, knowledge: [], neverClick: [] };
  });
  return { ...config, sites, knowledgeBases: bases };
}

/**
 * Older setups: an agent's fixed small / medium / big models (“Pick the model per task”) and its step-by-step decision
 * model become one decision model, and those models the list it picks from — once, so the user's choice is kept.
 */
function moveOldDecisionModels(config: AppConfig) {
  let list = config.settings.pickableModels;
  config.agents = config.agents.map((a) => {
    if (!a.autoModels && !a.decision) return a;
    const { autoModels, decision, ...rest } = a;
    if (autoModels && !list) {
      list = [...new Set([autoModels.small, autoModels.medium, autoModels.big].map((m) => m.trim()).filter(Boolean))].map(
        (id) => DEFAULT_PICKABLE_MODELS.find((m) => m.id === id) ?? { id },
      );
    }
    return { ...rest, decisionModel: rest.decisionModel ?? (autoModels?.chooser.trim() || decision?.model.trim() || DEFAULT_DECISION_MODEL) };
  });
  if (list) config.settings.pickableModels = list;
}

/** A site profile with every field present (older or hand-edited files may miss some). */
export function normalizeSite(raw: Partial<SiteProfile>): SiteProfile {
  const now = Date.now();
  return {
    id: raw.id ?? `site_${now.toString(36)}`,
    name: raw.name ?? 'Website',
    description: raw.description ?? '',
    color: raw.color ?? '#0ea5e9',
    sites: Array.isArray(raw.sites) ? raw.sites : [],
    enabled: raw.enabled ?? true,
    providerId: raw.providerId ?? null,
    model: raw.model ?? '',
    agentIds: Array.isArray(raw.agentIds) ? raw.agentIds : [],
    skillIds: Array.isArray(raw.skillIds) ? raw.skillIds : [],
    disabledSkillIds: Array.isArray(raw.disabledSkillIds) ? raw.disabledSkillIds : [],
    customToolIds: Array.isArray(raw.customToolIds) ? raw.customToolIds : [],
    disabledToolIds: Array.isArray(raw.disabledToolIds) ? raw.disabledToolIds : [],
    neverClick: Array.isArray(raw.neverClick) ? raw.neverClick : [],
    askBefore: Array.isArray(raw.askBefore) ? raw.askBefore : [],
    askPopups: Array.isArray(raw.askPopups) ? raw.askPopups : [],
    ...(raw.patientPage ? { patientPage: raw.patientPage } : {}),
    knowledge: Array.isArray(raw.knowledge) ? raw.knowledge.map((k) => ({ ...k, enabled: k.enabled ?? true })) : [],
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
  };
}

/** A gathered knowledge base with every field present. */
export function normalizeKnowledgeBase(raw: Partial<KnowledgeBase>): KnowledgeBase {
  const now = Date.now();
  return {
    id: raw.id ?? `kbase_${now.toString(36)}`,
    name: raw.name ?? 'Website',
    sites: Array.isArray(raw.sites) ? raw.sites : [],
    startUrl: raw.startUrl ?? '',
    enabled: raw.enabled ?? true,
    entries: Array.isArray(raw.entries) ? withoutDuplicates(raw.entries.map((k) => ({ ...k, enabled: k.enabled ?? true }))) : [],
    neverClick: Array.isArray(raw.neverClick) ? raw.neverClick : [],
    pages: Array.isArray(raw.pages) ? raw.pages : [],
    ...(Array.isArray(raw.crawlHints) && raw.crawlHints.length ? { crawlHints: raw.crawlHints } : {}),
    ...(raw.lastCrawlAt ? { lastCrawlAt: raw.lastCrawlAt } : {}),
    ...(raw.coverage && typeof raw.coverage.seen === 'number' ? { coverage: raw.coverage } : {}),
    ...(raw.check && Array.isArray(raw.check.items) ? { check: raw.check } : {}),
    ...(Array.isArray(raw.forms) && raw.forms.length ? { forms: raw.forms } : {}),
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
  };
}

export async function loadConfig(): Promise<AppConfig> {
  return normalizeConfig(await getItem<AppConfig>(CONFIG_KEY));
}

export async function saveConfig(config: AppConfig): Promise<void> {
  await setItem(CONFIG_KEY, config);
}

export function watchConfig(listener: (config: AppConfig) => void): () => void {
  return watchItem<AppConfig>(CONFIG_KEY, (value) => listener(normalizeConfig(value)));
}
