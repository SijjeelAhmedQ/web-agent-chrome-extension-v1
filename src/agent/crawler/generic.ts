/**
 * Names in the knowledge that are about the kind of thing, not one record. A pop-up's title often names the record it
 * is for (“Invoice INV-000055”, “QR code — Richard Roe”, “Delete Ctdrqtg Gujn?”): each crawl wrote a new rule for
 * it, the knowledge filled up with copies (11 “Invoice INV-… — what its buttons do”), and people's names went to the
 * model with every call. Written by code — never left to the model.
 */

/**
 * A record's number or code: “INV-000055”, “RCPT-45”, “FLOW1016A-Smith”, “RVNC-1311”, “#13”, “2”, a uuid — not a form's
 * own name with a short number in it (“ACC18 certificate”, “ACC45 claims”).
 */
const ID_TOKEN = /(?:^|(?<=[\s(—·:,]))(?:#\d+|\d+|[\w-]*\d{3,}[\w-]*|\w*\d\w*-[\w-]+|\w+-[\w-]*\d[\w-]*)(?=$|[\s)—·:,?.!])/g;
/** A date or time in a title (“– 28/11/26 5:52 am”). */
const DATE_TIME = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}:\d{2}\s*(?:am|pm)?\b/gi;
/** Words that start a confirmation about one record: “Delete …?”, “Remove …?”, “Deregister …?”. */
const CONFIRM = /^(delete|remove|deregister|retire|deactivate|activate|reactivate|archive|restore|revert|reverse|void|cancel|rebook|discard|write off|refund|approve|reject|decline)\b\s*(.*?)\s*\??$/i;
/** What a confirmation's object starts with when it names a kind, not a record: “Delete this category?”. */
const GENERIC_OBJECT = /^(this|these|the|a|an|all|selected|every|each|unsaved|draft)\b/i;

/**
 * A word a person did not write: “Ctdrqtg”, “Cehcywy” — four consonants in a row once English pairs (th, ng, ch…) are
 * taken out (“lengths” is a word), a y twice between consonants, or no vowel at all. Words in capitals (“HTML”) are
 * abbreviations, not made up.
 */
export function gibberish(word: string): boolean {
  // The crawl's made-up names are capitalised like a name (“Ctdrqtg”); lower-case runs are file types and units (“xlsx”, “hrs”).
  if (!/^[A-Z][a-z]{4,}$/.test(word)) return false;
  const w = word.toLowerCase();
  const bare = w.replace(/th|ch|sh|ng|ck|ph|wh|gh|rt|st|nt|ld|rk|rm|lf|mp|nd|ct|pt|xt|tw|tr|str|scr|spr|spl|thr|chr/g, 'a');
  return /[bcdfghjklmnpqrstvwxz]{4,}/.test(bare) || /[^aeiouy]y[^aeiouy]y/.test(w) || !/[aeiouy]/.test(w);
}

/** Spaces and separators left over once words are taken out: “ACC claim — · Sheldon” → “ACC claim · Sheldon”. */
const tidy = (s: string) => {
  const sep = (w: string) => /^[—·:–-]$/.test(w);
  const out: string[] = [];
  for (const w of s.split(/\s+/).filter(Boolean)) {
    if (sep(w) && (!out.length || sep(out[out.length - 1]))) continue;
    out.push(w);
  }
  while (out.length && sep(out[out.length - 1])) out.pop();
  return out.join(' ').replace(/^[—·:–-]+|[—·:–-]+$/g, '').trim();
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface GenericContext {
  /** The page the pop-up is on (its own name, “Invoices”), for a title that is nothing but a record. */
  page?: string;
  /** Values the crawl typed itself (test names, codes made unique): never part of a title. */
  testValues?: Iterable<string>;
  /** Words of the records listed on the page (a table's rows): a title made only of these names one record. */
  recordWords?: Set<string>;
}

/** Each typed test value taken out of `text` (whole words only), longest first. */
export function withoutValues(text: string, values: Iterable<string>, put = ''): string {
  const list = [...new Set([...values].map((v) => v.trim()).filter((v) => v.length >= 3 && /\p{L}/u.test(v)))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const v of list) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(v)}(?![\\p{L}\\p{N}])`, 'giu'), put);
  return out;
}

/**
 * A form's or pop-up's name without the record it was opened for: “Invoice INV-000055” → “Invoice”, “QR code — Mercedes
 * Allen” → “QR code”, “Delete Ctdrqtg Gujn?” → “Delete — confirmation”, “Antony Keene” (a member's drawer, the
 * member's name only) → “Practice members — a record”. A title with no record in it comes back as it was.
 */
export function genericTitle(title: string, ctx: GenericContext = {}): string {
  const original = title.replace(/\s+/g, ' ').trim();
  if (!original) return original;
  let t = withoutValues(original, ctx.testValues ?? [], ' ');
  t = t.replace(DATE_TIME, ' ').replace(ID_TOKEN, ' ');
  t = t
    .split(' ')
    .filter((w) => !gibberish(w.replace(/[^\p{L}]/gu, '')))
    .join(' ');
  // “Dr Todd Keene” anywhere (glued to other words too: “FSMITHApproved Dr Todd Keene”): a title and the name after it.
  t = t.replace(/(?:\b|(?<=\p{Ll}))(Dr|Mr|Mrs|Ms|Miss|Prof)\.?\s+\p{L}+(?:\s+\p{Lu}\p{L}+){0,2}/gu, ' ');
  t = tidy(t);
  // “Delete <a record>?” — the verb is what the pop-up is; the record is not.
  const confirm = original.match(CONFIRM);
  if (confirm) {
    const asked = tidy(confirm[2].replace(/\?$/, ''));
    if (!asked) return original;
    const left = tidy((t.match(CONFIRM)?.[2] ?? '').replace(/\?$/, ''));
    const aboutKind = left === asked && (GENERIC_OBJECT.test(asked) || (!nameLike(asked, ctx.recordWords) && !recordOnly(asked, ctx.recordWords)));
    if (aboutKind) return original;
    return `${confirm[1][0].toUpperCase()}${confirm[1].slice(1).toLowerCase()} — confirmation`;
  }
  // “Adjustment × Receptionist Test 2”: one cell of a grid (a service × a level), named after its row and column —
  // two records, never the form's kind. Seven “… × Receptionist Test” forms came from one Service mapping table.
  if (/^[^×✕]+\s[×✕]\s[^×✕]+$/.test(original)) return ctx.page ? `${ctx.page} — a record's pop-up` : "A record's pop-up";
  // “QR code — Richard Roe”, “Document Vault — John Stiles”: the part before the dash.
  const parts = t.split(/\s+[—–·]\s+|\s+-\s+/).filter(Boolean);
  if (parts.length > 1 && parts.slice(1).every((p) => nameLike(p, ctx.recordWords))) t = parts[0];
  // “john roe — X-ray order”: the record's name first, the screen after it — the part after the dash.
  else if (parts.length > 1 && nameLike(parts[0], ctx.recordWords) && !parts.slice(1).some((p) => nameLike(p, ctx.recordWords))) t = parts.slice(1).join(' — ');
  // What is left of a record's title once its code is gone (“Ana FLOW1016A-Smith” → “Ana”): a name, not a screen.
  // (“Journey — e459e660-…” is the Journey screen of one record: the part before a dash is the screen's name.)
  const leftName = t !== original && !/\s[—–·-]\s/.test(original) && t.split(' ').length <= 2 && !t.split(' ').some((w) => COMMON.has(w.toLowerCase()));
  if (!t || leftName || (t !== original && nameLike(t, ctx.recordWords)) || recordOnly(original, ctx.recordWords)) return ctx.page ? `${ctx.page} — a record's pop-up` : "A record's pop-up";
  return t === original ? original : t;
}

/** A crawl rule's own title: “<form> — what its buttons do / field formats / required fields”. */
const OWN_RULE_TITLE = /^(.*?)\s[—-]\s(what its buttons do|field formats|required fields)\s*$/i;
/** A file opened in a viewer: “FSMITH v1.pdf”, “Statement ( December ).pdf”. */
const FILE_NAME = /\.(pdf|docx?|xlsx?|csv|png|jpe?g|gif|txt|rtf)\)?\s*$/i;
/** The viewer's name for every file: one rule, not one per file. */
export const DOCUMENT_VIEWER = "A document's viewer";

