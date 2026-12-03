import { cleanContentTranslations, translationProgress, type TranslatableFields } from './ContentTranslations';

/** D131: what the team writes in German and Albanian for a trade, service or plan. */

const fields: TranslatableFields = {
  name: { english: 'Lawn mowing', maxLength: 80 },
  description: { english: 'Mow and edge', maxLength: 300 },
  tasks: { english: ['Mow the lawn', 'Edge the borders'], maxLength: 80 },
};

describe('content translations in the control panel', () => {
  it('counts the translated fields of each language, of those that have an English text', () => {
    expect(translationProgress(fields, undefined)).toEqual({ done: 0, total: 4 });
    expect(
      translationProgress(fields, { name: 'Rasenmähen', description: ' ', tasks: { 'Mow the lawn': 'Rasen mähen', Gone: 'Weg' } }),
    ).toEqual({
      done: 2,
      total: 4,
    });
    expect(translationProgress({ name: { english: '', maxLength: 80 } }, { name: 'x' })).toEqual({ done: 0, total: 0 });
  });

  it('sends trimmed translations without blank fields, and tasks only for the English tasks there are', () => {
    expect(
      cleanContentTranslations(
        {
          de: { name: ' Rasenmähen ', description: '', tasks: { 'Mow the lawn': ' Rasen mähen', Gone: 'Weg', 'Edge the borders': '  ' } },
          sq: { name: '   ' },
        },
        ['Mow the lawn', 'Edge the borders'],
      ),
    ).toEqual({ de: { name: 'Rasenmähen', tasks: { 'Mow the lawn': 'Rasen mähen' } } });
  });
});
