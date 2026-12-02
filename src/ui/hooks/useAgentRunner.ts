import { useCallback, useEffect, useRef } from 'react';
import { AgentRun } from '@/agent/runtime/agentRun';
import type { ApprovalAnswer, RunEvent } from '@/agent/runtime/events';
import { RESUME_REQUEST, rememberedAnswer, resumeMemory } from '@/agent/runtime/followUp';
import { TeamRun, type TeamEvent } from '@/agent/runtime/teamRun';
import { getItem, setItem } from '@/shared/storage/storage';
import type { TaskRecord } from '@/shared/types/history';
import { siteOf, uid } from '@/shared/utils';
import { toAgentError } from '@/shared/utils/errors';
import { useAppDispatch, useAppSelector, type AppDispatch, type AppStore } from '@/store';
import { configActions } from '@/store/configSlice';
import { knowledgeBaseFor } from '@/agent/crawler/merge';
import { createClient } from '@/agent/llm';
import { meteredClient } from '@/agent/runtime/costLog';
import { isCorrection, lessonPrompt, parseLesson, withLesson } from '@/agent/runtime/lessons';
import { workerModel } from '@/agent/runtime/workerModel';
import { recordCall } from '@/shared/storage/costLedger';
import { chatActions, type Turn } from '@/store/chatSlice';
import { useStore } from 'react-redux';
import type { ActiveTab } from './useActiveTab';

const CHAT_KEY = 'wa.chat';

/**
 * Bridges the agent runtime and the UI: starts runs, routes their events into the store,
 * relays approvals and Stop, and keeps the conversation across panel reloads (session storage).
 */
