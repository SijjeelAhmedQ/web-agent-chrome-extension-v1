import { doc, getFirestore, onSnapshot, setDoc } from 'firebase/firestore';
import type { AppConfig, CustomToolConfig, ToolOverride } from '@/shared/types/config';
import { loadConfig, saveConfig, watchConfig } from '@/shared/storage/configStore';
import { firebaseApp, firebaseAuth } from './app';
import { fingerprint, stableJson } from './sync';

/**
 * The tools are one list for everyone (the user's decision, 2026-12-04): the custom tools and the edits to the built-in
 * ones live in shared/tools — every member reads it, only a Super Admin writes it (the security rules say so). Each
 * browser keeps a copy in its setup, so the agents work as before. Switching a tool off is each user's own (their
 * settings.disabledToolIds), and so is which of their agents has which tool.
 */

export interface SharedTools {
  customTools: CustomToolConfig[];
  toolOverrides: Record<string, ToolOverride>;
}

/** The shared part of a setup. */
export const sharedPart = (config: AppConfig): SharedTools => ({ customTools: config.customTools, toolOverrides: config.settings.toolOverrides ?? {} });

/** The shared part as text (keys in order: the same tools, the same text). */
export const toolsText = (config: AppConfig) => stableJson(sharedPart(config));

/**
 * The setup with the shared tools in place of its own. Nothing of its own is lost: a custom tool only this browser had,
 * and its own edits to the built-in tools (the first time they are replaced), are kept aside — unused.
 */
export function withSharedTools(config: AppConfig, shared: SharedTools): AppConfig {
  const ids = new Set(shared.customTools.map((t) => t.id));
  const retired = [...(config.settings.retiredCustomTools ?? []), ...config.customTools.filter((t) => !ids.has(t.id))];
  const kept = [...new Map(retired.map((t) => [t.id, t])).values()].filter((t) => !ids.has(t.id));
  const own = config.settings.toolOverrides ?? {};
  const keepEdits = !config.settings.retiredToolOverrides && Object.keys(own).length && stableJson(own) !== stableJson(shared.toolOverrides);
  return {
    ...config,
    customTools: shared.customTools,
    settings: { ...config.settings, toolOverrides: shared.toolOverrides, ...(kept.length ? { retiredCustomTools: kept } : {}), ...(keepEdits ? { retiredToolOverrides: own } : {}) },
  };
}

/**
 * Keeps this browser's tools the same as the shared list until stopped. A Super Admin's changes go up; anyone else's
 * (a file imported with tools in it) are put back to the shared list.
 */
export function startSharedTools(superAdmin: boolean): () => void {
  const ref = doc(getFirestore(firebaseApp()), 'shared', 'tools');
  let shared: SharedTools | null = null;
  let sharedHash = '';
  const push = async (config: AppConfig) => {
    const json = toolsText(config);
    sharedHash = fingerprint(json);
    shared = sharedPart(config);
    await setDoc(ref, { json, hash: sharedHash, by: firebaseAuth().currentUser?.uid ?? '', at: Date.now() });
  };
  const stopSnap = onSnapshot(
    ref,
    (snap) => {
      void (async () => {
        const local = await loadConfig();
        if (!snap.exists()) {
          // No list yet: the first Super Admin to sign in makes it from theirs.
          if (superAdmin) await push(local);
          return;
        }
        const r = snap.data() as { json: string; hash: string };
        shared = JSON.parse(r.json) as SharedTools;
        sharedHash = r.hash;
        if (fingerprint(toolsText(local)) !== r.hash) await saveConfig(withSharedTools(local, shared));
      })().catch((err) => console.warn('[shared tools]', err));
    },
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopLocal = watchConfig((config) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (!sharedHash || fingerprint(toolsText(config)) === sharedHash) return;
      const done = superAdmin ? push(config) : shared ? saveConfig(withSharedTools(config, shared)) : Promise.resolve();
      void done.catch((err) => console.warn('[shared tools]', err));
    }, 1_500);
  });
  return () => {
    stopSnap();
    stopLocal();
    if (timer) clearTimeout(timer);
  };
}
