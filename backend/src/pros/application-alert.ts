import type { FastifyBaseLogger } from 'fastify';
import type { AppContext } from '../context.js';
import type { Queryable } from '../db.js';

/** The team roles that review pro applications and so hear about each new one (D174). */
export const APPLICATION_REVIEWER_ROLES = ['admin', 'operations'] as const;

interface Application {
  proId: string;
  name: string;
  trades: string[];
  postcode: string | null;
  /** Sent again after the team asked for more information ("Request info"). */
  resumed: boolean;
}

/** The email the team gets about a new or re-sent pro application. Names only what the review needs. */
export function applicationAlertEmail(application: Application, link: string) {
  const what = application.resumed ? 'sent their pro application again with the information you asked for' : 'applied to work as a pro';
  const details = [
    application.trades.length > 0 ? `Trades: ${application.trades.join(', ')}` : null,
    application.postcode ? `Home postcode: ${application.postcode}` : null,
  ].filter((line): line is string => line !== null);
  return {
    subject: application.resumed ? `Pro application updated: ${application.name}` : `New pro application: ${application.name}`,
    text: [`${application.name} ${what} on MISK.`, ...(details.length > 0 ? ['', ...details] : []), '', 'Review it in the control panel:', link].join(
      '\n',
    ),
  };
}

/**
 * Tells the reviewers on the team (Admin and Operations, with an email, active and approved) that a pro application
 * waits for them (D174). Called after the application is saved; a failed email is logged and never undoes it.
 */
export async function emailTeamAboutApplication(
  ctx: Pick<AppContext, 'deliverEmail' | 'config'>,
  db: Queryable,
  log: FastifyBaseLogger,
  proId: string,
  resumed: boolean,
): Promise<number> {
  const deliver = ctx.deliverEmail;
  if (!deliver) {
    return 0;
  }
  const found = await db.query<{ name: string; trades: string[]; postcode: string | null }>(
    `SELECT COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), 'A new pro') AS name,
       COALESCE((SELECT array_agg(c.name ORDER BY c.name) FROM pro_trades t JOIN categories c ON c.id = t.category_id
                 WHERE t.pro_id = p.user_id), '{}') AS trades,
       p.home_postcode AS postcode
     FROM pro_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1`,
    [proId],
  );
  const pro = found.rows[0];
  if (!pro) {
    return 0;
  }
  const team = await db.query<{ email: string }>(
    `SELECT email FROM users
     WHERE role = 'admin' AND admin_role = ANY($1) AND email IS NOT NULL AND disabled_at IS NULL
       AND (admin_requested_at IS NULL OR admin_approved_at IS NOT NULL)
     ORDER BY email`,
    [[...APPLICATION_REVIEWER_ROLES]],
  );
  const message = applicationAlertEmail(
    { proId, name: pro.name, trades: pro.trades, postcode: pro.postcode, resumed },
    `${ctx.config.adminOrigin}/admin/providers/${proId}`,
  );
  let sent = 0;
  for (const member of team.rows) {
    try {
      await deliver({ to: member.email, ...message });
      sent += 1;
    } catch (error) {
      log.error({ event: 'application_alert_email_failed', proId, err: error });
    }
  }
  log.info({ event: 'application_alert_sent', proId, resumed, recipients: sent });
  return sent;
}
