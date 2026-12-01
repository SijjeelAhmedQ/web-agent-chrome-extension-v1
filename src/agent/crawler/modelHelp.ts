import type { ElementInfo } from '@/shared/types/page';
import type { ChatMessage, LlmClient, ToolCall, ToolSpec } from '../llm/types';

/**
 * The crawl's model, where the crawler's own code got stuck (a form it can't get saved, a page with nothing it can
 * read): the model looks and acts with tools, a few steps at most. Every click still goes through the code's own
 * guard — the model can't press what the crawl never would (sign-out, the user's account, a send to a real person).
 */

export type HelpAction =
  | { kind: 'click'; id: number }
  | { kind: 'type'; id: number; text: string }
  | { kind: 'select'; id: number; option: string }
  | { kind: 'key'; key: string }
  | { kind: 'click_at'; x: number; y: number; label: string };

export interface HelpView {
  /** What the model reads: the controls in reach (by id) and the text around them. */
  text: string;
  elements: ElementInfo[];
  /** A screenshot (base64 JPEG) — only where the text isn't enough. */
  image?: string | null;
}

export interface HelpPage {
  look(): Promise<HelpView>;
  /** Why this may not be done (the code's guard), or null. */
  refuse(a: HelpAction, el: ElementInfo | null): string | null;
  /** Does it; says what changed. */
  act(a: HelpAction, el: ElementInfo | null): Promise<string>;
  /** The goal is reached, as the code sees it (the form closed, the server took it). */
  reached(): Promise<boolean>;
}

export interface HelpStep {
  action: HelpAction;
  /** The control, as it was when the model chose it. */
  el: ElementInfo | null;
  result: string;
  refused?: string;
}

export interface HelpResult {
  reached: boolean;
  steps: HelpStep[];
  /** What the model says it found (for the knowledge). */
  note: string;
  /** Why it stopped: reached, the model finished, the step cap, an error. */
  ended: 'reached' | 'finished' | 'cap' | 'error';
  /** Model calls made (they count toward the page's cap). */
  calls: number;
}

const SYSTEM = `You help a website crawler that learns how a site works with test data. Its code got stuck; you look and act with tools.
- Use only the ids listed in the latest view. Test values only: never a real person's details.
- Prefer the site's own hints (placeholders, examples, error messages) when choosing a value.
- One or two actions per reply. Call finish when the goal is reached, or when you can't get further — say why in one line.
- Some actions are refused by the crawler's safety rules: don't retry them.`;

function tools(withImage: boolean): ToolSpec[] {
  const id = { type: 'integer', description: 'The control id from the latest view.' };
  return [
    { name: 'click', description: 'Click a control.', parameters: { type: 'object', properties: { id }, required: ['id'] } },
    { name: 'type', description: 'Type into a field (replaces what it holds).', parameters: { type: 'object', properties: { id, text: { type: 'string' } }, required: ['id', 'text'] } },
    { name: 'select', description: 'Choose an option of a dropdown.', parameters: { type: 'object', properties: { id, option: { type: 'string' } }, required: ['id', 'option'] } },
    { name: 'press_key', description: 'Press a key (Enter, Escape, Tab, ArrowDown).', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
    ...(withImage
      ? [
          {
            name: 'click_at',
            description: 'Click a point of the screenshot (CSS pixels from its top-left) — for what has no id. Name what you click.',
            parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, label: { type: 'string', description: 'The text or icon you click, e.g. "Add" or "settings gear".' } }, required: ['x', 'y', 'label'] },
          } as ToolSpec,
        ]
      : []),
    {
      name: 'finish',
      description: 'Stop: the goal is reached, or it cannot be. Say what you found about the page or form (what it needs, what each control does).',
      parameters: { type: 'object', properties: { reached: { type: 'boolean' }, note: { type: 'string' } }, required: ['reached', 'note'] },
    },
  ];
}

/** A control as the model reads it: one short line. */
export function viewLine(e: ElementInfo): string {
  const name = (e.label || e.name || e.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 70);
  const bits = [`[${e.id}] ${e.role}${name ? ` “${name}”` : ''}`];
  if (e.value?.trim()) bits.push(`= “${e.value.trim().slice(0, 50)}”`);
  if (e.placeholder && e.placeholder !== name) bits.push(`placeholder “${e.placeholder.slice(0, 50)}”`);
  if (e.options?.length) bits.push(`options: ${e.options.slice(0, 8).join(', ')}`);
  if (e.required) bits.push('required');
  if (e.invalid) bits.push('MARKED WRONG');
  if (e.hint) bits.push(`(${e.hint.slice(0, 80)})`);
  if (e.checked !== undefined) bits.push(e.checked ? 'checked' : 'unchecked');
  if (e.pressed !== undefined) bits.push(e.pressed ? 'pressed' : 'not pressed');
  if (e.disabled) bits.push('disabled');
  return bits.join(' ');
}

