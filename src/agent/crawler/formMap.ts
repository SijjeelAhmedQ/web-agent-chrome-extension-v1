import type { FormField, FormSchema, KnowledgeBase } from '@/shared/types/config';
import type { ElementInfo } from '@/shared/types/page';
import { normTitle } from '@/shared/utils/knowledgeKeys';
import { namesList } from './generic';

/**
 * Forms as maps, written by code: each field's kind, required mark, choices, format and tab — read while the crawl fills
 * the form, kept with the knowledge base, and given to the agent (compact) when that form is open. No model writes or
 * shortens it, so nothing is dropped (the model's prose missed “Provider” and “Mobile” as required).
 */

const MAX_OPTIONS = 40;
const MAX_FORMS = 200;

/** A field's kind from what the page says it is. */
export function fieldKind(el: Pick<ElementInfo, 'role' | 'type' | 'tag' | 'options' | 'picks'>, hasOptions = false): FormField['kind'] {
  const type = (el.type ?? '').toLowerCase();
  if (el.role === 'checkbox') return 'checkbox';
  if (el.role === 'radio') return 'radio';
  if (el.role === 'switch') return 'switch';
  if (type === 'date' || type === 'datetime-local') return 'date';
  if (type === 'time') return 'time';
  if (hasOptions || el.picks || el.tag === 'select' || el.role === 'combobox' || el.role === 'listbox') return 'dropdown';
  if (type === 'number' || el.role === 'spinbutton') return 'number';
  if (el.tag === 'textarea') return 'textarea';
  if (el.role === 'textbox' || el.tag === 'input') return 'text';
  return 'other';
}

/** A field's name for the map: its label without the “*” and spaces. */
export const fieldName = (label: string) => label.replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();

/** One field into a form's map (a later reading fills in what an earlier one did not know). */
export function noteField(forms: Map<string, Map<string, FormField>>, form: string, field: FormField, recordWords?: Set<string>) {
  const name = fieldName(field.name);
  if (!name || name.length > 80) return;
  const fields = forms.get(form) ?? new Map<string, FormField>();
  const had = fields.get(name.toLowerCase());
  let options = (field.options?.length ? field.options : had?.options)?.map((o) => o.trim().slice(0, 60)).filter(Boolean).slice(0, MAX_OPTIONS);
  // Choices that are people or records (a Provider list, a list of practice members): not kept — the open form has them.
  if (options?.length && namesList(options, recordWords, name)) {
    options = undefined;
    field = { ...field, format: field.format || had?.format || 'a person or record from its list — open it to see them' };
  }
  fields.set(name.toLowerCase(), {
    name,
    kind: had && had.kind !== 'other' && field.kind === 'other' ? had.kind : options?.length && field.kind === 'text' ? 'dropdown' : field.kind,
    ...(field.required || had?.required ? { required: true } : {}),
    ...(options?.length ? { options } : {}),
    ...(field.format || had?.format ? { format: field.format || had?.format } : {}),
    ...(field.tab || had?.tab ? { tab: field.tab || had?.tab } : {}),
  });
  forms.set(form, fields);
}

/** The maps of a crawl, as the knowledge base keeps them. */
export function schemasOf(forms: Map<string, Map<string, FormField>>, now = Date.now()): FormSchema[] {
  return [...forms]
    .filter(([, f]) => f.size)
    .map(([name, f]) => {
      const fields = [...f.values()];
      const tabs = [...new Set(fields.map((x) => x.tab).filter((t): t is string => !!t))];
      return { name, fields, ...(tabs.length ? { tabs } : {}), at: now };
    });
}

/**
 * A crawl's maps joined to the knowledge base's: one per form (by name); a field this crawl read replaces the old one,
 * one it did not see again is kept (a crawl that stopped early knows less, not that the field is gone).
 */
export function withForms(kb: KnowledgeBase, forms: FormSchema[] | undefined): KnowledgeBase {
  if (!forms?.length) return kb;
  const all = new Map((kb.forms ?? []).map((f) => [normTitle(f.name), f]));
  for (const f of forms) {
    const had = all.get(normTitle(f.name));
    if (!had) {
      all.set(normTitle(f.name), f);
      continue;
    }
    const fields = new Map(had.fields.map((x) => [x.name.toLowerCase(), x]));
    for (const x of f.fields) fields.set(x.name.toLowerCase(), x);
    const tabs = [...new Set([...(f.tabs ?? []), ...(had.tabs ?? [])])];
    all.set(normTitle(f.name), { name: f.name, fields: [...fields.values()], ...(tabs.length ? { tabs } : {}), at: f.at });
  }
  return { ...kb, forms: [...all.values()].sort((a, b) => b.at - a.at).slice(0, MAX_FORMS) };
}

/** The map of the form with this name (a pop-up's title, as it shows), if the knowledge base has one. */
export function formFor(kb: Pick<KnowledgeBase, 'forms'> | undefined, title: string): FormSchema | undefined {
  if (!kb?.forms?.length || !title.trim()) return undefined;
  const t = normTitle(title);
  // “Practice membersNew practice member” (the page's name stuck to it) ends with the form's own.
  return kb.forms.find((f) => normTitle(f.name) === t) ?? kb.forms.find((f) => normTitle(f.name).length >= 4 && t.endsWith(normTitle(f.name)));
}

const list = (o: string[], max = 12) => (o.length > max ? `${o.slice(0, max).join(' / ')} / … (${o.length} in all)` : o.join(' / '));

/** One field, short: `Provider (dropdown: A / B / C)`, `Date of Birth (date, DD/MM/YYYY)`. */
function fieldLine(f: FormField): string {
  const bits = [f.kind === 'text' ? '' : f.kind, f.format ?? '', f.options?.length ? `${f.kind === 'dropdown' || f.kind === 'radio' ? '' : 'choices: '}${list(f.options)}` : ''].filter(Boolean);
  return `${f.name}${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

/**
 * The map for the agent, within `max` characters: required fields first (by tab), then the others with choices or a
 * format — a field with neither says nothing the open form doesn't.
 */
export function formText(f: FormSchema, max = 1800): string {
  const byTab = (fields: FormField[]) => {
    const tabs = [...new Set(fields.map((x) => x.tab ?? ''))];
    return tabs.map((t) => `${t ? `${t} tab: ` : ''}${fields.filter((x) => (x.tab ?? '') === t).map(fieldLine).join('; ')}`).join('\n');
  };
  const required = f.fields.filter((x) => x.required);
  const other = f.fields.filter((x) => !x.required && (x.options?.length || x.format));
  const text = [
    `Form “${f.name}” — its map from the site's knowledge (the open form is what holds now):`,
    f.tabs?.length ? `Tabs: ${f.tabs.join(', ')}` : '',
    required.length ? `Required:\n${byTab(required)}` : 'Required: none marked',
    other.length ? `Other fields with choices or a format:\n${byTab(other)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
