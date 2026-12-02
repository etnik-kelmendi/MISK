/** Text message bodies. Kept short: one SMS segment holds 160 characters. */

export function formatSlot(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/** A local time of day, e.g. "10:35". */
export function formatTime(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

/** A local day, e.g. "Fri 6 Nov", for flexible jobs whose time is not fixed yet (D70). */
export function formatDay(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short' }).format(date);
}

const WINDOW_TEXT: Record<string, string> = { morning: 'morning', afternoon: 'afternoon', any: 'any time' };

/** When a booking happens, as messages say it: the day and window while a flexible job waits for its time (D70). */
export function bookingWhen(
  booking: { starts_at: Date; flexible_window?: string | null; time_confirmed_at?: Date | null },
  timezone: string,
): string {
  return booking.flexible_window && !booking.time_confirmed_at
    ? `${formatDay(booking.starts_at, timezone)} (${WINDOW_TEXT[booking.flexible_window] ?? booking.flexible_window})`
    : formatSlot(booking.starts_at, timezone);
}

export function formatEuro(cents: number): string {
  return `€${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** A reply in the support chat is shown this far in the text message; the rest is in the app (D115). */
const SUPPORT_REPLY_EXCERPT = 240;

/** The beginning of a text; never cuts a character such as an emoji in half. */
function excerpt(text: string, length: number): string {
  const characters = [...text];
  return characters.length <= length ? text : `${characters.slice(0, length - 1).join('')}…`;
}

export const messages = {
  // Choose time (D70).
  flexibleJobOffer: (service: string, day: string, window: string, earnCents: number) =>
    `MISK: new flexible job, ${service} on ${day} (${WINDOW_TEXT[window] ?? window}), you pick the time. You earn ${formatEuro(earnCents)}. Open the app within 15 minutes to accept.`,
  holdRenewFailed: (service: string, when: string) =>
    `MISK: your bank did not renew the payment reservation for ${service} on ${when}. Our team will contact you.`,
  timeHeld: (service: string, when: string, until: string) =>
    `MISK: ${service} on ${when} is free. We hold it for you until ${until}. Book it in the app.`,
  flexibleWhen: (day: string, window: string) => `${day} (${WINDOW_TEXT[window] ?? window})`,
  signInCode: (code: string) => `${code} is your MISK code. It works for 10 minutes. Never share it.`,
  jobOffer: (service: string, when: string, earnCents: number) =>
    `MISK: new job, ${service} on ${when}. You earn ${formatEuro(earnCents)}. Open the app within 15 minutes to accept.`,
  assignedByTeam: (service: string, when: string) =>
    `MISK: the team gave you a job, ${service} on ${when}. See the app for details.`,
  bookingConfirmed: (service: string, when: string) =>
    `MISK: your ${service} on ${when} is booked. We are finding your pro now.`,
  proAssigned: (service: string, when: string, proName: string) =>
    `MISK: ${proName} will do your ${service} on ${when}.`,
  proOnTheWay: (proName: string) => `MISK: ${proName} is on the way to you.`,
  bookingReminder: (service: string, when: string) =>
    `MISK: reminder, your ${service} is tomorrow, ${when}. Please make sure your pro can get in.`,
  ratingRequest: (proName: string) => `MISK: how did ${proName} do? Rate the job in the app; it takes 10 seconds.`,
  payoutSent: (amountCents: number, service: string, bankDay: string) =>
    `MISK: we sent you ${formatEuro(amountCents)} for ${service}. It reaches your bank with the payout on ${bankDay}.`,
  waitlistOpen: (postcode: string) => `MISK: good news, MISK now serves ${postcode}. Open the app to book a pro.`,
  lateCancelCharged: (service: string, priceCents: number) =>
    `MISK: your ${service} was cancelled less than 24 hours before, so ${formatEuro(priceCents)} was charged.`,
  lateCancelForPro: (service: string, earnCents: number) =>
    `MISK: the customer cancelled the ${service} job late. You still earn ${formatEuro(earnCents)}.`,
  jobCompleted: (service: string) =>
    `MISK: your ${service} is done. We charge your card in 24 hours. Something wrong? Report it in the app before then.`,
  extraRequested: (description: string, priceCents: number) =>
    `MISK: your pro asks to add "${description}" for ${formatEuro(priceCents)}. Approve or decline in the app.`,
  bookingCancelled: (service: string, when: string) =>
    `MISK: your ${service} on ${when} was cancelled. Any money held on your card is released.`,
  // The team's note goes to the customer only when the admin chose to send it (D63).
  bookingCancelledWithNote: (service: string, when: string, note: string) =>
    `MISK: your ${service} on ${when} was cancelled. Note from the MISK team: ${note} Any money held on your card is released.`,
  bookingCancelledForPro: (service: string, when: string) => `MISK: the ${service} job on ${when} was cancelled.`,
  bookingRescheduled: (service: string, when: string) => `MISK: your ${service} has moved to ${when}.`,
  jobRescheduled: (service: string, when: string) => `MISK: the ${service} job has moved to ${when}. See the app.`,
  bookingUnassigned: (service: string, when: string) =>
    `MISK: we have not found a pro for your ${service} on ${when} yet. Our team is on it and will contact you.`,
  applicationApproved: () => 'MISK: you are approved! Set up payouts in the app to start getting jobs.',
  // The pro's application, one message per change of its status (D93).
  applicationSent: () =>
    'MISK: we got your application. We check your documents and run the background check, usually within 48 hours. You get a message with each step.',
  applicationResumed: () => 'MISK: thanks, we got what we asked for. The review of your application carries on where it stopped.',
  applicationDocumentsChecked: () => 'MISK: your documents are checked. Next is the background check.',
  applicationBackgroundDone: () => 'MISK: your background check is back. The MISK team now decides on your application.',
  applicationRejected: (reapplyOn: string) =>
    `MISK: we could not approve your application this time. See the app for the reason. You can apply again from ${reapplyOn}.`,
  backgroundConsentReminder: () => 'MISK: please agree to the background check in the app, so we can finish your application.',
  // The Users page (D65): one account, whether customer, pro or both.
  fromTeam: (text: string) => `MISK team: ${text}`,
  // A reply in the support chat (D115): its beginning, or as much as a text holds (`full`) to someone who cannot open the app.
  supportReply: (text: string, full: boolean) => `MISK: our support team replied: ${full ? text : excerpt(text, SUPPORT_REPLY_EXCERPT)}`,
  supportFile: () => 'MISK: our support team sent you a file. Open the app to see it.',
  // What the team did about a reported issue (D126), told to the person who reported it; each app words it in its own
  // language in the conversation, this is the text and push.
  issueRefunded: (number: string, amountCents: number, charged: boolean) =>
    charged
      ? `MISK: we refunded ${formatEuro(amountCents)} for ${number}. It reaches your card in a few days.`
      : `MISK: we refunded ${formatEuro(amountCents)} for ${number}: that much less is taken from your card.`,
  issueRevisit: (number: string, when: string) => `MISK: a free revisit for ${number} is arranged on ${when}. See the app.`,
  issueResolved: (number: string) => `MISK: we marked the issue with ${number} as resolved. Reply in the app if something is still wrong.`,
  issueReopened: (number: string) => `MISK: we reopened the issue with ${number} and are looking into it again.`,
  revisitForPro: (service: string, address: string, when: string) =>
    `MISK: please go back to the ${service} job at ${address} on ${when} to put it right. The customer is not charged again.`,
  // Notices about the account itself (suspended, active again, closed) are in account-notices.ts (D87).
  planEndedByTeam: (plan: string) => `MISK: the ${plan} plan has ended. Its visits are taken off your week.`,
  accountSuspended: () => 'MISK: your pro account is suspended, so you get no new jobs. Please contact the MISK team.',
  accountReinstated: () => 'MISK: your pro account is active again. New jobs will reach you as before.',
  reinstatedNeedsDocuments: () =>
    'MISK: your pro account is no longer suspended. A document ran out meanwhile: upload the new one in the app to get jobs again.',
  infoRequested: (message: string) => `MISK: we need more for your application: ${message} Please update it in the app.`,
  documentRejected: (document: string, note: string) => `MISK: please upload a new copy of your ${document}. ${note}`,
  documentReminder: (document: string) => `MISK: please upload your ${document} in the app, so you keep getting jobs.`,
  documentsExpired: (documents: string) =>
    `MISK: your ${documents} ran out, so you get no new jobs for now. Upload the new one in the app and we check it quickly.`,
  backToActive: () => 'MISK: your documents are checked. You get new jobs again.',
  jobsPaused: () => 'MISK: the team has paused new jobs for you for now. Your booked jobs stay. We will contact you.',
  jobsResumed: () => 'MISK: new jobs are switched on again for you.',
  coachingCall: (when: string) => `MISK: we booked a short call with you on ${when} to help with your jobs. We will phone you then.`,
  setOfflineAfterMissedOffers: (missed: number) =>
    `MISK: you missed ${missed} job offers in a row, so you are now offline and get no new offers. Go online in the app when you are ready.`,
  proCancelledJob: (service: string, when: string, proName: string) =>
    `MISK: ${proName} can no longer do your ${service} on ${when}. We are finding you another pro now; you do not need to do anything.`,
  proWaitingAtDoor: (proName: string, service: string, address: string) =>
    `MISK: ${proName} is at ${address} for your ${service} but cannot get in. Please reply in the chat in the MISK app.`,
  proReplaced: (service: string, when: string) =>
    `MISK: your pro can no longer do your ${service} on ${when}. We are finding you another pro now.`,
  planProReplaced: (plan: string, proName: string) => `MISK: ${proName} is your new regular pro for ${plan}.`,
  planProMissing: (plan: string) => `MISK: your regular pro for ${plan} has changed. We are finding a new one and will contact you.`,
  newRegularCustomer: (plan: string) => `MISK: you are the new regular pro for a ${plan} customer. See My week.`,
  // Moving one plan visit within its week (D77).
  visitMoveRequested: (customer: string, plan: string, from: string, to: string) =>
    `MISK: ${customer} asks to move the ${plan} visit from ${from} to ${to}. Accept or decline in the app.`,
  visitMoveAccepted: (pro: string, plan: string, to: string) => `MISK: ${pro} confirmed. Your ${plan} visit moves to ${to}.`,
  visitMoveDeclined: (pro: string, plan: string, to: string, from: string) =>
    `MISK: ${pro} cannot come on ${to}. Your ${plan} visit stays at ${from}.`,
  visitMoveExpired: (pro: string, plan: string, from: string) =>
    `MISK: ${pro} did not confirm the new time in time. Your ${plan} visit stays at ${from}.`,
  visitMoveWithdrawn: (customer: string, plan: string, from: string) =>
    `MISK: ${customer} withdrew the request to move the ${plan} visit. It stays at ${from}.`,
  // A plan visit on the pro's day off or holiday (D99): moved by the pro, or done by a stand-in.
  visitMovedByPro: (pro: string, plan: string, from: string, to: string) =>
    `MISK: ${pro} is off on ${from}. Your ${plan} visit moves to ${to}, at the same time. Need another day? Move it in the app.`,
  visitStandIn: (pro: string, standIn: string, plan: string, when: string) =>
    `MISK: ${pro} is off on ${when}. ${standIn}, a verified MISK pro, does your ${plan} visit then. ${pro} is back for the next one.`,
  standInFound: (standIn: string, plan: string, when: string) =>
    `MISK: ${standIn} stands in for you at the ${plan} visit on ${when}. You are not expected then.`,
  standInVisit: (plan: string, when: string, address: string) =>
    `MISK: you have a new ${plan} plan visit on ${when} at ${address}, standing in for another pro. See My week.`,
  // Skipping one plan visit (D90): the pro is not expected then, and is told when the customer wants it back.
  visitSkipped: (customer: string, plan: string, when: string) =>
    `MISK: ${customer} skipped the ${plan} visit on ${when}. You are not expected then.`,
  visitUnskipped: (customer: string, plan: string, when: string) =>
    `MISK: ${customer} wants the ${plan} visit on ${when} after all. It is back in your plan.`,
  // Pausing a plan (D78).
  planPaused: (plan: string, from: string, to: string, creditCents: number) =>
    creditCents > 0
      ? `MISK: your ${plan} is paused from ${from} to ${to}. ${formatEuro(creditCents)} is credited to your next bill.`
      : `MISK: your ${plan} is paused from ${from} to ${to}. No visits fall in this time, so nothing is credited.`,
  planPausedForPro: (customer: string, plan: string, from: string, to: string, visits: string[]) =>
    visits.length > 0
      ? `MISK: ${customer} paused the ${plan} plan from ${from} to ${to}. These visits are called off: ${visits.join('; ')}.`
      : `MISK: ${customer} paused the ${plan} plan from ${from} to ${to}. No visits are planned for you in this time.`,
  planPauseCalledOff: (plan: string, reversedCents: number, notBack: string[]) =>
    [
      `MISK: the pause of your ${plan} is called off.`,
      notBack.length === 0
        ? 'All visits take place as planned.'
        : `Your pro is not free on ${notBack.join('; ')}, so ${notBack.length === 1 ? 'this visit stays' : 'these visits stay'} cancelled and credited.`,
      reversedCents > 0 ? `${formatEuro(reversedCents)} of the credit is taken back for the visits that take place.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  planPauseCalledOffForPro: (customer: string, plan: string, visits: string[]) =>
    `MISK: ${customer} called off the pause of the ${plan} plan. These visits are back: ${visits.join('; ')}.`,
  // The first month of a plan billed from its first visit day (D91) was not paid: its visits wait for the payment.
  planFirstPaymentFailed: (plan: string) =>
    `MISK: the first monthly payment for your ${plan} has not gone through, so your visits are on hold until it does. Please check your card in the app.`,
  // The Job page keeps its promises (D94).
  proRunningLate: (proName: string, minutes: number, arrival: string) =>
    `MISK: sorry, ${proName} is running about ${minutes} minutes late and now expects to arrive at ${arrival}. Follow them live in the app.`,
  supportAlert: (number: string, reason: string, address: string, urgent: boolean) =>
    `${urgent ? 'URGENT ' : ''}MISK support: the pro on ${number} at ${address} reports "${reason}". ${
      urgent ? 'Call the pro now.' : 'See Bookings, Needs action.'
    }`,
  noShowCustomer: (service: string, when: string, chargedCents: number) =>
    `MISK: your pro waited for you for your ${service} on ${when} but could not get in, so the job is cancelled. A call-out fee of ${formatEuro(chargedCents)} is charged and the rest of the held money released.`,
  noShowPro: (service: string, earnCents: number) =>
    `MISK: the ${service} job is closed as a customer no-show. You get ${formatEuro(earnCents)} with your next payout.`,
  waitingCharged: (service: string, minutes: number, cents: number) =>
    `MISK: your pro waited ${minutes} minutes to get in for your ${service}. As your booking terms say, this waiting time (${formatEuro(cents)}) is added to the job.`,
};
