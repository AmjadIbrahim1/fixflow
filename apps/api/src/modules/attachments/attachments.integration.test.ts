import { memberRoles, rolePermissions, roles } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { InMemoryStorageDriver } from '../../lib/storage.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { ActivityService } from '../maintenance/activity.js';
import { CommentService } from '../maintenance/comments.js';
import { MaintenanceService } from '../maintenance/service.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';

import { AttachmentService } from './service.js';

/**
 * Attachments over HTTP (P5-T4).
 *
 * The interesting behaviour is not "the upload succeeded". It is:
 *
 *  - **the bytes decide the type**, so a file declared `image/png` that starts
 *    with JPEG bytes is refused before it is stored (edgeCases Q68);
 *  - **somebody else's upload is not attachable**, and answers `404` rather than
 *    confirming that the id exists;
 *  - **a download link is short-lived** — five minutes, enforced by the signature
 *    rather than by the client's goodwill (edge Q71);
 *  - **the orphan sweep removes only what it should**: pending rows past the TTL
 *    disappear with their bytes, attached rows stay (edge Q67).
 */
const APP_ORIGIN = 'https://app.fixflow.test';

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 0x01),
]);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x02)]);

describe('attachments', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let storage: InMemoryStorageDriver;
  let attachments: AttachmentService;
  let clock: Date;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });

    // Anchored to the real clock: the row's created_at comes from the database,
    // and a fake epoch would put the TTL cutoff on the wrong side of it.
    clock = new Date();
    storage = new InMemoryStorageDriver({ now: () => clock });
    attachments = new AttachmentService({ db: tdb.db, storage, now: () => clock });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        maintenance: new MaintenanceService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        attachments,
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
    flow = createTenantFlow(app, emailQueue);
  });

  /**
   * A member holding the system `technician` role instead of `resident`.
   *
   * Grants `workorder.update_status` and `workorder.log`, but **not**
   * `request.view_all` — which is exactly the shape that exposed the visibility
   * mismatch this suite now guards.
   */
  async function addTechnician(
    admin: Awaited<ReturnType<typeof flow.signIn>>,
    organizationId: string,
    email: string,
  ) {
    const { agent, membershipId } = await flow.addResident(admin, organizationId, email);

    const [technicianRole] = await tdb.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, organizationId), eq(roles.systemKey, 'technician')));
    if (!technicianRole) throw new Error('addTechnician: the tenant has no technician role');

    await tdb.db.delete(memberRoles).where(eq(memberRoles.memberId, membershipId));
    await tdb.db
      .insert(memberRoles)
      .values({ tenantId: organizationId, memberId: membershipId, roleId: technicianRole.id });

    // Uploading is gated on `request.create` (a technician is not normally a
    // requester), which is a separate decision from visibility. Granted here so the
    // test isolates the rule it is about: a technician's *read* access and their
    // ability to attach must not disagree.
    await tdb.db
      .insert(rolePermissions)
      .values({
        tenantId: organizationId,
        roleId: technicianRole.id,
        permissionKey: 'request.create',
        effect: 'allow',
      })
      .onConflictDoNothing();

    return { agent, membershipId };
  }

  async function tenantWithRequest() {
    const admin = await flow.signIn('attach-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'attach-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Attach Tower', code: 'AT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    const { agent: resident } = await flow.addResident(
      admin,
      organizationId,
      'attach-resident@example.test',
    );

    const request = await resident
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Leaking pipe',
        description: 'Water under the sink.',
      });

    return {
      admin,
      resident,
      organizationId,
      requestId: request.body.request.id as string,
    };
  }

  /** presign → PUT bytes → attach, the whole happy path. */
  async function uploadAndAttach(
    agent: Awaited<ReturnType<typeof flow.signIn>>,
    organizationId: string,
    requestId: string,
    bytes: Buffer,
  ) {
    const presigned = await agent
      .post(`/api/v1/organizations/${organizationId}/uploads/presign`)
      .send({ fileName: 'leak.png', contentType: 'image/png', byteSize: bytes.length });

    const uploaded = await agent
      .put(`/api/v1/organizations/${organizationId}/uploads/${presigned.body.uploadId}/content`)
      .set('Content-Type', 'application/octet-stream')
      .send(bytes);

    const attached = await agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/attachments`)
      .send({ uploadId: presigned.body.uploadId });

    return { presigned, uploaded, attached };
  }

  it('stores a real PNG, attaches it, and serves it through a short-lived link', async () => {
    const f = await tenantWithRequest();
    const { presigned, uploaded, attached } = await uploadAndAttach(
      f.resident,
      f.organizationId,
      f.requestId,
      PNG_BYTES,
    );

    expect(presigned.status).toBe(201);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.contentType).toBe('image/png');
    expect(attached.status).toBe(201);
    expect(attached.body.requestId).toBe(f.requestId);

    const link = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/attachments/${attached.body.id}/url`,
    );
    expect(link.status).toBe(200);
    expect(link.body.url).toContain('expires=');

    // Five minutes, not "a while": the promise the API makes to the client.
    const ttlMs = new Date(link.body.expiresAt).getTime() - clock.getTime();
    expect(ttlMs).toBeLessThanOrEqual(5 * 60 * 1000);

    // (The signed link itself is exercised by `lib/storage.test.ts`: this suite
    // runs on the in-memory driver, whose links are not redeemable over HTTP.)
  });

  it('refuses a file whose bytes are not the type it claims', async () => {
    const f = await tenantWithRequest();

    const presigned = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/uploads/presign`)
      .send({ fileName: 'not-a-png.png', contentType: 'image/png', byteSize: JPEG_BYTES.length });
    expect(presigned.status).toBe(201);

    const uploaded = await f.resident
      .put(`/api/v1/organizations/${f.organizationId}/uploads/${presigned.body.uploadId}/content`)
      .set('Content-Type', 'application/octet-stream')
      .send(JPEG_BYTES);

    expect(uploaded.status).toBe(400);
    expect(uploaded.body.error.code).toBe('INVALID_FILE_TYPE');
    expect(uploaded.body.error.details[0].path).toBe('contentType');

    // Nothing was stored: the check happens before the write.
    expect(storage.keys()).toHaveLength(0);
  });

  it("refuses to attach somebody else's pending upload", async () => {
    const f = await tenantWithRequest();

    const presigned = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/uploads/presign`)
      .send({ fileName: 'mine.png', contentType: 'image/png', byteSize: PNG_BYTES.length });

    const { agent: other } = await flow.addResident(
      f.admin,
      f.organizationId,
      'attach-resident-2@example.test',
    );

    const refused = await other
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/attachments`,
      )
      .send({ uploadId: presigned.body.uploadId });

    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('NOT_FOUND');
  });

  /**
   * P5-T5 lists `attachment` among the activity events it records, and it was
   * never emitted: a photo could appear between two comments with nothing saying
   * when, or by whom. This asserts the event exists, carries what the file is, and
   * keeps *out* of the payload what would rot — the link and the bytes, since the
   * event outlives the five-minute URL.
   */
  it('records the attachment on the timeline, with its name and size', async () => {
    const f = await tenantWithRequest();
    await uploadAndAttach(f.resident, f.organizationId, f.requestId, PNG_BYTES);

    const activity = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    expect(activity.status).toBe(200);

    const attachEvents = activity.body.data.filter(
      (entry: { type: string }) => entry.type === 'attachment',
    );
    // Exactly one: attaching is one act, not one event per stored byte.
    expect(attachEvents).toHaveLength(1);

    const [event] = attachEvents;
    expect(event.data.originalName).toBe('leak.png');
    expect(event.data.contentType).toBe('image/png');
    expect(event.data.byteSize).toBe(PNG_BYTES.length);
    // A dead link in a permanent record is worse than no link.
    expect(JSON.stringify(event.data)).not.toContain('expires=');

    // It is attributable, which is the whole point of a timeline entry.
    expect(event.actorName).toBe('User attach-resident@example.test');
  });

  /**
   * A technician is staff without `request.view_all`.
   *
   * The attachment module used to test visibility with `request.view_all` alone,
   * while comments and the timeline used `isStaff` (`view_all` **or**
   * `workorder.update_status`). A technician could therefore read a request's
   * timeline — including the comment asking for a photo — and be refused when
   * attaching that photo. One rule now serves all three, and this is the case that
   * proves it.
   */
  /**
   * The documented budget is 5 MB × 5 images (edgeCases Q65).
   *
   * Only the size half was enforced. A resident with `request.create` could attach
   * any number of 5 MB images to one request, each living until the 24-hour purge
   * — a disk sink on a shared deployment. The sixth is refused, and the answer
   * names what to do about it.
   */
  it('refuses a sixth attachment on one request', async () => {
    const f = await tenantWithRequest();

    for (let index = 0; index < 5; index += 1) {
      const { attached } = await uploadAndAttach(
        f.resident,
        f.organizationId,
        f.requestId,
        PNG_BYTES,
      );
      expect(attached.status).toBe(201);
    }

    const { attached: sixth } = await uploadAndAttach(
      f.resident,
      f.organizationId,
      f.requestId,
      PNG_BYTES,
    );
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.code).toBe('ATTACHMENT_LIMIT_REACHED');

    // The list still shows exactly the five that were accepted.
    const listed = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/attachments`,
    );
    expect(listed.body.data).toHaveLength(5);
  });

  it('lets a technician attach evidence to a request they can already read', async () => {
    const f = await tenantWithRequest();
    const { agent: technician } = await addTechnician(
      f.admin,
      f.organizationId,
      'attach-technician@example.test',
    );

    // They can read the timeline (staff), which is what makes the old refusal
    // inconsistent rather than merely strict.
    const activity = await technician.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    expect(activity.status).toBe(200);

    const { attached } = await uploadAndAttach(
      technician,
      f.organizationId,
      f.requestId,
      PNG_BYTES,
    );
    expect(attached.status).toBe(201);
    expect(attached.body.requestId).toBe(f.requestId);
  });

  it('purges only expired pending uploads, with their bytes', async () => {
    const f = await tenantWithRequest();

    // One upload that will be abandoned, and one that gets attached.
    const abandoned = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/uploads/presign`)
      .send({ fileName: 'abandoned.png', contentType: 'image/png', byteSize: PNG_BYTES.length });
    await f.resident
      .put(`/api/v1/organizations/${f.organizationId}/uploads/${abandoned.body.uploadId}/content`)
      .set('Content-Type', 'application/octet-stream')
      .send(PNG_BYTES);

    const kept = await uploadAndAttach(f.resident, f.organizationId, f.requestId, PNG_BYTES);
    expect(kept.attached.status).toBe(201);
    expect(storage.keys()).toHaveLength(2);

    // A day and an hour later: only the pending row is past its TTL.
    clock = new Date(clock.getTime() + 25 * 60 * 60 * 1000);
    const purged = await attachments.purgeExpired();

    expect(purged.rows).toBe(1);
    expect(purged.objects).toBe(1);
    expect(storage.keys()).toHaveLength(1);

    // The attached image is still downloadable.
    const link = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/attachments/${kept.attached.body.id}/url`,
    );
    expect(link.status).toBe(200);
  });
});
