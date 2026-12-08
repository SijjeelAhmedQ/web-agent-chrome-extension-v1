import { collection, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, orderBy, query, serverTimestamp, setDoc, Timestamp, where, writeBatch } from 'firebase/firestore';
import type { AppConfig } from '../types/config';
import type { TaskRecord } from '../types/history';
import { loadConfig, watchConfig } from '../storage/configStore';
import { loadHistory, watchHistory } from '../storage/historyStore';
import { getItem, setItem } from '../storage/storage';
import { summarizeCalls } from '../utils/cost';
import { firebaseApp, firebaseAuth, signOutNow } from './app';
import { redact } from './redact';

/**
 * The audit log: what each user did that matters — signing in, each task (what was asked, how it ended, where it got
 * stuck), the agents, skills, sites and knowledge they made, changed or deleted, the errors the extension hit, and what
 * admins did to users. Only a Super Admin reads it (the rules say so). A user can add to their own log and never change
 * or delete it.
 *
 *  - `audit/{uid}/events/{id}`: one event. Summaries only: a task's request and answer are cut short and have e-mails,
 *    phone numbers, dates, ids and secrets taken out; nothing read off a page is ever logged.
 *  - `stats/{uid}`: what the user has now (their agents, skills, sites, knowledge bases, tasks) — for the Overview.
 *  - `shared/audit`: how many days the log is kept (the Super Admin sets it; 90 at first).
 *
 * An event's id says what it is (a task's end, an agent made): every open page of the extension (the side panel, the
 * configuration page) sees the same change, and the same id makes it one event — the second write is refused.
 */

export type AuditType = 'session' | 'task' | 'agent' | 'skill' | 'site' | 'knowledge' | 'model' | 'tool' | 'history' | 'crawl' | 'admin' | 'error';

export interface AuditEvent {
  id: string;
  type: AuditType;
  action: string;
  summary: string;
  data?: Record<string, string | number | boolean>;
  /** Milliseconds (the server's time when the event was written). */
  at: number;
  v?: string;
  page?: string;
}

export const DEFAULT_RETENTION_DAYS = 90;
const MAX_TEXT = 300;
const MAX_STACK = 2000;
/** No page writes more than this many events (a loop can't fill the log). */
const MAX_PER_PAGE = 400;
const MAX_ERRORS_PER_PAGE = 25;

const db = () => getFirestore(firebaseApp());
const version = () => (typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev');
const pageName = () => (typeof location === 'undefined' ? 'worker' : location.pathname.replace(/^\/|\.html$/g, '') || 'page');

const SECRETS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\b(?:api[_-]?key|token|password|passwd|secret|authorization)\s*[:=]\s*["']?[^\s"',;]{4,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
];

/** A text fit for the log: no secrets, no e-mails, phones, dates or ids, and short. */
export function scrub(text: string | undefined, max = MAX_TEXT): string {
  if (!text) return '';
  let s = text;
  for (const re of SECRETS) s = s.replace(re, '[secret]');
  s = redact(s, []).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A stack trace fit for the log: the lines, without secrets or addresses' query strings. */
export function scrubStack(stack: string | undefined): string {
  if (!stack) return '';
  let s = stack.replace(/\?[^\s:)]*/g, '');
  for (const re of SECRETS) s = s.replace(re, '[secret]');
  return s.slice(0, MAX_STACK);
}

const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 140);

// ---------------------------------------------------------------- writing

let me: string | null = null;
let written = 0;
let errors = 0;
const seenErrors = new Set<string>();

/** Adds one event to the signed-in user's log. Never throws, never waits on the network for the caller. */
export function logEvent(type: AuditType, action: string, summary: string, data: Record<string, unknown> = {}, id?: string): Promise<void> {
  const uid = me ?? firebaseAuth().currentUser?.uid;
  if (!uid || written >= MAX_PER_PAGE) return Promise.resolve();
  written++;
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(data).slice(0, 20)) {
    if (typeof v === 'number' || typeof v === 'boolean') clean[k] = v;
    else if (typeof v === 'string' && v) clean[k] = k === 'stack' ? scrubStack(v) : scrub(v, 500);
  }
  const ref = id ? doc(db(), 'audit', uid, 'events', safeId(id)) : doc(collection(db(), 'audit', uid, 'events'));
  return setDoc(ref, { type, action, summary: scrub(summary, 400), data: clean, at: serverTimestamp(), v: version(), page: pageName() }).catch(() => undefined);
}

