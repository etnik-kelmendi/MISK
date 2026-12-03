import type { SupportContact } from '../config.js';
import { contactText, emailChangedText, emailStartedText, endedWorkText, type Message, messages, phoneChangeText } from './messages.js';

/**
 * What MISK tells a person about their own account (D87): suspended, active again, closed, and changes to
 * their phone number. Each notice has a short text (SMS, push, the inbox in the app) and a longer email.
 * A suspended person cannot open the app, so these go out by text AND email wherever possible.
 *
 * The short text is a Message (D132): the inbox and push show it in the person's language, text messages stay in
 * English, as do the emails (D110).
 */
export interface Notice {
  text: Message;
  email: { subject: string; text: string };
}

/** What a suspension or closing ended: counted after the bookings and plans were cancelled. */
export interface EndedWork {
  /** Upcoming bookings the person made as a customer, now cancelled. */
  bookings: number;
  /** Monthly plans the person had as a customer, now ended. */
  plans: number;
  /** For a pro: whether their upcoming jobs and regular customers were handed to other pros. */
  proWorkHandedOver: boolean;
}

/** "help@misk.app or +4930123456", or null when the team set no contact. */
export function supportLine(support: SupportContact): string | null {
  const ways = [support.email, support.phone].filter((way): way is string => Boolean(way));
  return ways.length ? ways.join(' or ') : null;
}

const contactSentence = (support: SupportContact) => contactText('en', support.email, support.phone);

function greeting(firstName: string | null): string {
  return `Hello ${firstName?.trim() || 'there'},`;
}

function email(subject: string, firstName: string | null, paragraphs: (string | null)[]): Notice['email'] {
  return {
    subject,
    text: [greeting(firstName), ...paragraphs.filter((p): p is string => Boolean(p)), 'The MISK team'].join('\n\n'),
  };
}

export function suspendedNotice(input: { firstName: string | null; work: EndedWork | null; note: string | null; support: SupportContact }): Notice {
  const work = input.work ? endedWorkText('en', input.work.bookings, input.work.plans, input.work.proWorkHandedOver) : null;
  const note = input.note ? `Message from the MISK team: ${input.note}` : null;
  const contact = contactSentence(input.support);
  return {
    text: messages.accountNoticeSuspended(
      input.work?.bookings ?? 0,
      input.work?.plans ?? 0,
      input.work?.proWorkHandedOver ?? false,
      input.note,
      input.support.email,
      input.support.phone,
    ),
    email: email('Your MISK account is suspended', input.firstName, [
      'The MISK team has suspended your account. While it is suspended you cannot sign in to the MISK app.',
      work,
      note,
      `${contact} We will tell you as soon as your account is active again.`,
    ]),
  };
}

export function reinstatedNotice(input: { firstName: string | null; support: SupportContact }): Notice {
  return {
    text: messages.accountNoticeReinstated(),
    email: email('Your MISK account is active again', input.firstName, [
      'Good news: your MISK account is active again. You can sign in to the MISK app as before.',
      'Bookings and plans that were cancelled while it was suspended stay cancelled; you can book again at any time.',
      contactSentence(input.support),
    ]),
  };
}

export function closedNotice(input: { firstName: string | null; support: SupportContact }): Notice {
  return {
    text: messages.accountNoticeClosed(input.support.email, input.support.phone),
    email: email('Your MISK account has been closed', input.firstName, [
      'The MISK team has closed your MISK account. You can no longer sign in with it, and your name, phone number and email address are removed from it.',
      'Upcoming bookings and plans are cancelled, and any money held on your card is released. Past bookings and payments are kept for our records, as the law requires.',
      contactSentence(input.support),
    ]),
  };
}

/** The last digits only, so a notice never spells out a whole number. */
export function maskPhone(phone: string): string {
  return `…${phone.slice(-4)}`;
}

export type PhoneChange = 'phone_added' | 'phone_changed' | 'phone_removed';

/** Sent by email (and to the inbox) when the phone number of an account changes, so a stranger's change is noticed. */
export function phoneChangedNotice(input: { change: PhoneChange; phone: string | null; firstName: string | null; support: SupportContact }): Notice {
  const line = supportLine(input.support);
  const notMe = `If this was not you, contact the MISK team${line ? ` at ${line}` : ''} at once.`;
  const masked = input.phone ? maskPhone(input.phone) : '';
  return {
    text: messages.accountNoticePhone(input.change, masked, input.support.email, input.support.phone),
    email: email('The phone number of your MISK account', input.firstName, [phoneChangeText(input.change, masked), notMe]),
  };
}

/** "j***@example.com": the first character and the domain, so a notice never spells out a whole address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.charAt(0)}***${email.slice(at)}`;
}

function notMeSentence(support: SupportContact): string {
  const line = supportLine(support);
  return `If this wasn't you, contact support${line ? ` at ${line}` : ''} at once.`;
}

/**
 * Sent to the account's current email (or by text when it has none) as soon as someone asks to change the
 * email, before it applies (D97), so a stranger with a borrowed session is noticed in time.
 */
export function emailChangeStartedNotice(input: { newEmail: string; hadEmail: boolean; firstName: string | null; support: SupportContact }): Notice {
  const masked = maskEmail(input.newEmail);
  return {
    text: messages.accountNoticeEmailStarted(input.hadEmail, masked, input.support.email, input.support.phone),
    email: email('Your MISK email is being changed', input.firstName, [emailStartedText(input.hadEmail, masked), notMeSentence(input.support)]),
  };
}

/** Sent to the old address (or by text) once the new email is confirmed and applies (D97). */
export function emailChangedNotice(input: { newEmail: string; hadEmail: boolean; firstName: string | null; support: SupportContact }): Notice {
  const masked = maskEmail(input.newEmail);
  return {
    text: messages.accountNoticeEmailChanged(input.hadEmail, masked, input.support.email, input.support.phone),
    email: email('The email of your MISK account changed', input.firstName, [emailChangedText(input.hadEmail, masked), notMeSentence(input.support)]),
  };
}

/** The goodbye when a person deletes their own account (D97), sent while the phone and email are still there. */
export function selfClosedNotice(input: { firstName: string | null; support: SupportContact }): Notice {
  return {
    text: messages.accountNoticeSelfClosed(input.support.email, input.support.phone),
    email: email('Your MISK account is deleted', input.firstName, [
      'Your MISK account is deleted, as you asked. You can no longer log in with it. Your profile, saved addresses and payment methods are removed.',
      'Upcoming bookings are cancelled, and any money held on your card is released. Receipts are kept for 7 years because the law requires it, without your name or contact details.',
      'You are welcome to sign up again at any time with the same phone number or email.',
      contactSentence(input.support),
    ]),
  };
}
