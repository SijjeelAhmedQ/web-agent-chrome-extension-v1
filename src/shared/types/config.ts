/**
 * Everything the user can configure. Persisted as one document in chrome.storage.local
 * (see shared/storage/configStore.ts) and shared live between the side panel, the
 * configuration page and the background worker.
 */

export type ThemeMode = 'system' | 'light' | 'dark';
export type TextSize = 'default' | 'large';

/** How the agent talks to a model. `openai` covers every OpenAI-compatible server (OpenAI,
 * OpenRouter, LM Studio, llama.cpp, vLLM…); `ollama` uses Ollama's native API so the
 * context window can be set. */
export type ProviderKind = 'openai' | 'anthropic' | 'ollama';

/** A reasoning model's thinking before it answers. */
export type ThinkingLevel = 'off' | 'low' | 'high';

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  /** Preset this connection was created from, for its icon and hints. */
  preset: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  /** How much a reasoning model thinks before it answers: off is fastest. Unset → the model's own default. */
  thinking?: ThinkingLevel;
  /** @deprecated Read as `thinking: 'off'` — kept so older setups and backups keep their speed. */
  skipThinking?: boolean;
  /** Context window in tokens. Ollama: sent as `num_ctx`. Others: used to trim long tasks to fit. */
  contextWindow?: number;
  /** Send the API key in this header instead of `Authorization: Bearer` (e.g. `X-CareFlow-Key`). */
  keyHeader?: string;
  /** How long to wait for one answer. Remote GPUs behind a tunnel can take minutes to load a model. */
  timeoutMs?: number;
  /**
   * Headroom (github.com/headroomlabs-ai/headroom): its proxy's address — each call's messages are compressed there
   * (`/v1/compress`) before they go to the model. e.g. http://localhost:8787, or the Kaggle notebook's address + /headroom.
   * Not reachable: the messages go as they are.
   */
  headroomUrl?: string;
  /**
   * Headroom's switch: on, each call goes through the proxy at `headroomUrl`. Off by default — measured on the Smart
   * Inbox (2026-11-12) it saved 3–4% of the tokens and dropped words from the knowledge's instructions; the address
   * stays saved while it is off.
   */
  headroomOn?: boolean;
  /** The Headroom proxy's token (HEADROOM_PROXY_TOKEN), when it asks for one. */
  headroomToken?: string;
  createdAt: number;
}

/**
 * smart  – ask before actions that buy, send, delete, submit or change settings
 * always – ask before every action that changes a page
 * never  – act without asking (autonomous)
 */
export type ConfirmationPolicy = 'smart' | 'always' | 'never';

export interface AgentAvatar {
  icon: string;
  color: string;
}

/**
 * A team: this agent splits a request between its member agents instead of doing it alone.
 * With `parallel`, every member works in its own tab at the same time.
 */
export interface TeamConfig {
  memberIds: string[];
  parallel: boolean;
  /** How many members work at once (the model server must answer that many requests together). */
  maxParallel: number;
  /** When every member is done: close their tabs and reload the page the request came from. */
  tidyUp: boolean;
}

/** @deprecated The fixed small / medium / big models of before; read only to move an older setup over (see normalizeConfig). */
export interface AutoModels {
  small: string;
  medium: string;
  big: string;
  chooser: string;
}

/** A model the decision model may pick for a task: the user's list, in Settings → Models. */
export interface PickableModel {
  /** The model's id on OpenRouter, e.g. “anthropic/claude-haiku-5.5”. */
  id: string;
  /** What the user says it is good for — the decision model reads it. */
  note?: string;
  /** Dollars per million tokens, from OpenRouter's list (filled in when added, and on Refresh prices). */
  price?: { input: number; output: number };
  /** Can call tools (click, type…) — OpenRouter's list says. A model without them is never picked to do steps. */
  tools?: boolean;
}

