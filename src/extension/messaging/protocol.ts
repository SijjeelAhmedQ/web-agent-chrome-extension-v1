import type { DialogInfo, ElementInfo, ElementRisk, FormAround, LayoutReport, PageSnapshot, ReadMode, TableResult, VisualRow } from '@/shared/types/page';

/**
 * Typed request/response protocol between the agent (side panel) and the content script.
 * Every request carries `channel` so unrelated extension messages are ignored.
 */
export const CHANNEL = 'web-agent/v1';
export const CONTENT_VERSION = 2;

export type ScrollDirection = 'up' | 'down' | 'top' | 'bottom';

export type ContentRequest =
  | { kind: 'ping' }
  | { kind: 'layoutCheck' }
  | { kind: 'snapshot'; mode: ReadMode; maxElements: number; maxTextChars: number }
  | { kind: 'find'; query: string; limit: number }
  | { kind: 'findText'; text: string; near?: string; limit: number }
  | { kind: 'describe'; id: number }
  | { kind: 'click'; id: number; highlight: boolean; double?: boolean }
  | { kind: 'pointAt'; id: number }
  | { kind: 'effect' }
  /** trusted: in a rich editor, only place the caret — the text then comes as real keyboard input. */
  | { kind: 'type'; id: number; text: string; clear: boolean; highlight: boolean; trusted?: boolean }
  | { kind: 'fieldText'; id: number }
  | { kind: 'clear'; id: number; highlight: boolean }
  | { kind: 'select'; id: number; option: string; highlight: boolean }
  | { kind: 'choices'; id: number }
  | { kind: 'formErrors'; scope?: string }
  | { kind: 'scroll'; direction?: ScrollDirection; id?: number }
  | { kind: 'key'; key: string; id?: number }
  | { kind: 'settle'; quietMs: number; timeoutMs: number }
  | { kind: 'waitForText'; text: string; timeoutMs: number }
  | { kind: 'dialogs'; waitMs: number; settle?: boolean }
  | { kind: 'popupControl'; name: string }
  | { kind: 'fetchPdf'; url: string }
  | { kind: 'table'; near: string; max: number }
  | { kind: 'formAround'; id: number }
  | { kind: 'areaText'; anchor: string; next: string }
  | { kind: 'hover'; id: number; highlight: boolean }
  | { kind: 'menuPath'; path: string[]; highlight: boolean }
  | { kind: 'presence'; active: boolean };

export type ContentErrorCode =
  | 'stale_element'
  | 'behind_popup'
  | 'not_visible'
  | 'disabled'
  | 'not_editable'
  | 'not_native_select'
  | 'option_not_found'
  | 'timeout'
  | 'unsupported';

export interface ContentError {
  code: ContentErrorCode;
  message: string;
  /** Extra facts for the model, e.g. the available options. */
  detail?: string;
}

export type ContentResponse<T = unknown> = { ok: true; data: T } | { ok: false; error: ContentError };

export interface HoverResult {
  element: Pick<ElementInfo, 'name' | 'role'>;
  /** Controls that became visible — the menu or tooltip that opened. */
  revealed: ElementInfo[];
}

export interface MenuResult {
  /** Labels of the levels that were opened, in order. */
  opened: string[];
  /** What the last opened level shows. */
  revealed: ElementInfo[];
  /** The label that couldn't be found, and what was there instead. */
  failedAt?: string;
  options?: ElementInfo[];
  /** The last label was a final item (not a menu): it was reached but not clicked. */
  item?: ElementInfo;
}

/** What a click changed on the page (measured from just before it until the page settled). */
export interface ClickEffect {
  /** Lines of text that appeared — a sample. */
  added: string[];
  /** How many lines of text disappeared. */
  removed: number;
  /** Class/style/attribute changes — e.g. a row now looks selected. */
  styleChanges: number;
}

export interface ClickResult {
  element: Pick<ElementInfo, 'name' | 'role'>;
  /** A link that opens in a new tab — the agent opens it itself (pop-ups from scripts are blocked). */
  opensNewTab?: string;
  covered?: boolean;
  /** Submit blocked by the browser's form validation: “field: message”. */
  invalidFields?: string[];
  /** It was a menu trigger: its menu was opened (hovered) instead, showing these items. */
  menu?: ElementInfo[];
}

export interface TypeResult {
  element: Pick<ElementInfo, 'name' | 'role'>;
  value: string;
  /** A list of suggestions that opened under the field (typing chose none of them). */
  suggestions?: string[];
  /** A rich editor (contenteditable) whose caret was placed for real keyboard input — nothing typed yet. */
  awaitsInput?: boolean;
  /**
   * A date field that didn't take the date. `why`: 'disabled' (a date it doesn't allow — its day showed disabled,
   * or it is outside the field's min / max), 'format' (written unlike its dates), 'unknown'. `box`: its
   * placeholder (From, To).
   */
  dateNotTaken?: { box: string; why: 'disabled' | 'format' | 'unknown'; /** What it held before. */ before?: string; /** The dates it allows, when the field says (“from 2025-11-10 up to 2026-11-10”). */ allowed?: string };
}

export interface SelectResult {
  element: Pick<ElementInfo, 'name' | 'role'>;
  selected: string;
  /** A field that holds several: the option was chosen already — not clicked (a click would take it off). */
  already?: boolean;
  /** A field that holds several: what it holds now. */
  chosen?: string[];
}

export interface ScrollResult {
  percent: number;
  atTop: boolean;
  atBottom: boolean;
  moved: boolean;
}

export interface KeyResult {
  submittedForm: boolean;
  invalidFields?: string[];
}

export interface FindResult {
  matches: ElementInfo[];
  textMatches: string[];
}

export interface TextResult {
  /** Elements showing the text, best first. */
  matches: ElementInfo[];
  total: number;
}

export interface ResponseMap {
  ping: { version: number; url: string };
  layoutCheck: LayoutReport;
  snapshot: PageSnapshot;
  find: FindResult;
  findText: TextResult;
  describe: ElementRisk;
  click: ClickResult;
  pointAt: { x: number; y: number };
  effect: ClickEffect | undefined;
  hover: HoverResult;
  menuPath: MenuResult;
  type: TypeResult;
  fieldText: { value: string };
  clear: TypeResult;
  select: SelectResult;
  /** A dropdown's choices (the list it controls). `own`: the field names that list itself (aria-controls / owns, a datalist). */
  choices: { options: string[]; own?: boolean };
  /** After a refused save: the fields that show an error, and the form's messages. */
  formErrors: { fields: { id: number; label: string; value: string; error: string }[]; messages: string[] };
  scroll: ScrollResult;
  key: KeyResult;
  settle: { mutations: number; url: string; title: string; alerts: string[]; effect?: ClickEffect };
  waitForText: { found: boolean };
  dialogs: { dialogs: DialogInfo[] };
  popupControl: { id: number | null; disabled: boolean };
  fetchPdf: { data: string | null; bytes: number; error?: string };
  table: TableResult;
  /** A record shown in the page: its area's text and rows, and the Next button (null when there is none to press). */
  areaText: { text: string; rows: VisualRow[]; nextId: number | null; listItem: { text: string; red: boolean } | null } | null;
  /** The form around a button: null when it sits in none. */
  formAround: FormAround | null;
  presence: null;
}

export interface Envelope {
  channel: typeof CHANNEL;
  request: ContentRequest;
}