function actionOf(c: ToolCall): HelpAction | 'finish' | null {
  const a = c.arguments ?? {};
  const id = Number(a.id);
  switch (c.name) {
    case 'click':
      return Number.isFinite(id) ? { kind: 'click', id } : null;
    case 'type':
      return Number.isFinite(id) ? { kind: 'type', id, text: String(a.text ?? '') } : null;
    case 'select':
      return Number.isFinite(id) ? { kind: 'select', id, option: String(a.option ?? '') } : null;
    case 'press_key':
      return { kind: 'key', key: String(a.key ?? '') };
    case 'click_at':
      return { kind: 'click_at', x: Number(a.x), y: Number(a.y), label: String(a.label ?? '') };
    case 'finish':
      return 'finish';
    default:
      return null;
  }
}

/**
 * The model works toward `goal` on `page`, at most `maxSteps` model calls. Only the latest view is sent in full;
 * earlier ones are cut to a line, so a long stuck form doesn't grow the cost with every step.
 */
export async function modelHelp(o: { client: LlmClient; model: string; goal: string; page: HelpPage; maxSteps: number; signal?: AbortSignal; purpose: string }): Promise<HelpResult> {
  const steps: HelpStep[] = [];
  let view = await o.page.look();
  const withImage = !!view.image;
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Goal: ${o.goal}\n\nThe view now:\n${view.text}`, ...(view.image ? { images: [view.image] } : {}) },
  ];
  /** Where the latest view is, to cut it to a line when a newer one comes. */
  let lastView = 1;
  for (let call = 0; call < o.maxSteps; call++) {
    if (o.signal?.aborted) return { reached: false, steps, note: '', ended: 'error', calls: call };
    let res;
    try {
      res = await o.client.chat({ model: o.model, messages, tools: tools(withImage), temperature: 0.2, signal: o.signal, purpose: o.purpose });
    } catch {
      return { reached: false, steps, note: '', ended: 'error', calls: call };
    }
    if (!res.toolCalls.length) return { reached: await o.page.reached(), steps, note: res.content.trim().slice(0, 600), ended: 'finished', calls: call + 1 };
    messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls, ...(res.reasoning ? { reasoning: res.reasoning } : {}) });
    const results: string[] = [];
    for (const c of res.toolCalls.slice(0, 3)) {
      const a = actionOf(c);
      if (a === 'finish') {
        const note = String(c.arguments?.note ?? '').slice(0, 600);
        return { reached: await o.page.reached(), steps, note, ended: 'finished', calls: call + 1 };
      }
      let result: string;
      if (!a) result = 'Not a valid action.';
      else {
        const el = 'id' in a ? (view.elements.find((e) => e.id === a.id) ?? null) : null;
        if ('id' in a && !el) result = `No control [${a.id}] in the latest view.`;
        else {
          const refused = o.page.refuse(a, el);
          if (refused) {
            result = `Refused by the crawler: ${refused}.`;
            steps.push({ action: a, el, result, refused });
          } else {
            result = await o.page.act(a, el).catch((err) => `It failed: ${err instanceof Error ? err.message : String(err)}`);
            steps.push({ action: a, el, result });
          }
        }
      }
      results.push(result);
      messages.push({ role: 'tool', content: result, toolCallId: c.id, toolName: c.name });
    }
    // Calls past the third were not done: each still gets its answer, or the next request is refused.
    for (const c of res.toolCalls.slice(3)) messages.push({ role: 'tool', content: 'Not done — one to three actions per reply.', toolCallId: c.id, toolName: c.name });
    if (await o.page.reached()) return { reached: true, steps, note: '', ended: 'reached', calls: call + 1 };
    view = await o.page.look();
    const old = messages[lastView];
    if (old.role === 'user') messages[lastView] = { role: 'user', content: old.content.split('\n\nThe view now:')[0] + '\n\n(an older view)' };
    messages.push({ role: 'user', content: `The view now:\n${view.text}`, ...(view.image ? { images: [view.image] } : {}) });
    lastView = messages.length - 1;
  }
  return { reached: await o.page.reached(), steps, note: '', ended: 'cap', calls: o.maxSteps };
}
