import type { FastifyRequest } from 'fastify';
import type { Queryable } from '../db.js';

/**
 * The languages the app has texts for: English, German and Albanian (D110). A language is added here together
 * with its translation file in the web app, never before (D92).
 */
export const LANGUAGES = ['en', 'de', 'sq'] as const;
export type Language = (typeof LANGUAGES)[number];
/** The language every text is written in first, and the one shown when a translation is missing. */
export const SOURCE_LANGUAGE = 'en' satisfies Language;
/** The languages content is translated into; English is the text itself. */
export type TranslatedLanguage = Exclude<Language, 'en'>;
export const TRANSLATED_LANGUAGES = LANGUAGES.filter((code): code is TranslatedLanguage => code !== SOURCE_LANGUAGE);

export const isLanguage = (code: unknown): code is Language => typeof code === 'string' && (LANGUAGES as readonly string[]).includes(code);

/** Longest Accept-Language header read; anything longer is not from the app and is cut, not parsed in full. */
const MAX_HEADER_LENGTH = 200;

/**
 * The language a request asks for (D131): the app sends the language it is shown in as Accept-Language. The first
 * supported language with the highest weight wins ("de-DE" counts as "de"); without one, English.
 */
export function languageOf(header: string | string[] | undefined): Language {
  const value = (Array.isArray(header) ? header[0] : header)?.slice(0, MAX_HEADER_LENGTH);
  if (!value) return SOURCE_LANGUAGE;
  let best: { code: Language; weight: number } | null = null;
  for (const part of value.split(',')) {
    const [tag = '', ...params] = part.trim().split(';');
    const code = tag.trim().toLowerCase().split('-')[0];
    if (!isLanguage(code)) continue;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    if (!Number.isFinite(weight) || weight <= 0) continue;
    if (!best || weight > best.weight) best = { code, weight };
  }
  return best?.code ?? SOURCE_LANGUAGE;
}

/** The language of the request's Accept-Language header. */
export const requestLanguage = (request: Pick<FastifyRequest, 'headers'>): Language => languageOf(request.headers['accept-language']);

/** The language a person chose for their account (D110), for what reaches them outside a request, such as push. */
export async function accountLanguage(db: Queryable, userId: string): Promise<Language> {
  const result = await db.query<{ language: string }>('SELECT language FROM users WHERE id = $1', [userId]);
  const code = result.rows[0]?.language;
  return isLanguage(code) ? code : SOURCE_LANGUAGE;
}
