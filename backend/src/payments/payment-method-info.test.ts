import type Stripe from 'stripe';
import { paymentMethodInfo, subscriptionMethodInfo } from './stripe-gateway.js';

/** A payment method as Stripe returns it, with only the fields these functions read. */
const method = (fields: Record<string, unknown>) => ({ object: 'payment_method', id: 'pm_1', ...fields }) as unknown as Stripe.PaymentMethod;
const visa = method({ type: 'card', card: { brand: 'visa', last4: '4242', wallet: null } });
const applePay = method({ type: 'card', card: { brand: 'mastercard', last4: '4444', wallet: { type: 'apple_pay' } } });
const link = method({ type: 'link', link: { email: 'anna@example.com' } });
const sepa = method({ type: 'sepa_debit', sepa_debit: { last4: '3000' } });

describe('naming a saved payment method (D168)', () => {
  it('names a card by brand and last four, with its wallet', () => {
    expect(paymentMethodInfo(visa)).toEqual({ brand: 'visa', last4: '4242', wallet: null });
    expect(paymentMethodInfo(applePay)).toEqual({ brand: 'mastercard', last4: '4444', wallet: 'apple_pay' });
  });

  it('names a method without a card by its type, with the account last four where it has one', () => {
    expect(paymentMethodInfo(link)).toEqual({ brand: 'link', last4: null, wallet: null });
    expect(paymentMethodInfo(sepa)).toEqual({ brand: 'sepa_debit', last4: '3000', wallet: null });
    expect(paymentMethodInfo(method({ type: 'paypal', paypal: {} }))).toEqual({ brand: 'paypal', last4: null, wallet: null });
  });

  it('has nothing to name without a method, or with an id only', () => {
    expect(paymentMethodInfo(null)).toBeNull();
    expect(paymentMethodInfo(undefined)).toBeNull();
    expect(paymentMethodInfo('pm_1')).toBeNull();
  });
});

describe("a plan's payment method (D168)", () => {
  const plan = (fields: Record<string, unknown>) =>
    ({ object: 'subscription', default_payment_method: null, pending_setup_intent: null, customer: 'cus_1', ...fields }) as unknown as Stripe.Subscription;

  it("uses the plan's own method first", () => {
    expect(
      subscriptionMethodInfo(plan({ default_payment_method: visa, customer: { id: 'cus_1', invoice_settings: { default_payment_method: sepa } } })),
    ).toEqual({ brand: 'visa', last4: '4242', wallet: null });
  });

  it('uses the method being set up while the card set-up is open', () => {
    expect(subscriptionMethodInfo(plan({ pending_setup_intent: { object: 'setup_intent', payment_method: applePay } }))).toEqual({
      brand: 'mastercard',
      last4: '4444',
      wallet: 'apple_pay',
    });
  });

  it("falls back to what the customer's invoices are billed to", () => {
    expect(subscriptionMethodInfo(plan({ customer: { id: 'cus_1', invoice_settings: { default_payment_method: link } } }))).toEqual({
      brand: 'link',
      last4: null,
      wallet: null,
    });
  });

  it('has nothing when no method is anywhere, or the customer is deleted', () => {
    expect(subscriptionMethodInfo(plan({}))).toBeNull();
    expect(subscriptionMethodInfo(plan({ customer: { id: 'cus_1', deleted: true } }))).toBeNull();
    expect(subscriptionMethodInfo(plan({ customer: { id: 'cus_1', invoice_settings: { default_payment_method: 'pm_only_id' } } }))).toBeNull();
  });
});
