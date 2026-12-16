import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Pool } from 'pg';
import { adminAccountRoutes } from './auth/admin-accounts.js';
import { adminRequestRoutes } from './auth/admin-requests.js';
import { teamInviteRoutes } from './auth/team-invites.js';
import { usersAdminRoutes } from './users/admin-routes.js';
import { emailAccountRoutes } from './auth/email-accounts.js';
import { emailChangeRoutes } from './auth/email-change.js';
import { accountDeletionRoutes } from './users/account-deletion.js';
import { createGuards } from './auth/guard.js';
import type { CodeDelivery } from './auth/phone-sign-in.js';
import { authRoutes } from './auth/routes.js';
import { socialSignInRoutes } from './auth/social-sign-in.js';
import { createKeyStore, fetchPublishedKeys, type KeyFetcher } from './auth/social-tokens.js';
import { adminListRoutes } from './bookings/admin-list.js';
import { adminProRoutes } from './pros/admin-routes.js';
import { settingsRoutes } from './settings/routes.js';
import { savedViewRoutes } from './settings/saved-views.js';
import { adminBookingRoutes } from './bookings/admin-routes.js';
import { adminDiscountRoutes } from './bookings/discount-routes.js';
import { overviewRoutes } from './bookings/overview.js';
import { reportRoutes } from './bookings/reports.js';
import { invoiceRoutes } from './bookings/invoices.js';
import { inboxRoutes } from './notifications/inbox.js';
import { customerBookingRoutes } from './bookings/customer-routes.js';
import { conversationRoutes } from './bookings/conversation-routes.js';
import { favouriteRoutes } from './bookings/favourite-routes.js';
import { addressRoutes } from './customers/addresses.js';
import { homeRoutes } from './customers/home.js';
import { profileRoutes } from './customers/profile.js';
import { notificationPreferenceRoutes } from './notifications/preferences.js';
import { cardRoutes } from './payments/cards.js';
import { timeWaitlistRoutes } from './bookings/time-waitlist.js';
import { proJobRoutes } from './bookings/pro-routes.js';
import { proJobActionRoutes } from './bookings/pro-job-actions.js';
import { catalogueRoutes } from './catalogue/routes.js';
import type { Config } from './config.js';
import type { AppContext } from './context.js';
import { ApiError } from './errors.js';
import { hasContentFields, loadContentDictionary, localizeContent } from './i18n/content.js';
import { requestLanguage, SOURCE_LANGUAGE } from './i18n/language.js';
import type { EmailSender } from './notifications/email.js';
import { messages } from './notifications/messages.js';
import type { SmsSender } from './notifications/sms.js';
import type { PaymentGateway } from './payments/gateway.js';
import { paymentRoutes, WEBHOOK_PATH } from './payments/routes.js';
import { planRoutes } from './plans/routes.js';
import { giftCardRoutes } from './promo/gift-card-purchases.js';
import { promoCodeRoutes } from './promo/promo-codes.js';
import { referralRoutes } from './referrals/referrals.js';
import { proRoutes } from './pros/routes.js';
import { dayOffVisitRoutes } from './pros/day-off-visits.js';
import { earningsRoutes } from './pros/earnings.js';
import { bankAccountRoutes } from './pros/bank-account.js';
import { profilePagesRoutes } from './pros/profile-pages.js';
import { tradeReviewRoutes } from './pros/trade-review.js';
import { dataExportRoutes } from './users/data-export.js';
import { workingHoursRoutes } from './pros/working-hours.js';
import { planChatRoutes } from './subscriptions/chat.js';
import { subscriptionRoutes } from './subscriptions/routes.js';
import { createDiskStorage, MAX_UPLOAD_BYTES, type FileStorage } from './uploads/storage.js';
import { supportAdminRoutes } from './support/admin-routes.js';
import { supportCustomerRoutes } from './support/customer-routes.js';
import { supportIssueRoutes } from './support/issue-routes.js';
import { uploadRoutes } from './uploads/uploads.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** The control panel's API: /admin and everything under it. */
const ADMIN_PATH = /^\/admin(?:[/?]|$)/;

export interface AppDependencies {
  config: Config;
  pool: Pool;
  gateway: PaymentGateway;
  sms: SmsSender | null;
  email?: EmailSender | null;
  storage?: FileStorage;
  logger?: FastifyServerOptions['logger'];
  /** Reads Google's and Apple's signing keys; tests give their own (D147). */
  socialKeyFetcher?: KeyFetcher;
}

/** The name of the first field a request failed validation on, from Fastify's (Ajv's) error list. */
export function validationField(validation: unknown): string | null {
  const first = Array.isArray(validation) ? (validation[0] as { instancePath?: string; params?: { missingProperty?: string } }) : null;
  if (!first) {
    return null;
  }
  const name = first.params?.missingProperty ?? first.instancePath?.split('/').find(Boolean) ?? null;
  return name && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(name) ? name : null;
}