export function useAgentRunner(tab: ActiveTab) {
  const dispatch = useAppDispatch();
  const store = useStore() as AppStore;
  const runRef = useRef<AgentRun | TeamRun | null>(null);
  const running = useAppSelector((s) => s.chat.running);

  // Restore this session's conversation, then keep saving it.
  useEffect(() => {
    let ready = false;
    void getItem<{ turns: Turn[]; memory: never[] }>(CHAT_KEY, 'session').then((saved) => {
      if (saved?.turns?.length && !store.getState().chat.turns.length) {
        const turns = saved.turns.map((t) =>
          t.task?.status === 'running' ? { ...t, task: { ...t.task, status: 'cancelled' as const, error: 'Interrupted — the panel was closed.' } } : t,
        );
        dispatch(chatActions.restore({ turns, memory: saved.memory ?? [] }));
      }
      ready = true;
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = store.getState().chat;
    const unsubscribe = store.subscribe(() => {
      const chat = store.getState().chat;
      if (!ready || chat === last) return;
      last = chat;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void setItem(CHAT_KEY, { turns: chat.turns.slice(-30), memory: chat.memory }, 'session').catch(() => undefined), 400);
    });
    return () => {
      unsubscribe();
      runRef.current?.cancel();
    };
  }, [dispatch, store]);

  const send = useCallback(
    async (request: string, resume?: TaskRecord) => {
      const text = request.trim();
      const state = store.getState();
      if (!text || state.chat.running) return;
      const config = state.config.config;
      const agent = config.agents.find((a) => a.id === (state.chat.activeAgentId ?? config.settings.defaultAgentId)) ?? config.agents[0];
      const turnId = uid('turn_');
      // The task this message may be correcting (“no, use the form's own Provider dropdown”).
      const previous = [...state.chat.turns].reverse().find((t) => t.task)?.task ?? null;
      dispatch(chatActions.startTurn({ id: turnId, request: text, agentId: agent.id }));

      if (tab.windowId === null) {
        dispatch(chatActions.failTurn({ turnId, task: failedTask(text, agent.id, agent.name, tab, 'no_tab', 'I can’t see a browser window to work in.') }));
        return;
      }

      const onRunEvent = (event: RunEvent) => {
        switch (event.type) {
          case 'task':
            dispatch(chatActions.taskUpdated({ turnId, task: event.task }));
            break;
          case 'step':
            dispatch(chatActions.stepUpdated({ taskId: event.taskId, step: event.step }));
            break;
          case 'thinking':
            dispatch(chatActions.thinking({ taskId: event.taskId, active: event.active, label: event.label }));
            break;
          case 'approval':
            dispatch(chatActions.approval({ taskId: event.taskId, prompt: event.prompt }));
            break;
        }
      };
      // Resume: the stopped task and what it did go along, so this message carries it on.
      const carried = resume ? resumeMemory(resume) : [];
      const base = { request: text, agent, config, windowId: tab.windowId, tabId: tab.id, history: [...state.chat.memory, ...carried] };
      const run = agent.team?.memberIds.length
        ? new TeamRun({
            ...base,
            onEvent: (event: TeamEvent) => {
              if (event.type === 'members') dispatch(chatActions.setMembers({ turnId, members: event.members }));
              else if (event.type === 'member') dispatch(chatActions.memberEvent({ turnId, key: event.key, event: event.event }));
              else onRunEvent(event);
            },
          })
        : new AgentRun({ ...base, onEvent: onRunEvent });
      runRef.current = run;
      try {
        const task = await run.start();
        // A correction that worked: what made the difference goes into the site's knowledge (one small call).
        if (task.status === 'done' && !resume && isCorrection(text, previous) && previous && previous.site === task.site) {
          void learnFrom(previous, text, task, store, dispatch, turnId).catch(() => undefined);
        }
        dispatch(
          chatActions.endTurn({
            turnId,
            remember: task.status === 'done' && task.result ? [...carried, { role: 'user', content: text }, { role: 'assistant', content: rememberedAnswer(task.result, task.steps, task.checklist) }] : undefined,
          }),
        );
      } catch (err) {
        const e = toAgentError(err);
        dispatch(chatActions.failTurn({ turnId, task: failedTask(text, agent.id, agent.name, tab, e.code, e.userMessage, e.detail) }));
      } finally {
        if (runRef.current === run) runRef.current = null;
      }
    },
    [dispatch, store, tab],
  );

  /** Carries a stopped or failed task on from where it stopped. */
  const resume = useCallback((task: TaskRecord) => send(RESUME_REQUEST, task), [send]);
  const stop = useCallback(() => runRef.current?.cancel(), []);
  const respond = useCallback((approvalId: string, approved: ApprovalAnswer) => runRef.current?.respond(approvalId, approved), []);

  return { send, resume, stop, respond, running };
}

function failedTask(request: string, agentId: string, agentName: string, tab: ActiveTab, code: string, message: string, detail?: string): TaskRecord {
  return {
    id: uid('task_'),
    request,
    agentId,
    agentName,
    url: tab.url,
    site: siteOf(tab.url) || 'Browser',
    title: tab.title,
    status: 'failed',
    startedAt: Date.now(),
    endedAt: Date.now(),
    error: message,
    errorCode: code,
    errorDetail: detail,
    steps: [],
  };
}

/**
 * The lesson of a corrected task, written into the site's knowledge base — only a site that has one, with the
 * knowledge model (the crawler's), at most one small call. Shown on the turn (“Learned for this site: …”).
 */
async function learnFrom(before: TaskRecord, correction: string, after: TaskRecord, store: AppStore, dispatch: AppDispatch, turnId: string) {
  const config = store.getState().config.config;
  const kb = knowledgeBaseFor(config, after.url || before.url);
  if (!kb) return;
  const { provider, model } = workerModel(config, kb.startUrl || after.url);
  const client = meteredClient(createClient({ ...provider, thinking: 'off' }), 'worker', () => '', (call) => void recordCall(call, after.site, after.id).catch(() => undefined));
  const res = await client.chat({ model, messages: lessonPrompt(before, correction, after), tools: [], temperature: 0.1, purpose: 'Learning from the correction' });
  const lesson = parseLesson(res.content ?? '');
  if (!lesson) return;
  const now = store.getState().config.config.knowledgeBases?.find((k) => k.id === kb.id);
  const out = now ? withLesson(now, lesson) : null;
  if (!out) return;
  dispatch(configActions.upsertKnowledgeBase(out.kb));
  dispatch(chatActions.learned({ turnId, title: out.entry.title, updated: out.updated }));
}