/** Signs out, after the log has the sign-out (at most a second and a half's wait, if the network is slow). */
export async function signOutLogged(): Promise<void> {
  await Promise.race([logEvent('session', 'signed_out', 'Signed out'), new Promise((r) => setTimeout(r, 1500))]);
  await signOutNow();
}

// ---------------------------------------------------------------- what to log

/** The event a task's change is, if any: only its end (done, failed, stopped), and only once. */
export function taskEvent(prev: TaskRecord | undefined, task: TaskRecord, pageStart: number): Parameters<typeof logEvent> | null {
  if (task.status === 'running') return null;
  if (prev ? prev.status === task.status : task.startedAt < pageStart) return null;
  // A team member's part of a team task: the team task says it.
  if (task.parentId) return null;
  const sum = summarizeCalls(task.calls);
  const last = [...task.steps].reverse().find((s) => s.status === 'failed') ?? task.steps.at(-1);
  const data = {
    request: task.request,
    site: task.site,
    agent: task.agentName,
    steps: task.steps.length,
    seconds: task.endedAt ? Math.round((task.endedAt - task.startedAt) / 1000) : 0,
    cost: Number(sum.cost.toFixed(5)),
    calls: sum.calls,
    ...(task.status === 'done' && task.result ? { result: task.result } : {}),
    ...(task.error ? { error: task.error } : {}),
    ...(task.errorCode ? { errorCode: task.errorCode } : {}),
    // Where it got stuck: the step it failed on, or the last it did.
    ...(task.status !== 'done' && last ? { stuckAt: last.label } : {}),
  };
  const word = task.status === 'done' ? 'Finished' : task.status === 'failed' ? 'Failed' : 'Stopped';
  return ['task', task.status, `${word}: ${task.request}`, data, `task_${task.id}_${task.status}`];
}

type Item = { id: string; name: string; updatedAt?: number; createdAt?: number };

/** What changed between two setups: agents, skills, sites, knowledge bases and model connections made, changed, deleted. */
export function configEvents(prev: AppConfig, next: AppConfig): Parameters<typeof logEvent>[] {
  const out: Parameters<typeof logEvent>[] = [];
  const diff = (type: AuditType, noun: string, a: Item[], b: Item[], extra: (x: Item) => Record<string, unknown> = () => ({})) => {
    const before = new Map(a.map((x) => [x.id, x]));
    const after = new Map(b.map((x) => [x.id, x]));
    for (const [id, x] of after) {
      const was = before.get(id);
      if (!was) out.push([type, 'created', `Created ${noun} “${x.name}”`, { name: x.name, ...extra(x) }, `${type}_${id}_created`]);
      else if ((x.updatedAt ?? 0) !== (was.updatedAt ?? 0) || x.name !== was.name)
        out.push([type, 'updated', `Changed ${noun} “${x.name}”`, { name: x.name, ...(x.name !== was.name ? { was: was.name } : {}), ...extra(x) }, `${type}_${id}_updated_${x.updatedAt ?? Date.now()}`]);
    }
    for (const [id, x] of before) if (!after.has(id)) out.push([type, 'deleted', `Deleted ${noun} “${x.name}”`, { name: x.name }, `${type}_${id}_deleted`]);
  };
  diff('agent', 'agent', prev.agents, next.agents);
  diff('skill', 'skill', prev.skills, next.skills);
  diff('site', 'site', prev.sites, next.sites, (x) => ({ hosts: (next.sites.find((s) => s.id === x.id)?.sites ?? []).join(', ') }));
  diff('tool', 'custom tool', prev.customTools.map((t) => ({ ...t, name: t.label || t.name })), next.customTools.map((t) => ({ ...t, name: t.label || t.name })));
  diff('model', 'model connection', prev.providers, next.providers, (x) => ({ model: next.providers.find((p) => p.id === x.id)?.defaultModel ?? '' }));
  // Knowledge: how many entries, before and after.
  const kbBefore = new Map(prev.knowledgeBases.map((k) => [k.id, k]));
  for (const kb of next.knowledgeBases) {
    const was = kbBefore.get(kb.id);
    if (!was) out.push(['knowledge', 'created', `New knowledge base “${kb.name}” (${kb.entries.length} entries)`, { name: kb.name, entries: kb.entries.length, sites: kb.sites.join(', ') }, `knowledge_${kb.id}_created`]);
    else if (kb.updatedAt !== was.updatedAt) {
      const delta = kb.entries.length - was.entries.length;
      out.push(['knowledge', 'updated', `Knowledge “${kb.name}”: ${kb.entries.length} entries (${delta >= 0 ? '+' : ''}${delta})`, { name: kb.name, entries: kb.entries.length, change: delta, ...(kb.lastCrawlAt !== was.lastCrawlAt ? { crawled: true } : {}) }, `knowledge_${kb.id}_${kb.updatedAt}`]);
    }
  }
  for (const kb of prev.knowledgeBases) if (!next.knowledgeBases.some((k) => k.id === kb.id)) out.push(['knowledge', 'deleted', `Deleted knowledge base “${kb.name}”`, { name: kb.name, entries: kb.entries.length }, `knowledge_${kb.id}_deleted`]);
  return out;
}

