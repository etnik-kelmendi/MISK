import { creditToUse } from './ReviewPayStep';

/** D140: Review & pay works out the credit a booking uses the same way the server does. */
describe('creditToUse', () => {
  const job = { jobCents: 4550, feeCents: 290 };

  it('uses all the credit when the job price can take it', () => {
    expect(creditToUse({ ...job, balanceCents: 1000, promoCents: 0 })).toBe(1000);
  });

  it('never takes more than the job price left after a promo code; the service fee is always paid', () => {
    expect(creditToUse({ ...job, balanceCents: 5000, promoCents: 455 })).toBe(4550 - 455);
  });

  it('leaves at least €0.50 to pay when there is no service fee', () => {
    expect(creditToUse({ jobCents: 4550, feeCents: 0, balanceCents: 5000, promoCents: 0 })).toBe(4500);
  });

  it('is nothing without credit, or when a promo code already took the whole job', () => {
    expect(creditToUse({ ...job, balanceCents: 0, promoCents: 0 })).toBe(0);
    expect(creditToUse({ ...job, balanceCents: 1000, promoCents: 4550 })).toBe(0);
  });
});