export async function buildApp({
  config,
  pool,
  gateway,
  sms,
  email = null,
  storage,
  logger = false,
  socialKeyFetcher = fetchPublishedKeys,
}: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 16 * 1024,
    // Reject malformed input instead of silently converting it or dropping unknown fields.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  // Sign-in codes go out at once rather than through the outbox: the person is waiting for them.
  const deliverCode: CodeDelivery = async (phone, code) => {
    if (sms) {
      try {
        // Sent before the person is known, so in English like every text message (D110).
        await sms(phone, messages.signInCode(code).text());
      } catch (error) {
        app.log.error({ event: 'sign_in_code_not_sent', err: error });
        throw new ApiError(502, 'sms_unavailable');
      }
      return;
    }
    // Only reachable outside production: config refuses to start production without Twilio (D10).
    app.log.warn({ event: 'sign_in_code_not_sent', phone, code }, 'SMS is not set up; sign-in code written to the log');
  };

  // Without a mail server, development writes emails to the log; production cannot send them at all.
  const deliverEmail: AppContext['deliverEmail'] = email
    ? email
    : config.production
      ? null
      : async (message) => {
          app.log.warn({ event: 'email_not_sent', ...message }, 'Email is not set up; email written to the log');
        };

  const ctx: AppContext = {
    config,
    pool,
    gateway,
    deliverCode,
    deliverEmail,
    guards: createGuards(pool, config),
    storage: storage ?? createDiskStorage(config.uploadDir),
    channelsReady: { sms: Boolean(sms), email: Boolean(email), push: Boolean(config.push) },
    socialKeys: createKeyStore(socialKeyFetcher),
  };

  await app.register(cookie);
  await app.register(cors, {
    origin: [...new Set([config.webOrigin, config.adminOrigin])],
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'],
  });
  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 },
    throwFileSizeLimit: true,
  });

  // Browsers always send Origin on these requests, so a missing or foreign one is not the MISK web app.
  // Stripe's webhook comes from a server and is checked by its signature instead.
  app.addHook('onRequest', async (request, reply) => {
    if (SAFE_METHODS.has(request.method) || request.url === WEBHOOK_PATH) {
      return;
    }
    if (request.headers.origin !== config.webOrigin && request.headers.origin !== config.adminOrigin) {
      return reply.code(403).send({ error: 'forbidden_origin' });
    }
  });

  app.setErrorHandler((error: { statusCode?: number; validation?: unknown; code?: string }, request, reply) => {
    if (error instanceof ApiError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error }, error.code);
      }
      return reply.code(error.statusCode).send({ error: error.code });
    }
    if (error.validation) {
      // The first field that failed, so the app can say which one to fix ("note", "priceCents", ...).
      const field = validationField(error.validation);
      return reply.code(400).send(field ? { error: 'validation_failed', field } : { error: 'validation_failed' });
    }
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error(error);
      return reply.code(500).send({ error: 'internal_error' });
    }
    if (status === 413) {
      return reply.code(413).send({ error: 'file_too_large' });
    }
    if (error.code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      return reply.code(400).send({ error: 'file_missing' });
    }
    return reply.code(status).send({ error: 'request_failed' });
  });

  // Trades, services, tasks and plans in the language the app asks for with Accept-Language, English where the team has
  // not translated them (D131). The control panel's own pages edit the English texts beside their translations, so
  // /admin answers stay as stored.
  app.addHook('preSerialization', async (request, _reply, payload: unknown) => {
    const language = requestLanguage(request);
    if (language === SOURCE_LANGUAGE || ADMIN_PATH.test(request.url) || !hasContentFields(payload)) {
      return payload;
    }
    return localizeContent(payload, await loadContentDictionary(pool, language));
  });

  app.get('/health', async (request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ok' };
    } catch (error) {
      request.log.error(error, 'Database health check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  for (const routes of [
    authRoutes,
    socialSignInRoutes,
    emailAccountRoutes,
    emailChangeRoutes,
    accountDeletionRoutes,
    adminAccountRoutes,
    adminRequestRoutes,
    teamInviteRoutes,
    usersAdminRoutes,
    catalogueRoutes,
    planRoutes,
    subscriptionRoutes,
    planChatRoutes,
    proRoutes,
    workingHoursRoutes,
    dayOffVisitRoutes,
    earningsRoutes,
    profilePagesRoutes,
    bankAccountRoutes,
    tradeReviewRoutes,
    dataExportRoutes,
    adminProRoutes,
    settingsRoutes,
    savedViewRoutes,
    customerBookingRoutes,
    conversationRoutes,
    invoiceRoutes,
    favouriteRoutes,
    addressRoutes,
    homeRoutes,
    profileRoutes,
    notificationPreferenceRoutes,
    cardRoutes,
    timeWaitlistRoutes,
    proJobRoutes,
    proJobActionRoutes,
    adminBookingRoutes,
    adminDiscountRoutes,
    adminListRoutes,
    overviewRoutes,
    reportRoutes,
    inboxRoutes,
    supportCustomerRoutes,
    supportAdminRoutes,
    supportIssueRoutes,
    uploadRoutes,
    paymentRoutes,
    promoCodeRoutes,
    giftCardRoutes,
    referralRoutes,
  ]) {
    await app.register(routes, ctx);
  }

  return app;
}