export interface UserStats {
  agents: string[];
  skills: string[];
  sites: string[];
  tools: string[];
  models: string[];
  knowledge: { name: string; entries: number; sites: string; lastCrawlAt?: number }[];
  tasks: { total: number; done: number; failed: number; cancelled: number; lastAt?: number };
  v: string;
  at: number;
}

const names = (list: { name: string }[]) => list.slice(0, 100).map((x) => x.name.slice(0, 80));

/** What the user has now — for the Super Admin's Overview. */
export function statsOf(config: AppConfig, tasks: TaskRecord[]): UserStats {
  const t = { total: 0, done: 0, failed: 0, cancelled: 0, lastAt: 0 };
  for (const x of tasks) {
    if (x.parentId || x.status === 'running') continue;
    t.total++;
    t[x.status]++;
    t.lastAt = Math.max(t.lastAt, x.startedAt);
  }
  return {
    agents: names(config.agents),
    skills: names(config.skills),
    sites: names(config.sites),
    tools: names(config.customTools.map((c) => ({ name: c.label || c.name }))),
    models: names(config.providers.map((p) => ({ name: `${p.name}${p.defaultModel ? ` · ${p.defaultModel}` : ''}` }))),
    knowledge: config.knowledgeBases.slice(0, 100).map((k) => ({ name: k.name.slice(0, 80), entries: k.entries.length, sites: k.sites.join(', ').slice(0, 200), ...(k.lastCrawlAt ? { lastCrawlAt: k.lastCrawlAt } : {}) })),
    tasks: { total: t.total, done: t.done, failed: t.failed, cancelled: t.cancelled, ...(t.lastAt ? { lastAt: t.lastAt } : {}) },
    v: version(),
    at: Date.now(),
  };
}

// ---------------------------------------------------------------- watching

/**
 * Starts the log for the signed-in user on this page: the sign-in (once per browser session), each task's end, the
 * errors the page hits; and — once `ready()` is called (the first sync is done, so the setup in this browser is the
 * account's own) — what they make, change and delete, and their stats.
 */
export function startAudit(uid: string): { ready: () => void; stop: () => void } {
  me = uid;
  const pageStart = Date.now();
  const stops: (() => void)[] = [];
  let stopped = false;

  // Signed in: once a browser session (not each page opened).
  const sessionKey = `wa.auditSession.${uid}`;
  void getItem<boolean>(sessionKey, 'session')
    .then((was) => {
      if (was || stopped) return;
      void setItem(sessionKey, true, 'session');
      logEvent('session', 'signed_in', `Signed in (v${version()})`, { browser: typeof navigator === 'undefined' ? '' : navigator.userAgent.slice(0, 200) });
    })
    .catch(() => undefined);

  // Tasks: each one's end.
  let known = new Map<string, TaskRecord>();
  void loadHistory().then((list) => {
    if (stopped) return;
    known = new Map(list.map((t) => [t.id, t]));
    stops.push(
      watchHistory((tasks) => {
        for (const t of tasks) {
          const e = taskEvent(known.get(t.id), t, pageStart);
          if (e) logEvent(...e);
        }
        known = new Map(tasks.map((t) => [t.id, t]));
        scheduleStats();
      }),
    );
  });

  // Errors the page hits (with the stack: what's needed to fix them).
  const onError = (message: string, stack?: string, where?: string) => {
    if (errors >= MAX_ERRORS_PER_PAGE) return;
    const key = message.slice(0, 120);
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    errors++;
    logEvent('error', 'error', message, { stack: stack ?? '', where: where ?? '' });
  };
  if (typeof window !== 'undefined') {
    const err = (e: ErrorEvent) => onError(e.message || 'Error', e.error instanceof Error ? e.error.stack : undefined, e.filename ? `${e.filename.split('/').pop()}:${e.lineno}` : undefined);
    const rej = (e: PromiseRejectionEvent) => {
      const r = e.reason as unknown;
      // Network hiccups of Firebase itself are not the extension's errors.
      const msg = r instanceof Error ? r.message : String(r);
      if (/firestore|offline|network|permission-denied|Missing or insufficient permissions/i.test(msg)) return;
      onError(msg || 'Unhandled rejection', r instanceof Error ? r.stack : undefined);
    };
    window.addEventListener('error', err);
    window.addEventListener('unhandledrejection', rej);
    stops.push(() => {
      window.removeEventListener('error', err);
      window.removeEventListener('unhandledrejection', rej);
    });
  }

  // Stats, a while after the last change.
  let statsTimer: ReturnType<typeof setTimeout> | null = null;
  let isReady = false;
  const scheduleStats = () => {
    if (!isReady || stopped) return;
    if (statsTimer) clearTimeout(statsTimer);
    statsTimer = setTimeout(() => {
      void Promise.all([loadConfig(), loadHistory()])
        .then(([c, t]) => (stopped || firebaseAuth().currentUser?.uid !== uid ? undefined : setDoc(doc(db(), 'stats', uid), statsOf(c, t))))
        .catch(() => undefined);
    }, 8_000);
  };

  const ready = () => {
    if (isReady || stopped) return;
    isReady = true;
    void loadConfig().then((base) => {
      if (stopped) return;
      let prev = base;
      stops.push(
        watchConfig((next) => {
          if (firebaseAuth().currentUser?.uid !== uid) return;
          for (const e of configEvents(prev, next)) logEvent(...e);
          prev = next;
          scheduleStats();
        }),
      );
      scheduleStats();
    });
  };

  return {
    ready,
    stop: () => {
      stopped = true;
      if (statsTimer) clearTimeout(statsTimer);
      for (const s of stops) s();
      if (me === uid) me = null;
    },
  };
}

