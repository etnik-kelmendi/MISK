import type { Queryable } from '../db.js';
import { SOURCE_LANGUAGE, TRANSLATED_LANGUAGES, type Language, type TranslatedLanguage } from './language.js';

/**
 * Catalogue content in German and Albanian (D131). Trades, services and plans are written in English by the team; each
 * row keeps its translations in a `translations` column (migration 0056):
 *
 *   { "de": { "name": "Rasenmähen", "description": "…", "tasks": { "Mow the lawn": "Rasen mähen" } }, "sq": { … } }
 *
 * Tasks are keyed by their English text, so reordering or removing tasks never mixes their translations up. Bookings
 * and plans copy the English names and tasks when they are made, so the API shows content in the reader's language by
 * looking the English text up in a dictionary built from every row's translations: a renamed service's older bookings
 * keep their English name, and anything without a translation stays English.
 */
export interface ContentTranslation {
  name?: string;
  description?: string;
  addonName?: string;
  tasks?: Record<string, string>;
}
export type ContentTranslations = Partial<Record<TranslatedLanguage, ContentTranslation>>;

/**
 * Texts the API itself writes into content, such as an item of the extra-work price list (D86). Kept here, with the
 * catalogue's translations, because they are shown and stored the same way.
 */
export const SYSTEM_TEXTS: Record<string, Record<TranslatedLanguage, string>> = {
  'Extra 30 minutes of work': { de: '30 Minuten zusätzliche Arbeit', sq: '30 minuta punë shtesë' },
};

/** How a package of several services is named on its booking (D68): "Lawn mowing + Hedge trimming". */
const PACKAGE_SEPARATOR = ' + ';

/** English catalogue texts and their translation into one language. */
export class ContentDictionary {
  static readonly empty = new ContentDictionary(new Map());

  constructor(private readonly entries: ReadonlyMap<string, string>) {}

  get size(): number {
    return this.entries.size;
  }

  /** The text in this dictionary's language: a known catalogue text, or a package whose parts are known; else unchanged. */
  text(value: string): string {
    const found = this.entries.get(value);
    if (found !== undefined) return found;
    if (!value.includes(PACKAGE_SEPARATOR)) return value;
    const parts = value.split(PACKAGE_SEPARATOR);
    return parts.some((part) => this.entries.has(part))
      ? parts.map((part) => this.entries.get(part) ?? part).join(PACKAGE_SEPARATOR)
      : value;
  }

  /**
   * The English texts of `shown`, a list of texts the app showed in this dictionary's language and sends back, such as
   * the tasks a pro ticked off on a plan visit (D132). Each is matched against `english`, the stored English texts, as
   * written or as translated; each English text matches once. Null when one of them matches none.
   */
  englishOf(shown: readonly string[], english: readonly string[]): string[] | null {
    const left = [...english];
    const out: string[] = [];
    for (const text of shown) {
      const at = left.findIndex((candidate) => candidate === text || this.text(candidate) === text);
      if (at < 0) return null;
      out.push(left[at] as string);
      left.splice(at, 1);
    }
    return out;
  }
}

/** One catalogue row as the dictionary reads it: its English texts and its translation into one language. */
export interface ContentRow {
  name: string | null;
  description: string | null;
  addon_name: string | null;
  tr: ContentTranslation | null;
}

const filled = (text: unknown): text is string => typeof text === 'string' && text.trim().length > 0;

/** The dictionary for one language from the catalogue's rows; the system texts first, so the team's own wording wins. */
export function buildDictionary(rows: ContentRow[], language: TranslatedLanguage): ContentDictionary {
  const entries = new Map<string, string>();
  const add = (english: string | null, translated: unknown) => {
    if (filled(english) && filled(translated)) entries.set(english.trim(), translated.trim());
  };
  for (const [english, translations] of Object.entries(SYSTEM_TEXTS)) add(english, translations[language]);
  for (const row of rows) {
    const tr = row.tr;
    if (!tr || typeof tr !== 'object') continue;
    add(row.name, tr.name);
    add(row.description, tr.description);
    add(row.addon_name, tr.addonName);
    if (tr.tasks && typeof tr.tasks === 'object') {
      for (const [english, translated] of Object.entries(tr.tasks)) add(english, translated);
    }
  }
  return new ContentDictionary(entries);
}

/** Every trade, service and plan translated into `language`, as one dictionary. English needs none. */
export async function loadContentDictionary(db: Queryable, language: Language): Promise<ContentDictionary> {
  if (language === SOURCE_LANGUAGE) return ContentDictionary.empty;
  const result = await db.query<ContentRow>(
    `SELECT name, NULL::text AS description, NULL::text AS addon_name, translations -> $1 AS tr, 1 AS ord, id::text AS id
       FROM categories WHERE translations ? $1
     UNION ALL
     SELECT name, description, NULL, translations -> $1, 2, id::text FROM services WHERE translations ? $1
     UNION ALL
     SELECT name, NULL, addon_name, translations -> $1, 3, id::text FROM plans WHERE translations ? $1
     ORDER BY ord, id`,
    [language],
  );
  return buildDictionary(result.rows, language);
}