/**
 * A crawl entry's title as the knowledge keeps it — the kind of screen, never one record of it. What `genericTitle`
 * leaves through, seen on octans (2026-12-11, 25 entries deleted by hand): a file's name (“FSMITH v1.pdf — what its
 * buttons do”, 12 of them), a count or status glued to the name (“Appointments Calendar7 total”, “Initial ROF
 * #1Approved”), a record's number first (“RPT-000432 · Pre-Shift Appointment Report page”), a person as a page
 * (“sajeel ahmad page”), the testers' own records (“Test”, “Demo Online Member”, “Tablet — the practice member”) and a
 * title cut short (“SAM clean-up)”). Free: code, no model.
 */
export function crawlTitle(kind: string, title: string): string {
  let t = title.replace(/\s+/g, ' ').trim();
  if (!t) return t;
  // A count or a status glued to the name: “Calendar7 total”, “#1Approved”.
  const unglue = (s: string) =>
    tidy(
      s
        .replace(/(?<=\p{L})\d+\s+total\b/gu, ' ')
        .replace(/\s\d+\s+total\b/g, ' ')
        .replace(/\s?#\d+\p{Lu}\p{Ll}+\b/gu, ' '),
    );
  const own = t.match(OWN_RULE_TITLE);
  if (own) {
    const form = own[1].trim();
    return `${crawlForm(form, unglue)} — ${own[2].toLowerCase()}`;
  }
  t = unglue(t);
  // A record's number first: “RPT-000432 · Pre-Shift Appointment Report page” — one run, not the report's page.
  const numbered = t.match(/^[A-Z]{2,6}-\d{3,}\s*[·—:–-]\s*(.+)$/);
  if (numbered) return `${numbered[1].replace(/\s+page$/i, '')} — a record's page`;
  // A person as a page: “sajeel ahmad page”, “Reach sajeel ahmad record page”.
  if (kind === 'page' || kind === 'navigation') {
    const m = t.match(/^((?:how to )?(?:reach|open|go to|get to)\s+(?:the\s+)?)?(.+?)(\s+record)?(\s+page)?$/i);
    const core = m?.[2] ?? '';
    // Only a name in small letters, as a record's heading gives it: two capitalised words are as often a page's own
    // name (“Attendance People”, “Attendance Terminals” — kept).
    if (core && core.split(' ').length <= 3 && core.split(' ').every((w) => /^\p{Ll}/u.test(w)) && nameLike(core) && !hasScreenWord(core)) return `${m?.[1] ? 'Reach a' : 'A'} record page`;
  }
  return t;
}

/**
 * One record's ids out of what a button did: “opens the page /patients/5ca03fe1-…?tab=imaging&formId=f3ace7ba-…&open=mxhjqsq0”
 * is “/patients/<id>?tab=imaging&formId=<id>”, “Journey — 4d92db52-…” is “Journey — <id>”, “RPT-000550” is “RPT-…”. Seen on
 * octans (2026-12-11): about 35 button rules held one member's, one run's or one journey's ids — the model went to that
 * record. Free: code, no model.
 */
export function withoutIds(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/[&?]open=[a-z0-9]+(?=$|[&\s)”"])/gi, '')
    // “CRIT-2026-CP1-000001Approval Required”: the number runs into the next word.
    .replace(/\b([A-Z]{2,5})-(?:\d{4}-[A-Z0-9]+-)?\d{4,}(?!\d)/g, '$1-…');
}

/**
 * A list row's button named after its record: “Open talha asghar’s profile” is “Open <name>’s profile”, “Add NHI for
 * yohan blake” is “Add NHI for <name>”, “Copy NHI RRY4703” is “Copy NHI <value>” — one line for every row, never a
 * person's name or number.
 */
export const rowButtonName = (label: string) =>
  label
    .replace(/^(\p{L}+)\s+(?!<name>)(.+?)['’]s\s+(?=\p{L})/u, '$1 <name>’s ')
    // Only a name: “Report of Finding × INTCP”, “stage for PROMIS-29+2 Profile v2.1” are a row's own words.
    .replace(/\s(for|of)\s+(?!<name>)(\S.*)$/u, (m, w: string, rest: string) => (nameLike(rest) && !hasScreenWord(rest) ? ` ${w} <name>` : m))
    .replace(/\s(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,}$/, ' <value>');

/** A pop-up's or form's name in a crawl rule's title, made generic (see `crawlTitle`). */
function crawlForm(form: string, unglue: (s: string) => string): string {
  if (FILE_NAME.test(form)) return DOCUMENT_VIEWER;
  // Cut short: “SAM clean-up)” — more closing than opening brackets is the tail of a record's text.
  if ((form.match(/\)/g) ?? []).length > (form.match(/\(/g) ?? []).length) return "A record's pop-up";
  const parts = form.split(/\s+[—–·]\s+/);
  // “Tablet — the practice member”: the crawl already put the record's kind in for its name — a record's pop-up.
  if (parts.length > 1 && parts.slice(1).some((p) => /^the\s+(?:[\p{L}]+\s+)?(member|record|patient|client|person)$/iu.test(p))) return "A record's pop-up";
  // The testers' own records: “Test”, “Demo Online Member”.
  if (/^(test|demo\b.*)$/i.test(form)) return "A record's pop-up";
  const out = unglue(form);
  return out || form;
}

/** Words that read as a person's or a record's name: two to four capitalised words, or the list's own row words. */
function nameLike(s: string, recordWords?: Set<string>): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return false;
  // “Dr jane doe”: a title before a name, however it is written.
  if (words.length >= 2 && /^(Dr|Mr|Mrs|Ms|Miss|Prof)\.?$/i.test(words[0])) return true;
  // “john roe”: a name typed in lower case — two or three plain words, none of a screen's own.
  if (words.length >= 2 && words.length <= 3 && words.every((w) => /^\p{Ll}{2,}$/u.test(w)) && !words.some((w) => COMMON.has(w) || STOPWORDS.has(w))) return true;
  if (recordWords?.size && words.every((w) => recordWords.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')))) return true;
  return words.length >= 2 && words.every((w) => /^(Dr|Mr|Mrs|Ms|Miss)\.?$/.test(w) || /^\p{Lu}\p{Ll}+(?:[-'’]\p{Lu}?\p{Ll}+)?$/u.test(w)) && !words.some((w) => COMMON.has(w.toLowerCase()));
}

/** A title made only of a listed record's words (its name in the list): the pop-up is that record's. */
function recordOnly(title: string, recordWords?: Set<string>): boolean {
  if (!recordWords?.size) return false;
  const words = title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
  return words.length >= 1 && words.length <= 5 && words.every((w) => recordWords.has(w)) && !words.some((w) => COMMON.has(w));
}

/** Words of a screen's own name, never a person's (“Book Appointment”, “Issue Credit Note”, “Approval Required”). */
const COMMON = new Set(
  'add new edit create book booking appointment appointments issue credit note notes search send test message messages approval required request requests report reports invoice invoices payment payments receipt receipts claim claims member members practice provider providers patient patients user users team teams role roles settings details profile record records document documents vault form forms import export upload download filter filters view list table calendar schedule diary task tasks referral referrals item items code codes category categories service services resource resources station stations wing wings holiday holidays leave template templates policy policies insurance summary overview dashboard history audit log logs online demo qr link links care plan plans exam treatment new open close confirm confirmation unsaved changes'.split(
    ' ',
  ),
);

/** The words of a table row's text, for `recordWords` (a word of the screen's own language is not a record's). */
export function rowWords(rowText: string): string[] {
  return rowText
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !COMMON.has(w) && !/^\d+$/.test(w));
}

/** Text that holds a word of a screen's own language (“Dashboard”, “Edit profile”) — not only a record's name. */
export const hasScreenWord = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => COMMON.has(w) || ['dashboard', 'home', 'overview', 'details', 'detail', 'page', 'settings', 'information'].includes(w));

/** Small words of a sentence — never part of a name. */
const STOPWORDS = new Set('a an the this that these those of for to in on at by with and or not no is are was be it its your my our their all any each every some one more most other new old'.split(' '));

/**
 * People's and records' names out of a message the site showed (“That NHI is already on file for Mary Major.”):
 * the words after “for / of / by / to” that read as a name, and any run of the listed records' own words.
 */
export function withoutNames(text: string, recordWords?: Set<string>): string {
  let out = text.replace(/\b(for|of|by|to|with)\s+((?:\p{Lu}[\p{L}\d'’-]*)(?:\s+\p{Lu}?[\p{L}\d'’-]*\d[\p{L}\d'’-]*|\s+\p{Lu}[\p{L}\d'’-]*){0,3})(?=\s*(?:[.,;:!?)]|$))/gu, (m, word: string, name: string) =>
    COMMON.has(name.toLowerCase()) || name.split(/\s+/).some((w) => COMMON.has(w.toLowerCase())) ? m : `${word} <name>`,
  );
  if (recordWords?.size) {
    // Two or more listed words in a row are one record's name.
    const parts = out.split(/(\s+)/);
    // Not a small or common word (“already on file for” — “on” and “file” are row words of a Tags list, not a name).
    const isRec = (w: string) => {
      const k = w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      return k.length >= 3 && !STOPWORDS.has(k) && !COMMON.has(k) && !PLAIN.has(k) && recordWords.has(k);
    };
    const kept: string[] = [];
    for (let i = 0; i < parts.length; ) {
      let j = i;
      let n = 0;
      while (j < parts.length && (isRec(parts[j]) || (/^\s+$/.test(parts[j]) && j + 1 < parts.length && isRec(parts[j + 1]) && n > 0))) {
        if (parts[j].trim()) n++;
        j++;
      }
      if (n >= 2) {
        const tail = parts.slice(i, j).join('').match(/[^\p{L}\p{N}]+$/u)?.[0] ?? '';
        kept.push(`<name>${tail}`);
        i = j;
      } else {
        kept.push(parts[i]);
        i++;
      }
    }
    out = kept.join('');
  }
  return out;
}

/**
 * A dropdown whose choices are people or records (“Jane Doe”, “Dr Todd Keene”, a list's rows): its choices are not
 * kept in the knowledge — names would go to the model with every call. The open form shows them when needed.
 */
export function namesList(options: string[], recordWords?: Set<string>, label = ''): boolean {
  if (options.length < 2) return false;
  // A field that sorts things (Category, Type, Status…) lists kinds, not people — its choices are also words of a list's
  // rows (the Tags list shows each tag's category), which made “Red Flag, Comms…” look like the list's records and lost them.
  if (/\b(category|categories|type|types|status|kind|group|class|colou?r|flag|priority|tag|tags|unit|method|reason|source|mode|level|stage|channel|format|language|gender|ethnicity|country|region|frequency)\b/i.test(label) && !/\b(provider|practitioner|person|member|patient|client|staff|user|doctor|clinician|intern|mentor|student|employee)s?\b/i.test(label)) return false;
  // Two capitalised words alone are not a person (“Red Flag”, “Annual Leave”, “Initial Consultation” were taken for
  // names and lost): only a field about people, a title before the name, or the list's own records.
  const aboutPeople = /\b(provider|practitioner|person|people|member|patient|client|customer|staff|user|assignee|assigned to|doctor|clinician|intern|mentor|owner|referrer|recipient|employee|contact|student|supervisor|manager)s?\b/i.test(label);
  const named = options.filter((o) => {
    const words = o.replace(/\s*\(.*?\)\s*/g, ' ').trim();
    if (/^(Dr|Mr|Mrs|Ms|Miss|Prof)\.?\s/i.test(words)) return true;
    if (recordOnly(words, recordWords)) return true;
    return aboutPeople && nameLike(words, recordWords);
  });
  return named.length >= Math.max(2, options.length * 0.5);
}

/** Plain words of a message that a list's rows may hold too (“file”, “open”, “record”): never part of a name. */
const PLAIN = new Set('file files open opened record records already exists exist instead correct check please found possible duplicate duplicates valid invalid character characters letters number numbers required missing choose select enter date time type status active inactive yes no none other'.split(' '));