// ---------------------------------------------------------------- reading (Super Admin)

const toMs = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : typeof v === 'number' ? v : 0);

/** A user's newest events (before `before`, for the next page). */
export async function listEvents(uid: string, max = 100, before?: number): Promise<AuditEvent[]> {
  const ref = collection(db(), 'audit', uid, 'events');
  const q = before ? query(ref, where('at', '<', Timestamp.fromMillis(before)), orderBy('at', 'desc'), limit(max)) : query(ref, orderBy('at', 'desc'), limit(max));
  const snap = await getDocs(q);
  return snap.docs.map((d) => {
    const x = d.data();
    return { id: d.id, type: x.type, action: x.action, summary: x.summary ?? '', data: x.data ?? {}, at: toMs(x.at), v: x.v, page: x.page } as AuditEvent;
  });
}

export async function listStats(): Promise<Map<string, UserStats>> {
  const snap = await getDocs(collection(db(), 'stats'));
  return new Map(snap.docs.map((d) => [d.id, d.data() as UserStats]));
}

export async function auditRetention(): Promise<number> {
  const d = await getDoc(doc(db(), 'shared', 'audit')).catch(() => null);
  const days = Number(d?.data()?.retentionDays);
  return Number.isFinite(days) && days >= 1 ? days : DEFAULT_RETENTION_DAYS;
}

export const setAuditRetention = (days: number, by: string) => setDoc(doc(db(), 'shared', 'audit'), { retentionDays: Math.max(1, Math.min(3650, Math.round(days))), by, at: Date.now() });

/** Deletes the events older than the retention (Super Admin; run when the audit log is opened). How many went. */
export async function purgeOld(uids: string[], days: number): Promise<number> {
  const cutoff = Timestamp.fromMillis(Date.now() - days * 86_400_000);
  let gone = 0;
  for (const uid of uids) {
    for (let round = 0; round < 10; round++) {
      const snap = await getDocs(query(collection(db(), 'audit', uid, 'events'), where('at', '<', cutoff), limit(400)));
      if (snap.empty) break;
      const batch = writeBatch(db());
      for (const d of snap.docs) batch.delete(d.ref);
      await batch.commit();
      gone += snap.size;
      if (snap.size < 400) break;
    }
  }
  return gone;
}

/** Deletes all of one user's log (Super Admin). */
export async function clearUserLog(uid: string): Promise<void> {
  for (let round = 0; round < 50; round++) {
    const snap = await getDocs(query(collection(db(), 'audit', uid, 'events'), limit(400)));
    if (snap.empty) return;
    const batch = writeBatch(db());
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
  }
}

export const deleteEvent = (uid: string, id: string) => deleteDoc(doc(db(), 'audit', uid, 'events', id));
