import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeBase, ProviderConfig } from '@/shared/types/config';
import type { ElementInfo } from '@/shared/types/page';
import { modelHelp, viewLine, type HelpAction, type HelpPage } from './crawler/modelHelp';
import { withHints } from './crawler/merge';
import { createClient } from './llm';
import type { ChatRequest, ChatResponse, LlmClient } from './llm/types';

const el = (id: number, role: string, name: string, more: Partial<ElementInfo> = {}): ElementInfo => ({ id, role, name, tag: role === 'button' ? 'button' : 'input', inViewport: true, ...more });

/** A model that answers from a script, and keeps what it was sent. */
function scripted(replies: Partial<ChatResponse>[]): LlmClient & { sent: ChatRequest[] } {
  const sent: ChatRequest[] = [];
  return {
    sent,
    async chat(r) {
      sent.push(JSON.parse(JSON.stringify(r)) as ChatRequest);
      const next = replies.shift() ?? { content: 'no more', toolCalls: [] };
      return { content: '', toolCalls: [], ...next };
    },
    listModels: async () => [],
  };
}

/** A form: “Code” wants the word BANANA (no example the code could use); Save closes it then. */
function form(): HelpPage & { did: HelpAction[]; open: () => boolean } {
  let code = '';
  let open = true;
  const did: HelpAction[] = [];
  const els = () => [el(1, 'textbox', 'Code', { value: code, required: true, ...(code === 'BANANA' ? {} : { invalid: true }) }), el(2, 'button', 'Save'), el(3, 'button', 'Delete record')];
  return {
    did,
    open: () => open,
    look: async () => ({ text: `Form “New thing”. Errors: “Code”: type the fruit's name in capitals\n${els().map(viewLine).join('\n')}`, elements: els() }),
    refuse: (a, e) => (a.kind === 'click' && /delete/i.test(e?.name ?? '') ? 'deletes' : null),
    act: async (a) => {
      did.push(a);
      if (a.kind === 'type') code = a.text;
      if (a.kind === 'click' && a.id === 2 && code === 'BANANA') open = false;
      return 'Done.';
    },
    reached: async () => !open,
  };
}

describe('the crawl model, where the code got stuck', () => {
  it('fixes the field the code could not and saves — the goal reached as the code sees it', async () => {
    const page = form();
    const client = scripted([
      { toolCalls: [{ id: 'a', name: 'type', arguments: { id: 1, text: 'BANANA' } }] },
      { toolCalls: [{ id: 'b', name: 'click', arguments: { id: 2 } }] },
    ]);
    const r = await modelHelp({ client, model: 'm', goal: 'Save it', page, maxSteps: 8, purpose: 't' });
    expect(r).toMatchObject({ reached: true, ended: 'reached', calls: 2 });
    expect(page.did).toEqual([{ kind: 'type', id: 1, text: 'BANANA' }, { kind: 'click', id: 2 }]);
    // The second call sees only the newest view in full: the first one is cut to a line.
    const second = client.sent[1].messages;
    expect(second.filter((m) => m.role === 'user' && m.content.includes('[1] textbox')).length).toBe(1);
    expect(second[1].content).toContain('(an older view)');
  });

  it('never does what the code’s guard refuses, and tells the model so', async () => {
    const page = form();
    const client = scripted([{ toolCalls: [{ id: 'a', name: 'click', arguments: { id: 3 } }] }, { toolCalls: [{ id: 'b', name: 'finish', arguments: { reached: false, note: 'Needs a code.' } }] }]);
    const r = await modelHelp({ client, model: 'm', goal: 'Save it', page, maxSteps: 8, purpose: 't' });
    expect(page.did).toEqual([]);
    expect(r.steps[0].refused).toBe('deletes');
    expect(client.sent[1].messages.find((m) => m.role === 'tool')?.content).toContain('Refused by the crawler');
    expect(r).toMatchObject({ reached: false, ended: 'finished', note: 'Needs a code.' });
  });

  it('stops at the cap — a model that keeps going costs no more than the page allows', async () => {
    const page = form();
    const client = scripted(Array.from({ length: 20 }, (_, i) => ({ toolCalls: [{ id: `c${i}`, name: 'type', arguments: { id: 1, text: `x${i}` } }] })));
    const r = await modelHelp({ client, model: 'm', goal: 'Save it', page, maxSteps: 3, purpose: 't' });
    expect(client.sent.length).toBe(3);
    expect(r).toMatchObject({ reached: false, ended: 'cap', calls: 3 });
  });

  it('only an id of the latest view is acted on', async () => {
    const page = form();
    const client = scripted([{ toolCalls: [{ id: 'a', name: 'click', arguments: { id: 99 } }] }]);
    await modelHelp({ client, model: 'm', goal: 'Save it', page, maxSteps: 1, purpose: 't' });
    expect(page.did).toEqual([]);
  });
});

describe('what the model worked out, kept for the next crawl', () => {
  const kb = (hints?: KnowledgeBase['crawlHints']): KnowledgeBase => ({ id: 'k', name: 'S', sites: [], startUrl: '', enabled: true, entries: [], neverClick: [], pages: [], createdAt: 0, updatedAt: 0, ...(hints ? { crawlHints: hints } : {}) });

  it('one per form, control and action — the newest wins', () => {
    const out = withHints(kb([{ where: 'New thing', control: 'Code', action: 'type', value: 'APPLE', at: 1 }]), [
      { where: 'new thing', control: 'code', action: 'type', value: 'BANANA', at: 2 },
      { where: 'New thing', control: 'Confirm', action: 'click', at: 2 },
    ]);
    expect(out.crawlHints).toEqual([
      { where: 'new thing', control: 'code', action: 'type', value: 'BANANA', at: 2 },
      { where: 'New thing', control: 'Confirm', action: 'click', at: 2 },
    ]);
    expect(withHints(kb(), [])).toEqual(kb());
  });
});

describe('a screenshot for the model', () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = (over: Partial<ProviderConfig>): ProviderConfig => ({ id: 'p', name: 'P', kind: 'openai', preset: 'custom', baseUrl: 'http://localhost:9999/v1', apiKey: 'k', defaultModel: 'm', createdAt: 0, ...over });
  const fetchWith = (reply: unknown) => {
    const fn = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify(reply), { status: 200 }));
    vi.stubGlobal('fetch', fn);
    return fn;
  };
  const messages = [{ role: 'user' as const, content: 'What is this?', images: ['QUJD'] }];

  it('goes as an image part (OpenRouter / OpenAI), an image block (Anthropic) and images (Ollama)', async () => {
    let f = fetchWith({ choices: [{ message: { content: 'ok' } }] });
    await createClient(provider({})).chat({ model: 'm', messages, tools: [], temperature: 0 });
    expect(JSON.parse(f.mock.calls[0][1]!.body as string).messages[0].content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
    ]);
    f = fetchWith({ content: [{ type: 'text', text: 'ok' }] });
    await createClient(provider({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com' })).chat({ model: 'm', messages, tools: [], temperature: 0 });
    expect(JSON.parse(f.mock.calls[0][1]!.body as string).messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } });
    f = fetchWith({ message: { content: 'ok' } });
    await createClient(provider({ kind: 'ollama', baseUrl: 'http://localhost:11434/v1' })).chat({ model: 'm', messages, tools: [], temperature: 0 });
    expect(JSON.parse(f.mock.calls[0][1]!.body as string).messages[0]).toEqual({ role: 'user', content: 'What is this?', images: ['QUJD'] });
  });
});
