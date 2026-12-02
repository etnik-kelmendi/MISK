import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { onlyRow, type Queryable } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { currentUser } from '../auth/guard.js';
import type { User } from '../auth/sessions.js';
import { detectMime, type FileStorage, type UploadMime } from './storage.js';

export interface StoredUpload {
  id: string;
  mime: UploadMime;
}

/** Reads the one file in a multipart request. Oversized files are refused by the multipart limits. */
export async function readSingleFile(request: FastifyRequest): Promise<Buffer> {
  return (await readNamedFile(request)).content;
}

/** Keeps a file name safe to show: no folders, no control characters, at most 120 characters. */
export function cleanFileName(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-120);
}

/** The one file in a multipart request, with the name it had on the sender's device. */
export async function readNamedFile(request: FastifyRequest): Promise<{ content: Buffer; fileName: string }> {
  const file = await request.file();
  if (!file) {
    throw badRequest('file_missing');
  }
  const content = await file.toBuffer();
  if (content.length === 0) {
    throw badRequest('file_missing');
  }
  return { content, fileName: cleanFileName(file.filename) };
}

export async function storeUpload(
  db: Queryable,
  storage: FileStorage,
  input: { ownerId: string; kind: 'document' | 'photo'; content: Buffer },
): Promise<StoredUpload> {
  const mime = detectMime(input.content);
  const allowed: UploadMime[] = input.kind === 'photo' ? ['image/jpeg', 'image/png'] : ['image/jpeg', 'image/png', 'application/pdf'];
  if (!mime || !allowed.includes(mime)) {
    throw badRequest('file_type_not_allowed');
  }
  const key = await storage.save(input.content);
  try {
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO uploads (owner_id, kind, mime, size_bytes, storage_key) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.ownerId, input.kind, mime, input.content.length, key],
    );
    return { id: onlyRow(inserted).id, mime };
  } catch (error) {
    await storage.remove(key);
    throw error;
  }
}

/**
 * Who may see a file: its owner and admins always; for a job photo also the booking's customer,
 * its assigned pro, and a pro who currently has the job on offer; a pro's profile photo also their
 * customers and, while the pro is approved, customers with a saved address in the pro's area (D89); a chat
 * photo also the booking's customer and pro; a file in a support conversation also its person (D126).
 */
async function findReadableUpload(db: Queryable, user: User, uploadId: string) {
  const result = await db.query<{ mime: string; storage_key: string }>(
    `SELECT u.mime, u.storage_key FROM uploads u
     WHERE u.id = $1 AND (
       $3 = 'admin'
       OR u.owner_id = $2
       OR EXISTS (
         SELECT 1 FROM booking_photos p JOIN bookings b ON b.id = p.booking_id
         WHERE p.upload_id = u.id AND (
           b.customer_id = $2
           -- Pros see the job's photos, but not the customer's photos of a problem they reported.
           OR (p.kind <> 'problem' AND (
             b.pro_id = $2
             OR EXISTS (SELECT 1 FROM booking_offers o WHERE o.booking_id = b.id AND o.pro_id = $2 AND o.status = 'pending')
           ))
         )
       )
       -- A pro's profile photo: customers the pro is booked for or has worked for (D83).
       OR EXISTS (
         SELECT 1 FROM pro_profiles pp JOIN bookings b ON b.pro_id = pp.user_id
         WHERE pp.photo_upload_id = u.id AND b.customer_id = $2
       )
       -- An approved pro's profile photo: customers with a saved address the pro works at, who may see the
       -- pro on Home under "Top rated near you" (D89).
       OR EXISTS (
         SELECT 1 FROM pro_profiles pp
         JOIN postcodes home ON home.code = pp.home_postcode
         JOIN customer_addresses a ON a.customer_id = $2
         JOIN postcodes dest ON dest.code = a.postcode
         WHERE pp.photo_upload_id = u.id AND pp.status = 'approved'
           AND distance_km(home.lat, home.lng, dest.lat, dest.lng) <= pp.radius_km
       )
       -- A photo sent in a booking's chat: that booking's customer and pro (D83).
       OR EXISTS (
         SELECT 1 FROM booking_messages m JOIN bookings b ON b.id = m.booking_id
         WHERE m.photo_id = u.id AND (b.customer_id = $2 OR (b.pro_id = $2 AND m.pro_id = $2))
       )
       -- The same in a plan's chat (D125), and its regular pro's profile photo.
       OR EXISTS (
         SELECT 1 FROM plan_messages m JOIN subscriptions s ON s.id = m.subscription_id
         WHERE m.photo_id = u.id AND (s.customer_id = $2 OR (s.pro_id = $2 AND m.pro_id = $2))
       )
       OR EXISTS (
         SELECT 1 FROM pro_profiles pp JOIN subscriptions s ON s.pro_id = pp.user_id
         WHERE pp.photo_upload_id = u.id AND s.customer_id = $2
       )
       -- A photo or file in the person's own support conversation (D126), never one of the team's own notes.
       OR EXISTS (
         SELECT 1 FROM support_message_attachments a JOIN support_messages m ON m.id = a.message_id
         JOIN support_conversations c ON c.id = m.conversation_id
         WHERE a.upload_id = u.id AND c.user_id = $2 AND NOT m.team_only
       )
     )`,
    [uploadId, user.id, user.role],
  );
  return result.rows[0] ?? null;
}

export async function uploadRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Params: { id: string } }>(
    '/files/:id',
    {
      preHandler: ctx.guards.signedIn,
      schema: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } },
    },
    async (request, reply) => {
      const upload = await findReadableUpload(ctx.pool, currentUser(request), request.params.id);
      if (!upload) {
        throw notFound();
      }
      const content = await ctx.storage.read(upload.storage_key);
      return reply
        .header('Content-Type', upload.mime)
        .header('Cache-Control', 'private, max-age=3600')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', 'inline')
        .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
        .send(content);
    },
  );
}
