import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CONTENT_LANGUAGES, type ContentLanguage, type ContentTranslation, type ContentTranslations } from '../../api/types';
import { ErrorText } from '../../components/ErrorText';
import { useAction } from '../../lib/useAction';

/**
 * German and Albanian for what the team writes in English (D131): a trade's name, a service's name, description and
 * tasks, a plan's name, tasks and extra. The apps show them in the language they are in; anything left empty shows the
 * English text.
 */

interface TextField {
  english: string;
  maxLength: number;
}

/** The English fields a trade, service or plan has, which can be translated. */
export interface TranslatableFields {
  name: TextField;
  description?: TextField;
  addonName?: TextField;
  tasks?: { english: string[]; maxLength: number };
}

type SingleField = 'name' | 'description' | 'addonName';
const SINGLE_FIELDS: SingleField[] = ['name', 'description', 'addonName'];

const filled = (text: string | undefined): text is string => typeof text === 'string' && text.trim() !== '';

/** How much of one language is translated: filled fields of those with an English text. */
export function translationProgress(fields: TranslatableFields, value: ContentTranslation | undefined): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const field of SINGLE_FIELDS) {
    const english = fields[field]?.english.trim();
    if (!english) continue;
    total += 1;
    if (filled(value?.[field])) done += 1;
  }
  for (const task of fields.tasks?.english ?? []) {
    total += 1;
    if (filled(value?.tasks?.[task])) done += 1;
  }
  return { done, total };
}

/** Translations as the API keeps them: trimmed, without blank fields, and tasks only for the current English tasks. */
export function cleanContentTranslations(value: ContentTranslations, tasks?: string[]): ContentTranslations {
  const out: ContentTranslations = {};
  for (const code of CONTENT_LANGUAGES) {
    const given = value[code];
    if (!given) continue;
    const clean: ContentTranslation = {};
    for (const field of SINGLE_FIELDS) {
      const text = given[field];
      if (filled(text)) clean[field] = text.trim();
    }
    const kept = Object.entries(given.tasks ?? {}).filter(([english, text]) => filled(text) && (!tasks || tasks.includes(english)));
    if (kept.length > 0) clean.tasks = Object.fromEntries(kept.map(([english, text]) => [english, text.trim()]));
    if (Object.keys(clean).length > 0) out[code] = clean;
  }
  return out;
}

/** The German and Albanian fields of one trade, service or plan, each with its English text as the placeholder. */
export function TranslationFields({
  fields,
  value,
  onChange,
}: {
  fields: TranslatableFields;
  value: ContentTranslations;
  onChange: (next: ContentTranslations) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const change = (code: ContentLanguage, next: ContentTranslation) => onChange({ ...value, [code]: next });
  const fieldLabel: Record<SingleField, string> = {
    name: t('admin.translations.name'),
    description: t('admin.translations.description'),
    addonName: t('admin.translations.addonName'),
  };
  return (
    <div className="translation-grid">
      {CONTENT_LANGUAGES.map((code) => {
        const current = value[code] ?? {};
        return (
          <fieldset key={code} className="stack tight">
            <legend className="b" lang={code}>
              {t(`language.names.${code}`)}
            </legend>
            {SINGLE_FIELDS.map((field) => {
              const english = fields[field];
              if (!english) return null;
              const inputId = `${id}-${code}-${field}`;
              return (
                <div key={field} className="af">
                  <label htmlFor={inputId}>{fieldLabel[field]}</label>
                  <input
                    id={inputId}
                    lang={code}
                    maxLength={english.maxLength}
                    placeholder={english.english}
                    value={current[field] ?? ''}
                    onChange={(event) => change(code, { ...current, [field]: event.target.value })}
                  />
                </div>
              );
            })}
            {fields.tasks && fields.tasks.english.length > 0 && (
              <fieldset className="stack tight">
                <legend className="small">{t('admin.translations.tasks')}</legend>
                {fields.tasks.english.map((task, index) => {
                  const inputId = `${id}-${code}-task-${index}`;
                  return (
                    <div key={task} className="af">
                      <label htmlFor={inputId} className="small muted" lang="en">
                        {task}
                      </label>
                      <input
                        id={inputId}
                        lang={code}
                        maxLength={fields.tasks?.maxLength}
                        placeholder={task}
                        value={current.tasks?.[task] ?? ''}
                        onChange={(event) => change(code, { ...current, tasks: { ...current.tasks, [task]: event.target.value } })}
                      />
                    </div>
                  );
                })}
              </fieldset>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

/** "German 2/3 · Albanian 0/3": how far each language is translated. */
export function TranslationSummary({ fields, value }: { fields: TranslatableFields; value: ContentTranslations | undefined }) {
  const { t } = useTranslation();
  return (
    <>
      {CONTENT_LANGUAGES.map((code) => {
        const { done, total } = translationProgress(fields, value?.[code]);
        return t('admin.translations.progress', { language: t(`language.names.${code}`), done, total });
      }).join(' · ')}
    </>
  );
}

/**
 * "Translations" for a trade or service in the Catalogue: folded under the English texts, opened to edit both languages
 * and saved on their own, so prices, tasks and visibility keep their own saving.
 */
export function TranslationEditor({
  fields,
  value,
  label,
  onSave,
  onSaved,
}: {
  fields: TranslatableFields;
  value: ContentTranslations | undefined;
  /** What is translated, e.g. "Translations of Lawn mowing", for screen readers. */
  label: string;
  onSave: (translations: ContentTranslations) => Promise<unknown>;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const action = useAction();
  const [editing, setEditing] = useState<ContentTranslations | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const result = await action.run(() => onSave(cleanContentTranslations(editing, fields.tasks?.english)).then(() => true));
    if (result) {
      setEditing(null);
      setSaved(true);
      onSaved();
    }
  }

  if (!editing) {
    return (
      <div className="small muted">
        <span>
          {t('admin.translations.title')}: <TranslationSummary fields={fields} value={value} />
        </span>{' '}
        <button
          type="button"
          className="link"
          aria-label={label}
          onClick={() => {
            setSaved(false);
            setEditing(value ?? {});
          }}
        >
          {t('common.edit')}
        </button>
        {saved && (
          <span className="small ok block" role="status">
            {t('admin.translations.saved')}
          </span>
        )}
      </div>
    );
  }
  return (
    <form className="stack translation-form" onSubmit={save} noValidate aria-label={label}>
      <p className="tiny muted">{t('admin.translations.hint')}</p>
      <TranslationFields fields={fields} value={editing} onChange={setEditing} />
      <ErrorText error={action.error} />
      <div className="row gap8">
        <button type="button" className="abtn ghost" onClick={() => setEditing(null)}>
          {t('admin.catalogue.cancel')}
        </button>
        <button type="submit" className="abtn" disabled={action.busy}>
          {t('admin.translations.save')}
        </button>
      </div>
    </form>
  );
}