export interface AgentConfig {
  id: string;
  name: string;
  description: string;
  avatar: AgentAvatar;
  /** Extra instructions appended to the built-in system prompt. */
  instructions: string;
  /** null → the default connection from settings. */
  providerId: string | null;
  /** Empty → the connection's default model. */
  model: string;
  /**
   * The decision model (e.g. Jev Router), on an OpenRouter connection: it picks, per task, the model that does it from
   * the list in Settings → Models. Plain clicks go to the list's cheapest model without asking it. Unset → off: the
   * model above does every task.
   */
  decisionModel?: string | null;
  /** @deprecated A model that decided each step; moved to `decisionModel` (see normalizeConfig). */
  decision?: { providerId: string | null; model: string } | null;
  /** @deprecated The fixed models picked per task; moved to `decisionModel` and Settings' `pickableModels`. */
  autoModels?: AutoModels | null;
  temperature: number;
  maxSteps: number;
  /** Before reporting that something was done, re-read the page and check the claim (default on). */
  verify?: boolean;
  confirmation: ConfirmationPolicy;
  /** Built-in tool ids and custom tool ids (prefixed `custom:`). */
  toolIds: string[];
  skillIds: string[];
  /** Set when this agent coordinates a team. */
  team?: TeamConfig;
  createdAt: number;
  updatedAt: number;
}

/** always – instructions are always in the agent's prompt
 *  on-demand – only the name/description is; the agent loads it when relevant */
export type SkillActivation = 'always' | 'on-demand';

export interface SkillConfig {
  id: string;
  name: string;
  description: string;
  instructions: string;
  activation: SkillActivation;
  /** Host patterns (e.g. `*.example.com`, `localhost:5173`). Empty → every site. */
  sites: string[];
  createdAt: number;
  updatedAt: number;
}

/**
 * rule       – always/never do this here (“Open a patient by clicking the name, never an icon”)
 * navigation – where things are and how to get there (menus, addresses)
 * page       – what a page or control means (columns, icons, buttons)
 * workflow   – how to do a task, step by step, for requests like an example
 */
export type KnowledgeKind = 'rule' | 'navigation' | 'page' | 'workflow';

/** One piece of what the user knows about a website. */
export interface KnowledgeEntry {
  id: string;
  kind: KnowledgeKind;
  title: string;
  /** Workflows: an example of what the user asks (“Goto Patients … select Arya Stark”). */
  trigger?: string;
  /** Markdown. For a workflow: the steps. */
  content: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /**
   * Where it came from: a Markdown file the user uploaded ('md') or written by hand ('hand') wins over what a crawl
   * learns — a later crawl never overwrites it. Unset: before this was kept.
   */
  source?: 'md' | 'crawl' | 'hand' | 'task';
}

/**
 * Site-based configuration: knowledge, skills, tools and model for one website. Used
 * automatically — on top of the agent's own setup — whenever the agent's tab is on it.
 */
/** Where a site shows the patient it has open, read from the page with no model. */
export interface PatientPage {
  /** Part of the address of such a page. */
  at: string;
  /** Regular expressions over the page's control names and places; the first group is the value. */
  name: string;
  nhi?: string;
}

export interface SiteProfile {
  id: string;
  name: string;
  description: string;
  color: string;
  /** Host patterns (e.g. `localhost:5173`, `*.indici.co.nz`). */
  sites: string[];
  enabled: boolean;
  /** Model for this site. null and '' → the agent's own. */
  providerId: string | null;
  model: string;
  /** Agents that work on this site; the first opens by itself in the side panel here. */
  agentIds: string[];
  /** Skills that apply on this site, for every agent. */
  skillIds: string[];
  /** Agents' own skills switched off on this site. */
  disabledSkillIds: string[];
  /** Custom tools available on this site, for every agent. */
  customToolIds: string[];
  /** Tools switched off on this site: built-in ids and custom tools as `custom:<id>`. */
  disabledToolIds: string[];
  /** Buttons and links the agent may never click here (exact names, e.g. “Pharmac”) — the user clicks them. */
  neverClick?: string[];
  /** Controls that change a record the moment they are clicked (a tick box that saves itself): asked about first. */
  askBefore?: string[];
  /**
   * Pop-ups only the user answers (words of their title or text, e.g. “New Zealand Formulary”): any of their
   * buttons is pressed only with the user's OK — unless the user's message names that button.
   */
  askPopups?: string[];
  patientPage?: PatientPage;
  knowledge: KnowledgeEntry[];
  createdAt: number;
  updatedAt: number;
}

