import { collection, doc, getDoc, getDocs, getFirestore, onSnapshot, setDoc, writeBatch, type Firestore } from 'firebase/firestore';
import type { TaskRecord } from '@/shared/types/history';
import { clearHistory, deleteTask, loadHistory, upsertTask, watchHistory } from '@/shared/storage/historyStore';
import { COST_LEDGER_KEY, loadLedger, watchLedger, type CostLedger } from '@/shared/storage/costLedger';
import { namesIn, redactTask, taskTexts } from './redact';
import type { AppConfig, KnowledgeBase } from '@/shared/types/config';
import { loadConfig, normalizeConfig, normalizeKnowledgeBase, saveConfig, stripKeys, watchConfig, withOnlyOwnAgentsAndSkills, withoutIndiciAgents } from '@/shared/storage/configStore';
import { getItem, removeByPrefix, removeItem, setItem } from '@/shared/storage/storage';
import { withoutDuplicates } from '@/shared/utils/knowledgeKeys';
import { firebaseApp, firebaseAuth, freshToken } from './app';

/**
 * The account's setup in Firestore, kept the same as the browser's both ways — under `users/{uid}/…` only (the rules
 * let no one else read or write there):
 *  - `state/config`: agents, skills, tools, sites and settings — never an API key, a token or a header (`stripKeys`);
 *    the keys stay in this browser and are put back on what comes down;
 *  - `kbs/{id}` and `kbs/{id}/parts/{n}`: each knowledge base, in parts (a document holds 1 MB at most).
 * Each write says which browser made it: a change comes back from Firestore to the others, not to the one that made it.
 */

const PART = 700_000;
const DEVICE_KEY = 'wa.deviceId';

let db: Firestore | null = null;
const firestore = () => (db ??= getFirestore(firebaseApp()));