/** Keys whose text is catalogue content wherever they appear in an answer of the API. */
const TEXT_KEYS = new Set([
  'serviceName',
  'planName',
  'categoryName',
  'tradeName',
  'addonName',
  'title',
  'label',
  'description',
  'service',
  'plan',
  'trade',
]);
/** Keys holding a list of catalogue texts. */
const LIST_KEYS = new Set(['tasks', 'tasksDone', 'tradeNames', 'serviceNames', 'trades']);
/** `name` is a trade's, service's or plan's only inside these; elsewhere it is a person's or a place's. */
const NAME_PARENTS = new Set([
  'categories',
  'category',
  'services',
  'service',
  'plans',
  'plan',
  'items',
  'trades',
  'pendingTrades',
  'trade',
  'addon',
  'rank',
]);
/** What people wrote themselves stays as written: saved addresses and chat messages are never looked at. */
const SKIP_KEYS = new Set(['addresses', 'messages']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function walk(value: unknown, key: string | null, dictionary: ContentDictionary): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      typeof item === 'string' ? (key !== null && LIST_KEYS.has(key) ? dictionary.text(item) : item) : walk(item, key, dictionary),
    );
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [field, inner] of Object.entries(value)) {
    if (SKIP_KEYS.has(field)) {
      out[field] = inner;
    } else if (typeof inner === 'string') {
      out[field] = TEXT_KEYS.has(field) || (field === 'name' && key !== null && NAME_PARENTS.has(key)) ? dictionary.text(inner) : inner;
    } else {
      out[field] = walk(inner, field, dictionary);
    }
  }
  return out;
}

/**
 * The answer with its catalogue texts in the dictionary's language (D131). Only the fields that hold catalogue content
 * are looked up, and only exact catalogue texts change, so names, addresses, notes and messages stay as written. A new
 * value is returned; the answer itself is not changed.
 */
export function localizeContent<T>(payload: T, dictionary: ContentDictionary): T {
  return dictionary.size === 0 ? payload : (walk(payload, null, dictionary) as T);
}

/** Whether an answer holds any field that can carry catalogue content, so a dictionary is only loaded when needed. */
export function hasContentFields(payload: unknown, key: string | null = null): boolean {
  if (Array.isArray(payload))
    return payload.some((item) => (typeof item === 'string' ? key !== null && LIST_KEYS.has(key) : hasContentFields(item, key)));
  if (!isPlainObject(payload)) return false;
  return Object.entries(payload).some(([field, inner]) => {
    if (SKIP_KEYS.has(field)) return false;
    if (typeof inner === 'string') return TEXT_KEYS.has(field) || (field === 'name' && key !== null && NAME_PARENTS.has(key));
    return hasContentFields(inner, field);
  });
}

// ---------- The team's input (Catalogue and Plans in the control panel) ----------

interface TranslationLimits {
  name: number;
  description?: number;
  addonName?: number;
  /** Most tasks and longest task, as for the English tasks. */
  tasks?: { max: number; length: number };
}

/** The JSON schema of `translations` in a request: German and Albanian, each with the fields this kind of row has. */
export function translationsSchema(limits: TranslationLimits) {
  const text = (maxLength: number) => ({ type: 'string', maxLength });
  const properties: Record<string, unknown> = { name: text(limits.name) };
  if (limits.description !== undefined) properties.description = text(limits.description);
  if (limits.addonName !== undefined) properties.addonName = text(limits.addonName);
  if (limits.tasks) {
    properties.tasks = {
      type: 'object',
      maxProperties: limits.tasks.max,
      propertyNames: { maxLength: limits.tasks.length },
      additionalProperties: text(limits.tasks.length),
    };
  }
  const one = { type: 'object', additionalProperties: false, properties };
  return { type: 'object', additionalProperties: false, properties: Object.fromEntries(TRANSLATED_LANGUAGES.map((code) => [code, one])) };
}

/**
 * Translations as stored: trimmed, without blank fields or languages, and with tasks only for the row's current English
 * tasks, so a removed task's translation does not linger.
 */
export function cleanTranslations(
  input: ContentTranslations | null | undefined,
  englishTasks: readonly string[] | null = null,
): ContentTranslations {
  const out: ContentTranslations = {};
  const current = englishTasks ? new Set(englishTasks) : null;
  for (const code of TRANSLATED_LANGUAGES) {
    const given = input?.[code];
    if (!given) continue;
    const clean: ContentTranslation = {};
    if (filled(given.name)) clean.name = given.name.trim();
    if (filled(given.description)) clean.description = given.description.trim();
    if (filled(given.addonName)) clean.addonName = given.addonName.trim();
    if (given.tasks) {
      const tasks = Object.entries(given.tasks)
        .map(([english, translated]) => [english.trim(), typeof translated === 'string' ? translated.trim() : ''] as const)
        .filter(([english, translated]) => english && translated && (!current || current.has(english)));
      if (tasks.length > 0) clean.tasks = Object.fromEntries(tasks);
    }
    if (Object.keys(clean).length > 0) out[code] = clean;
  }
  return out;
}