/** A page or screen the Knowledge Gather Agent visited. */
export interface CrawledPage {
  url: string;
  title: string;
  /** The page's kind: its address with record ids made general (`/patients/:id`). */
  template: string;
  at: number;
}

/**
 * A website's gathered knowledge base — the “new diary” the Knowledge Gather Agent writes by exploring the site.
 * Separate from the Site base. While a site has one (enabled, with entries), the agent reads only this one there:
 * its knowledge and never-click list take the place of the Site base's.
 */
export interface KnowledgeBase {
  id: string;
  name: string;
  /** Host patterns it is for (the crawled host, e.g. `app.example.com`). */
  sites: string[];
  /** Where crawling started. */
  startUrl: string;
  enabled: boolean;
  entries: KnowledgeEntry[];
  /** Buttons the agent may never click on this site — learned while crawling, or added by the user. */
  neverClick: string[];
  /** The pages the crawls visited. */
  pages: CrawledPage[];
  /** What the crawl's model worked out where the crawler's code got stuck: the next crawl's code does it itself. */
  crawlHints?: CrawlHint[];
  lastCrawlAt?: number;
  /** How much of the site the last crawl clicked — for its Coverage %. */
  coverage?: CoverageSummary;
  /** The last knowledge check: entries tried on the live site — for its Knowledge correct %. */
  check?: KnowledgeCheck;
  /** Each form's map (fields, required, choices, formats), written by the crawl's code. */
  forms?: FormSchema[];
  createdAt: number;
  updatedAt: number;
}

/** One field of a form, as the crawl read it: its kind, whether it is required, its choices, its format and its tab. */
export interface FormField {
  name: string;
  kind: 'text' | 'textarea' | 'number' | 'date' | 'time' | 'dropdown' | 'checkbox' | 'radio' | 'switch' | 'other';
  required?: boolean;
  /** A dropdown's or radio group's choices (at most 40). */
  options?: string[];
  /** What it takes, as the field shows it (“DD/MM/YYYY”, “e.g. ZZZ0016”, “latitude,longitude”). */
  format?: string;
  /** The tab of the form it is on (“Insurance”). */
  tab?: string;
}

/**
 * A form's map, written by the crawl's code (no model): every field with its kind, required mark, choices and format —
 * what the agent reads before it fills the form, so it needn't open each dropdown or guess a format.
 */
export interface FormSchema {
  /** The form's own name (a pop-up's title, without the record it was opened for). */
  name: string;
  fields: FormField[];
  /** Its tabs, in order. */
  tabs?: string[];
  at: number;
}

/** One entry tried on the live site: still right, partly, wrong — or no verdict given. */
export interface KnowledgeCheckItem {
  entryId: string;
  title: string;
  kind: KnowledgeKind;
  verdict: 'correct' | 'partly' | 'wrong' | 'unclear';
  note: string;
  cost?: number;
  /** When it was checked. */
  at?: number;
}

export interface KnowledgeCheck {
  at: number;
  items: KnowledgeCheckItem[];
}

/** A crawl's coverage in counts: controls seen, clicked, known from one clicked elsewhere, held back for safety, missed. */
export interface CoverageSummary {
  seen: number;
  clicked: number;
  known: number;
  /** Left alone on purpose: deletes, sends, signs out, needs the user's OK. */
  held: number;
  /** Left for another reason: a limit, a pop-up that would not open again. */
  missed: number;
  at: number;
}

/**
 * One thing the crawl's model did to get a form saved (a value a field takes, a control to press first) — kept with
 * the site's knowledge base, used by the next crawl's code without the model. Never sent to the chat agent.
 */
export interface CrawlHint {
  /** The form (a pop-up's title) it is about. */
  where: string;
  /** The field's or the control's label. */
  control: string;
  action: 'type' | 'select' | 'click';
  value?: string;
  at: number;
}