/** A short fingerprint of a text — to tell a change from the same thing written again. */
export function fingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = (h2 * 31 + c) | 0;
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${text.length.toString(36)}`;
}

/** JSON with each object's keys in order: the same setup is the same text however it was built. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]])) : v,
  );
}

/**
 * The setup that goes to the cloud: without secrets, and without the knowledge bases (they go apart). Keys in order:
 * chrome.storage hands objects back with sorted keys, and a setup made in memory (at sign-in) has them in any order —
 * the same setup gave two texts, and the cloud check said "not all of it is in the cloud yet" for ever.
 */
export function cloudConfig(config: AppConfig): string {
  const { knowledgeBases: _kbs, ...rest } = stripKeys(config);
  return stableJson(rest);
}

/** The cloud's setup with this browser's secrets and knowledge bases put back. */
export function withLocal(remote: Omit<AppConfig, 'knowledgeBases'>, local: AppConfig): AppConfig {
  const key = new Map(local.providers.map((p) => [p.id, p]));
  const tool = new Map(local.customTools.map((t) => [t.id, t]));
  // This browser's connection for a cloud one: the same id, else the same kind at the same address (another browser
  // made its own OpenRouter connection, with another id — its key was lost when only ids were matched).
  const mine = (p: AppConfig['providers'][number]) =>
    key.get(p.id) ?? local.providers.find((l) => l.apiKey && l.preset === p.preset && l.baseUrl.replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, ''));
  const fromCloud = remote.providers.map((p) => {
    const m = mine(p);
    return { ...p, apiKey: m?.apiKey ?? '', ...(m?.headroomToken ? { headroomToken: m.headroomToken } : {}) };
  });
  // A connection only this browser has (with its key): kept, never dropped by what came down.
  const used = new Set(remote.providers.map((p) => mine(p)?.id).filter(Boolean));
  const onlyHere = local.providers.filter((l) => !remote.providers.some((p) => p.id === l.id) && !used.has(l.id));
  // Knowledge bases deleted here or in another browser: both lists (one deleted here before the cloud's copy came).
  const deleted = [...new Set([...(remote.settings?.deletedKnowledgeBaseIds ?? []), ...(local.settings.deletedKnowledgeBaseIds ?? [])])].slice(-200);
  const merged = {
    ...remote,
    knowledgeBases: local.knowledgeBases,
    providers: [...fromCloud, ...onlyHere],
    customTools: remote.customTools.map((t) => ({ ...t, headers: tool.get(t.id)?.headers ?? '' })),
    settings: {
      ...remote.settings,
      ...(remote.settings?.voice ? { voice: { ...remote.settings.voice, key: local.settings.voice?.key ?? '' } } : {}),
      ...(deleted.length ? { deletedKnowledgeBaseIds: deleted } : {}),
    },
  } as AppConfig;
  return normalizeConfig(merged);
}

/**
 * The cloud's knowledge bases to delete: only those the user deleted here. One only missing here (this browser's data
 * cleared, a page holding another account's data) stays in the cloud and comes back down on the next start.
 */
export function toDeleteInCloud(cloudIds: string[], config: AppConfig): string[] {
  const deleted = new Set(config.settings.deletedKnowledgeBaseIds ?? []);
  return cloudIds.filter((id) => deleted.has(id) && !config.knowledgeBases.some((k) => k.id === id));
}

/**
 * One knowledge base per site: bases of the same sites are joined into the newest one — every entry of both, the same
 * topic once (the user's own entries, else the newest, win), their pages and never-click lists together.
 */
export function oneBasePerSite(kbs: KnowledgeBase[]): KnowledgeBase[] {
  const siteKey = (kb: KnowledgeBase) => [...kb.sites].map((s) => s.toLowerCase()).sort().join('|');
  const groups = new Map<string, KnowledgeBase[]>();
  for (const kb of kbs) {
    const k = siteKey(kb) || kb.id;
    groups.set(k, [...(groups.get(k) ?? []), kb]);
  }
  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0];
    const [newest, ...rest] = [...group].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const entries = withoutDuplicates([...newest.entries, ...rest.flatMap((k) => k.entries)]);
    const urls = new Set<string>();
    const pages = [...newest.pages, ...rest.flatMap((k) => k.pages)].filter((p) => !urls.has(p.url) && !!urls.add(p.url));
    const neverClick = [...new Set([...newest.neverClick, ...rest.flatMap((k) => k.neverClick)])];
    return { ...newest, entries, pages, neverClick };
  });
}

/**
 * The user's own document says whose data it is — in the Firebase console it was an id with nothing in it ("This
 * document does not exist"), and no one could tell which user's history they were looking at.
 */
async function labelUser(fs: Firestore, uid: string): Promise<void> {
  const profile = await getDoc(doc(fs, 'profiles', uid)).catch(() => null);
  const p = (profile?.data() ?? {}) as { username?: string; firstName?: string; lastName?: string };
  const email = firebaseAuth().currentUser?.email ?? '';
  const name = [p.firstName, p.lastName].filter(Boolean).join(' ');
  await setDoc(
    doc(fs, 'users', uid),
    { email, ...(p.username ? { username: p.username } : {}), ...(name ? { name } : {}), who: [name || p.username, email].filter(Boolean).join(' · '), lastSync: Date.now() },
    { merge: true },
  );
}

/** The account's username, from its profile — '' when it can't be read. */
async function accountUsername(fs: Firestore, uid: string): Promise<string> {
  const profile = await getDoc(doc(fs, 'profiles', uid)).catch(() => null);
  return String((profile?.data() as { username?: string } | undefined)?.username ?? '');
}

/** Whose account the data in this browser is (set once its first sync is done). */
const OWNER_KEY = 'wa.dataOwner';

/**
 * Everything of the last account in this browser, gone: its setup (with its API keys), history, crawls and costs.
 * The browser is marked as the next account's first: a page still syncing for the last account (another tab or the
 * side panel, which hears of the sign-out only later and still holds that account's token) sees the mark and stops —
 * before, it sent the emptied setup up as that account's, and the cloud deleted all its knowledge (2026-12-02).
 */
export async function forgetLocalData(nextOwner: string): Promise<void> {
  await setItem(OWNER_KEY, nextOwner);
  await saveConfig(normalizeConfig({}));
  await clearHistory();
  await removeItem(COST_LEDGER_KEY);
  await removeItem('wa.chat', 'session').catch(() => undefined);
  await removeByPrefix('wa.crawl.');
  // A request's replay steps may name the account's patients.
  await removeItem('wa.recipes');
  // The last account's knowledge as it was before a clean-up (its Undo): not the next account's to see.
  await removeByPrefix('wa.kbCleanupBackup.');
}

async function deviceId(): Promise<string> {
  const had = await getItem<string>(DEVICE_KEY);
  if (had) return had;
  const id = crypto.randomUUID();
  await setItem(DEVICE_KEY, id);
  return id;
}

/**
 * What the user removed from their activity — every task begun before `before` ("Clear all"), and these ids — kept in
 * `users/{uid}/state/historyRemoved`. Without it the next sync (here or on another browser that still has them) brought
 * the tasks back from the cloud.
 */
interface RemovedTasks {
  before: number;
  ids: string[];
}
const MAX_REMOVED_IDS = 500;
const removedRef = (uid: string) => doc(firestore(), 'users', uid, 'state', 'historyRemoved');
const readRemoved = async (uid: string): Promise<RemovedTasks> => {
  const d = await getDoc(removedRef(uid));
  const x = (d.exists() ? d.data() : {}) as Partial<RemovedTasks>;
  return { before: Number(x.before) || 0, ids: Array.isArray(x.ids) ? x.ids.filter((i): i is string => typeof i === 'string') : [] };
};
export const isRemoved = (r: RemovedTasks, t: Pick<TaskRecord, 'id' | 'startedAt' | 'status'>) => t.status !== 'running' && (t.startedAt < r.before || r.ids.includes(t.id));

/**
 * Removes tasks from the activity, in this browser and — signed in (`uid`) — in the cloud and every other browser of the
 * account: `'all'`, or these ids. A running task stays.
 */
export async function removeTasks(uid: string | undefined, which: 'all' | string[]): Promise<void> {
  const now = Date.now();
  if (which === 'all') {
    const running = (await loadHistory()).filter((t) => t.status === 'running');
    await clearHistory();
    for (const t of running) await upsertTask(t);
  } else for (const id of which) await deleteTask(id);
  if (!uid || (await getItem<string>(OWNER_KEY)) !== uid) return;
  const had = await readRemoved(uid).catch(() => ({ before: 0, ids: [] }) as RemovedTasks);
  const next: RemovedTasks = which === 'all' ? { before: now, ids: [] } : { before: had.before, ids: [...new Set([...had.ids, ...which])].slice(-MAX_REMOVED_IDS) };
  await setDoc(removedRef(uid), next);
  const histRef = collection(firestore(), 'users', uid, 'history');
  const docs = which === 'all' ? (await getDocs(histRef)).docs.filter((d) => Number(d.data().at ?? 0) < now).map((d) => d.ref) : which.map((id) => doc(histRef, id));
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(firestore());
    for (const r of docs.slice(i, i + 400)) batch.delete(r);
    await batch.commit();
  }
}

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'synced' | 'error';
  at?: number;
  error?: string;
}

/**
 * Keeps this browser and the account's cloud copy the same until stopped. On start: the cloud's copy comes down if
 * there is one (the browser's own knowledge bases that the cloud doesn't have go up); else everything here goes up.
 */
export async function startSync(uid: string, onStatus: (s: SyncStatus) => void = () => undefined): Promise<() => void> {
  await freshToken();
  const me = await deviceId();
  const fs = firestore();
  const configRef = doc(fs, 'users', uid, 'state', 'config');
  const kbsRef = collection(fs, 'users', uid, 'kbs');
  const sent = { config: '', kbs: new Map<string, string>() };
  const sentParts = new Map<string, number>();
  let applying = false;
  const fail = (err: unknown) => onStatus({ state: 'error', error: err instanceof Error ? err.message : String(err) });

  // Checked before every write, up or down: this browser's data is still this account's. Another account signed in
  // here (in another tab) — this page stops syncing and opens again as that account; nothing of either goes to the other.
  let halted = false;
  let stopAll: () => void = () => undefined;
  const ours = async (): Promise<boolean> => {
    if (halted) return false;
    if ((await getItem<string>(OWNER_KEY)) !== uid) {
      halted = true;
      stopAll();
      onStatus({ state: 'error', error: 'Another account signed in on this browser: this page stopped syncing.' });
      if (typeof location !== 'undefined') location.reload();
      return false;
    }
    // Signed out a moment ago: the sign-in screen stops this sync; nothing is written meanwhile.
    return firebaseAuth().currentUser?.uid === uid;
  };

  const pushConfig = async (config: AppConfig) => {
    if (!(await ours())) return;
    const json = cloudConfig(config);
    const hash = fingerprint(json);
    const batch = writeBatch(fs);
    let writes = 0;
    if (hash !== sent.config) {
      batch.set(configRef, { json, hash, by: me, at: Date.now() });
      sent.config = hash;
      writes++;
    }
    for (const kb of config.knowledgeBases) {
      const body = JSON.stringify(kb);
      const h = fingerprint(body);
      if (sent.kbs.get(kb.id) === h) continue;
      const parts = Math.max(1, Math.ceil(body.length / PART));
      for (let i = 0; i < parts; i++) batch.set(doc(kbsRef, kb.id, 'parts', String(i)), { text: body.slice(i * PART, (i + 1) * PART) });
      // Parts left over from a longer copy before.
      for (let i = parts; i < (sentParts.get(kb.id) ?? 0); i++) batch.delete(doc(kbsRef, kb.id, 'parts', String(i)));
      batch.set(doc(kbsRef, kb.id), { name: kb.name, parts, hash: h, by: me, at: Date.now() });
      sent.kbs.set(kb.id, h);
      sentParts.set(kb.id, parts);
      writes += parts + 1;
    }
    for (const id of toDeleteInCloud([...sent.kbs.keys()], config)) {
      for (let i = 0; i < (sentParts.get(id) ?? 1); i++) batch.delete(doc(kbsRef, id, 'parts', String(i)));
      batch.delete(doc(kbsRef, id));
      sent.kbs.delete(id);
      sentParts.delete(id);
      writes++;
    }
    if (!writes) return;
    onStatus({ state: 'syncing' });
    await batch.commit();
    onStatus({ state: 'synced', at: Date.now() });
  };

  const readKb = async (id: string, parts: number): Promise<KnowledgeBase> => {
    const texts = await Promise.all(Array.from({ length: parts }, (_, i) => getDoc(doc(kbsRef, id, 'parts', String(i))).then((d) => String(d.data()?.text ?? ''))));
    return normalizeKnowledgeBase(JSON.parse(texts.join('')) as Partial<KnowledgeBase>);
  };

  const apply = async (next: AppConfig) => {
    if (!(await ours())) return;
    applying = true;
    try {
      await saveConfig(next);
    } finally {
      setTimeout(() => (applying = false), 300);
    }
  };

  // 0. This browser's data belongs to another account (someone else signed in here before): none of it goes to this
  //    one — the history, knowledge, crawls, costs and API keys are cleared, and this account's own copy comes down.
  //    (Without this, a new account was filled with the last one's knowledge, history and costs.)
  //    A browser no account had: this one's from now on (before anything is written, so every check above holds).
  const owner = await getItem<string>(OWNER_KEY);
  if (owner && owner !== uid) await forgetLocalData(uid);
  else if (!owner) await setItem(OWNER_KEY, uid);

  // 1. Start: the cloud's copy, or this browser's going up.
  onStatus({ state: 'syncing' });
  try {
    const local = await loadConfig();
    const [remoteConfig, remoteKbs] = await Promise.all([getDoc(configRef), getDocs(kbsRef)]);
    let next = local;
    if (remoteConfig.exists()) {
      const r = remoteConfig.data() as { json: string; hash: string };
      next = withLocal(JSON.parse(r.json), local);
      sent.config = r.hash;
    }
    const cloudKbs = new Map<string, KnowledgeBase>();
    for (const d of remoteKbs.docs) {
      const m = d.data() as { parts: number; hash: string };
      cloudKbs.set(d.id, await readKb(d.id, m.parts));
      sent.kbs.set(d.id, m.hash);
      sentParts.set(d.id, m.parts);
    }
    // Each knowledge base: the newer copy; one only here goes up, one only there comes down.
    // One the user deleted (here or in another browser) stays deleted.
    const ids = new Set([...next.knowledgeBases.map((k) => k.id), ...cloudKbs.keys()]);
    const deleted = new Set(next.settings.deletedKnowledgeBaseIds ?? []);
    next = {
      ...next,
      knowledgeBases: [...ids].flatMap((id) => {
        const mine = next.knowledgeBases.find((k) => k.id === id);
        const theirs = cloudKbs.get(id);
        if (!theirs) return [mine!];
        if (!mine) return deleted.has(id) ? [] : [theirs];
        return [(mine.updatedAt ?? 0) > (theirs.updatedAt ?? 0) ? mine : theirs];
      }),
    };
    // Two knowledge bases of one site (this browser's and another's, made apart): one, with the entries of both.
    //    The one joined into the other is deleted in the cloud too.
    const joined = oneBasePerSite(next.knowledgeBases);
    const gone = next.knowledgeBases.filter((k) => !joined.some((j) => j.id === k.id)).map((k) => k.id);
    next = {
      ...next,
      knowledgeBases: joined,
      ...(gone.length ? { settings: { ...next.settings, deletedKnowledgeBaseIds: [...(next.settings.deletedKnowledgeBaseIds ?? []), ...gone].slice(-200) } } : {}),
    };
    // Only sijjeeladmin keeps the Indici agents and the agents and skills the extension came with; every other account
    // keeps the General Agent and what it made (once per account; not when the username can't be read).
    const username = await accountUsername(fs, uid);
    if (username) next = withOnlyOwnAgentsAndSkills(withoutIndiciAgents(next, username), username);
    if (JSON.stringify(next) !== JSON.stringify(local)) await apply(next);
    await pushConfig(next);
    await labelUser(fs, uid).catch(() => undefined);
    onStatus({ state: 'synced', at: Date.now() });
  } catch (err) {
    fail(err);
  }

  // 2. Changes here go up (a moment after the last one).
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unwatchLocal = watchConfig((config) => {
    if (applying) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void pushConfig(config).catch(fail), 2_000);
  });

  // 3. Changes made in another browser come down.
  const unwatchConfig = onSnapshot(
    configRef,
    (snap) => {
      const r = snap.data() as { json: string; hash: string; by: string } | undefined;
      if (!r || r.by === me || r.hash === sent.config) return;
      sent.config = r.hash;
      void loadConfig()
        .then((local) => apply(withLocal(JSON.parse(r.json), local)))
        .catch(fail);
    },
    fail,
  );
  const unwatchKbs = onSnapshot(
    kbsRef,
    (snap) => {
      for (const change of snap.docChanges()) {
        const m = change.doc.data() as { parts: number; hash: string; by: string };
        if (change.type === 'removed' || m.by === me || sent.kbs.get(change.doc.id) === m.hash) continue;
        sent.kbs.set(change.doc.id, m.hash);
        sentParts.set(change.doc.id, m.parts);
        void readKb(change.doc.id, m.parts)
          .then(async (kb) => {
            const local = await loadConfig();
            const rest = local.knowledgeBases.filter((k) => k.id !== kb.id);
            await apply({ ...local, knowledgeBases: [...rest, kb] });
          })
          .catch(fail);
      }
    },
    fail,
  );

  // 4. The history (the chat): each finished task, without its people and without what was read off the pages
  //    (`redactTask`); another browser's tasks come here as they went up.
  const histRef = collection(fs, 'users', uid, 'history');
  const sentTasks = new Map<string, string>();
  // What the user removed (here or on another browser): never brought back, never sent up again.
  let removed: RemovedTasks = await readRemoved(uid).catch(() => ({ before: 0, ids: [] }));
  const dropRemoved = async () => {
    if (!(await ours())) return;
    for (const t of await loadHistory()) if (isRemoved(removed, t)) await deleteTask(t.id);
  };
  const pushHistory = async (tasks: TaskRecord[]) => {
    if (!(await ours())) return;
    const finished = tasks.filter((t) => t.status !== 'running' && !isRemoved(removed, t));
    const known = namesIn(finished.flatMap(taskTexts));
    const batch = writeBatch(fs);
    let writes = 0;
    for (const t of finished) {
      const json = JSON.stringify(redactTask(t, known));
      const h = fingerprint(json);
      if (sentTasks.get(t.id) === h) continue;
      batch.set(doc(histRef, t.id), { json, hash: h, by: me, at: t.endedAt ?? t.startedAt });
      sentTasks.set(t.id, h);
      if (++writes >= 400) break;
    }
    if (writes) await batch.commit();
  };
  try {
    const local = await loadHistory();
    const have = new Set(local.map((t) => t.id));
    const cloud = await getDocs(histRef);
    const take = await ours();
    for (const d of cloud.docs) {
      const m = d.data() as { json: string; hash: string };
      sentTasks.set(d.id, m.hash);
      if (!take || have.has(d.id)) continue;
      const task = JSON.parse(m.json) as TaskRecord;
      if (!isRemoved(removed, task)) await upsertTask(task);
    }
    await dropRemoved();
    await pushHistory(await loadHistory());
  } catch (err) {
    fail(err);
  }
  let historyTimer: ReturnType<typeof setTimeout> | null = null;
  const unwatchHistory = watchHistory((tasks) => {
    if (historyTimer) clearTimeout(historyTimer);
    historyTimer = setTimeout(() => void pushHistory(tasks).catch(fail), 3_000);
  });
  const unwatchCloudHistory = onSnapshot(
    histRef,
    (snap) => {
      for (const change of snap.docChanges()) {
        const m = change.doc.data() as { json: string; hash: string; by: string };
        if (change.type === 'removed' || m.by === me || sentTasks.get(change.doc.id) === m.hash) continue;
        sentTasks.set(change.doc.id, m.hash);
        void Promise.all([ours(), loadHistory()])
          .then(([take, tasks]) => {
            if (!take || tasks.some((t) => t.id === change.doc.id)) return;
            const task = JSON.parse(m.json) as TaskRecord;
            return isRemoved(removed, task) ? undefined : upsertTask(task);
          })
          .catch(fail);
      }
    },
    fail,
  );
  // Removed on another browser: gone here too.
  const unwatchRemoved = onSnapshot(
    removedRef(uid),
    (snap) => {
      const x = (snap.exists() ? snap.data() : {}) as Partial<RemovedTasks>;
      removed = { before: Number(x.before) || 0, ids: Array.isArray(x.ids) ? x.ids.filter((i): i is string => typeof i === 'string') : [] };
      void dropRemoved().catch(fail);
    },
    fail,
  );

  // 5. What the models cost, as this browser counted it — one record per browser (added together they'd count twice).
  const costRef = doc(fs, 'users', uid, 'costs', me);
  let sentCosts = '';
  const pushCosts = async (ledger: CostLedger | undefined) => {
    if (!ledger || !(await ours())) return;
    const json = JSON.stringify(ledger);
    const h = fingerprint(json);
    if (h === sentCosts) return;
    sentCosts = h;
    await setDoc(costRef, { json, hash: h, at: Date.now() });
  };
  void loadLedger()
    .then(pushCosts)
    .catch(fail);
  let costTimer: ReturnType<typeof setTimeout> | null = null;
  const unwatchCosts = watchLedger((ledger) => {
    if (costTimer) clearTimeout(costTimer);
    costTimer = setTimeout(() => void pushCosts(ledger).catch(fail), 5_000);
  });

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    if (historyTimer) clearTimeout(historyTimer);
    if (costTimer) clearTimeout(costTimer);
    unwatchLocal();
    unwatchConfig();
    unwatchKbs();
    unwatchHistory();
    unwatchCloudHistory();
    unwatchRemoved();
    unwatchCosts();
  };
  stopAll = stop;
  // Another account came while this one was starting: nothing more of this one.
  if (halted) stop();
  return stop;
}

/** What the account's cloud copy holds next to this browser's — for the user to see that everything is there. */
export interface CloudCheck {
  bases: { name: string; cloud: number; here: number; missing: string[] }[];
  tasks: { cloud: number; here: number };
  configSaved: boolean;
  configMatches: boolean;
  lastSync?: number;
}

export async function checkCloud(uid: string): Promise<CloudCheck> {
  const fs = getFirestore(firebaseApp());
  const local = await loadConfig();
  const [cfg, kbs, hist, me] = await Promise.all([
    getDoc(doc(fs, 'users', uid, 'state', 'config')),
    getDocs(collection(fs, 'users', uid, 'kbs')),
    getDocs(collection(fs, 'users', uid, 'history')),
    getDoc(doc(fs, 'users', uid)),
  ]);
  const bases: CloudCheck['bases'] = [];
  for (const d of kbs.docs) {
    const parts = Number(d.data().parts ?? 1);
    const texts = await Promise.all(Array.from({ length: parts }, (_, i) => getDoc(doc(fs, 'users', uid, 'kbs', d.id, 'parts', String(i))).then((p) => String(p.data()?.text ?? ''))));
    const kb = JSON.parse(texts.join('')) as KnowledgeBase;
    const mine = local.knowledgeBases.find((k) => k.id === kb.id);
    const there = new Set(kb.entries.map((e) => e.id));
    bases.push({ name: kb.name, cloud: kb.entries.length, here: mine?.entries.length ?? 0, missing: (mine?.entries ?? []).filter((e) => !there.has(e.id)).map((e) => e.title) });
  }
  for (const k of local.knowledgeBases) if (!kbs.docs.some((d) => d.id === k.id)) bases.push({ name: k.name, cloud: 0, here: k.entries.length, missing: k.entries.map((e) => e.title) });
  const remote = cfg.exists() ? String(cfg.data().json ?? '') : '';
  return {
    bases,
    tasks: { cloud: hist.size, here: (await loadHistory()).filter((t) => t.status !== 'running').length },
    configSaved: !!remote,
    configMatches: !!remote && fingerprint(remote) === fingerprint(cloudConfig(local)),
    lastSync: me.exists() ? Number(me.data().lastSync ?? 0) || undefined : undefined,
  };
}
