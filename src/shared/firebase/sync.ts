import { collection, doc, getDoc, getDocs, getFirestore, onSnapshot, setDoc, writeBatch, type Firestore } from 'firebase/firestore';
import type { TaskRecord } from '@/shared/types/history';
import { clearHistory, loadHistory, upsertTask, watchHistory } from '@/shared/storage/historyStore';
import { COST_LEDGER_KEY, loadLedger, watchLedger, type CostLedger } from '@/shared/storage/costLedger';
import { namesIn, redactTask, taskTexts } from './redact';
import type { AppConfig, KnowledgeBase } from '@/shared/types/config';
import { loadConfig, normalizeConfig, normalizeKnowledgeBase, saveConfig, stripKeys, watchConfig } from '@/shared/storage/configStore';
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

/** The setup that goes to the cloud: without secrets, and without the knowledge bases (they go apart). */
export function cloudConfig(config: AppConfig): string {
  const { knowledgeBases: _kbs, ...rest } = stripKeys(config);
  return JSON.stringify(rest);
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
  const merged = {
    ...remote,
    knowledgeBases: local.knowledgeBases,
    providers: [...fromCloud, ...onlyHere],
    customTools: remote.customTools.map((t) => ({ ...t, headers: tool.get(t.id)?.headers ?? '' })),
    settings: { ...remote.settings, ...(remote.settings?.voice ? { voice: { ...remote.settings.voice, key: local.settings.voice?.key ?? '' } } : {}) },
  } as AppConfig;
  return normalizeConfig(merged);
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

/** Whose account the data in this browser is (set once its first sync is done). */
const OWNER_KEY = 'wa.dataOwner';

/** Everything of the last account in this browser, gone: its setup (with its API keys), history, crawls and costs. */
export async function forgetLocalData(): Promise<void> {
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

  const pushConfig = async (config: AppConfig) => {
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
    // A knowledge base deleted here: deleted there too.
    for (const id of [...sent.kbs.keys()]) {
      if (config.knowledgeBases.some((k) => k.id === id)) continue;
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
  const owner = await getItem<string>(OWNER_KEY);
  if (owner && owner !== uid) await forgetLocalData();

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
    const ids = new Set([...next.knowledgeBases.map((k) => k.id), ...cloudKbs.keys()]);
    next = {
      ...next,
      knowledgeBases: [...ids].map((id) => {
        const mine = next.knowledgeBases.find((k) => k.id === id);
        const theirs = cloudKbs.get(id);
        if (!theirs) return mine!;
        if (!mine) return theirs;
        return (mine.updatedAt ?? 0) > (theirs.updatedAt ?? 0) ? mine : theirs;
      }),
    };
    // Two knowledge bases of one site (this browser's and another's, made apart): one, with the entries of both.
    next = { ...next, knowledgeBases: oneBasePerSite(next.knowledgeBases) };
    if (JSON.stringify(next) !== JSON.stringify(local)) await apply(next);
    await pushConfig(next);
    await setItem(OWNER_KEY, uid);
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
  const pushHistory = async (tasks: TaskRecord[]) => {
    const finished = tasks.filter((t) => t.status !== 'running');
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
    for (const d of cloud.docs) {
      const m = d.data() as { json: string; hash: string };
      sentTasks.set(d.id, m.hash);
      if (!have.has(d.id)) await upsertTask(JSON.parse(m.json) as TaskRecord);
    }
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
        void loadHistory()
          .then((tasks) => (tasks.some((t) => t.id === change.doc.id) ? undefined : upsertTask(JSON.parse(m.json) as TaskRecord)))
          .catch(fail);
      }
    },
    fail,
  );

  // 5. What the models cost, as this browser counted it — one record per browser (added together they'd count twice).
  const costRef = doc(fs, 'users', uid, 'costs', me);
  let sentCosts = '';
  const pushCosts = async (ledger: CostLedger | undefined) => {
    if (!ledger) return;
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

  return () => {
    if (timer) clearTimeout(timer);
    if (historyTimer) clearTimeout(historyTimer);
    if (costTimer) clearTimeout(costTimer);
    unwatchLocal();
    unwatchConfig();
    unwatchKbs();
    unwatchHistory();
    unwatchCloudHistory();
    unwatchCosts();
  };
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