/** How the Knowledge Gather Agent explores a site. */
export interface CrawlerSettings {
  /** Typed into every e-mail field it finds (forms are never submitted). */
  email: string;
  /** Other dummy values, by kind of field. */
  name: string;
  phone: string;
  text: string;
  password: string;
  number: string;
  /** Pages (a new address or a new screen) before it stops and asks. */
  pageLimit: number;
  /** Pages more each time the user says “carry on”. */
  extendBy: number;
  /** Connection and model that write the knowledge; null / '' → the agent's own. */
  providerId: string | null;
  model: string;
  /** Most clicks tried on one page. */
  clicksPerPage: number;
  /** Write the knowledge while exploring (faster in all). Off: the whole site is explored and shown first; the model writes when the user says so. */
  writeWhileExploring: boolean;
  /** Most dollars writing the knowledge may cost before it stops and asks (0: no limit). */
  spendLimit: number;
  /**
   * Press a pop-up form's save button with the test values, to learn what it requires and the errors it shows. Only
   * for test sites: it can add records. Each press still asks first.
   */
  trySaving: boolean;
  /** Minutes of exploring before it stops and writes what it learned (0: no limit). Time it waits for the user doesn't count. */
  timeLimit: number;
  /**
   * Runs on its own: a control that deletes, saves, sends or signs out is skipped (not asked about), and at the page
   * or time limit it stops and writes. Only a sign-in still waits for the user.
   */
  unattended: boolean;
  /** Each page's knowledge goes into the site's knowledge base as soon as it is written — nothing is lost unsaved. */
  saveAsItGoes: boolean;
  /** Words of controls that wait for the user's OK (delete, save, send…) — any language. */
  askWords: string[];
  /** Words of controls that only page through the same list or fold a panel (next, week, toggle sidebar…): not new screens. */
  sameScreenWords: string[];
  /**
   * Test sites (hosts) where it learns everything with nothing held back: every button clicked — in pop-ups and the
   * pop-ups they open too — every form saved (edit forms too), deletes and sends tried; sends only to the test
   * e-mail and phone above. Never a sign-out, and never anything of a name in `protectedNames`. Other sites: the
   * careful mode above.
   */
  fullAccessSites?: string[];
  /** Never deleted, deactivated or edited, on any site: the user's own account (their name as the site shows it). */
  protectedNames?: string[];
}

export type ToolParamType = 'string' | 'number' | 'boolean';

export interface CustomToolParam {
  name: string;
  type: ToolParamType;
  description: string;
  required: boolean;
}

/** A tool the user defines that calls an HTTP endpoint (their own backend, a webhook…). */
export interface CustomToolConfig {
  id: string;
  /** Identifier the model sees, snake_case. */
  name: string;
  label: string;
  description: string;
  method: 'GET' | 'POST';
  url: string;
  /** Extra request headers, one `Name: value` per line. */
  headers: string;
  params: CustomToolParam[];
  needsApproval: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * whisper and omi: the speech server (the Kaggle notebook); browser: Chrome's own speech recognition (Web Speech API);
 * openrouter: a speech-to-text model on OpenRouter, with the OpenRouter key of Models.
 */
export type SpeechEngine = 'whisper' | 'omi' | 'browser' | 'openrouter';

/** Voice input: speech is recorded in the side panel and transcribed by a speech server (the Kaggle notebook). */
export interface VoiceSettings {
  enabled: boolean;
  /** Address of the speech server, e.g. https://xyz.trycloudflare.com */
  serverUrl: string;
  key: string;
  engine: SpeechEngine;
  /** Kept for old settings; voice is English always (SPEECH_LANG), whatever this holds. */
  lang: string;
  /** Names and terms to expect (Whisper only) — patients, drugs, products… */
  vocabulary: string;
  /** Send the request as soon as the speech is transcribed (push-to-talk). */
  autoSend: boolean;
  /**
   * push      – tap the microphone: a listening dialog opens, and a pause sends what you said (YouTube-style)
   * handsfree – the microphone stays on; each pause ends a command, which runs by itself
   */
  mode: 'push' | 'handsfree';
  /** Hands-free: how long a pause ends a command (ms). */
  pauseMs: number;
  /** Hands-free: show the words while you are still speaking. */
  livePartials: boolean;
  /** Hands-free: say “confirm” / “cancel” to answer approvals, “stop” to stop the agent. */
  voiceCommands: boolean;
  /** Spoken replies (Chrome's voices): a request made by voice gets its approval question, and what was done, said aloud. */
  speak: boolean;
  /** OpenRouter: the speech-to-text model (e.g. openai/whisper-large-v3-turbo). */
  cloudModel?: string;
  /** OpenRouter: only providers that keep no data (zero data retention) hear the audio. */
  noDataKept?: boolean;
}

/** Voice settings as used, with the OpenRouter key from Models added (never saved with the settings). */
export type VoiceRun = VoiceSettings & { cloudKey?: string };

/** The user's edits to a built-in tool (Configuration → Tools). Empty fields keep the default. */
export interface ToolOverride {
  /** What the model reads about the tool. */
  description?: string;
  /** Parameter name → what the model reads about it. */
  params?: Record<string, string>;
  /** Ask before every use, whatever the agent's approval setting. */
  alwaysAsk?: boolean;
}

export interface Settings {
  theme: ThemeMode;
  textSize: TextSize;
  reduceMotion: boolean;
  defaultAgentId: string;
  defaultProviderId: string | null;
  showSuggestions: boolean;
  highlightActions: boolean;
  expandActivity: boolean;
  blockedSites: string[];
  readOnlySites: string[];
  /** Keep a copy of the setup (without API keys) in Downloads/WebAgent — it outlives removing the extension. */
  autoBackup?: boolean;
  /** Put API keys in the backup file too (they are in plain text there). */
  backupKeys?: boolean;
  saveHistory: boolean;
  historyRetentionDays: number;
  developerMode: boolean;
  /** Built-in tools switched off everywhere. */
  disabledToolIds: string[];
  maxElements: number;
  maxTextChars: number;
  voice: VoiceSettings;
  /** Built-in tools that existed when this config was last saved (new ones get added to agents). */
  knownToolIds?: string[];
  /** Which version of the setup that comes with the extension is in here (see builtIn). */
  builtInStamp?: string;
  /** The built-in Indici agents were taken away from this account (once; sijjeeladmin keeps them). */
  indiciAgentsRemoved?: boolean;
  /** The agents and skills the user didn't make were taken away (once; every account but sijjeeladmin's). */
  defaultsRemoved?: boolean;
  /** Custom tools this browser had that aren't in the shared list (only a Super Admin changes tools): kept, unused. */
  retiredCustomTools?: CustomToolConfig[];
  /** This browser's own edits to the built-in tools, from before the shared list replaced them: kept, unused. */
  retiredToolOverrides?: Record<string, ToolOverride>;
  /**
   * Knowledge bases the user deleted (their ids, newest last). Only these are deleted from the cloud: a knowledge base
   * that is just missing in this browser (its data cleared, another account's data here) never deletes the cloud's.
   */
  deletedKnowledgeBaseIds?: string[];
  /** Edited descriptions and approval settings of built-in tools, by tool id. */
  toolOverrides?: Record<string, ToolOverride>;
  /** When a click does nothing, click again with a real mouse click (Chrome's debugger). */
  realClicks?: boolean;
  /**
   * Dollars one task may spend on its models before it stops and waits (Resume carries on). 0: no limit.
   * Only servers that report a cost count (OpenRouter); Kaggle and local models cost nothing.
   */
  maxTaskCost?: number;
  /**
   * A request done before on the same site is done again by the steps that did it — no model for them, each through
   * the same checks and approvals; the model only checks the end. Off: the model always works it out.
   */
  replaySteps?: boolean;
  /**
   * The extension's own compaction of the conversation (older page reads made a line). On by default; off only to
   * measure Headroom on its own.
   */
  ownCompaction?: boolean;
  /** The Knowledge Gather Agent's settings. */
  crawler?: CrawlerSettings;
  /** The models an agent's decision model picks from (Settings → Models). Unset: the built-in list. */
  pickableModels?: PickableModel[];
}

export interface AppConfig {
  version: 1;
  providers: ProviderConfig[];
  agents: AgentConfig[];
  skills: SkillConfig[];
  customTools: CustomToolConfig[];
  /** Site-based configuration (knowledge, skills, tools, model per website). */
  sites: SiteProfile[];
  /** Knowledge gathered by crawling websites — one per site, apart from the Site base. */
  knowledgeBases: KnowledgeBase[];
  settings: Settings;
}
