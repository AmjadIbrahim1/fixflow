import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createUser,
} from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import {
  emailEnabledTypes,
  markNotificationsMailed,
  pendingNotifications,
} from './notifications.js';
import { notificationPreferences, notifications } from './schema/notifications.js';
import { withTenant } from './tenant.js';

/**
 * The digest's reads and writes (P8-T3).
 *
 * The worker's unit tests use a fake store, so this is where the SQL itself is
 * proved: only unsent rows for one request come back, a person's opt-outs are read
 * per type, and marking stamps exactly the rows that were handled.
 */
describe('notification digest queries', () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  async function fixture(suffix: string) {
    const org = await createOrganization(tdb.db, { slug: `digest-${suffix}` });
    const user = await createUser(tdb.db, { email: `digest-${suffix}@example.test`, locale: 'en' });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const property = await createProperty(tdb.db, { tenantId: org.id });
    return { org, user, member, property };
  }

  it('returns only unsent rows for the request it was asked about', async () => {
    const f = await fixture('pending');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    });

    await tdb.db.insert(notifications).values({
      tenantId: f.org.id,
      recipientMemberId: f.member.id,
      type: 'request_status_changed',
      requestId: request.id,
      dedupeKey: 'pending-1',
    });
    // Already emailed: not this pass's business.
    await tdb.db.insert(notifications).values({
      tenantId: f.org.id,
      recipientMemberId: f.member.id,
      type: 'request_status_changed',
      requestId: request.id,
      dedupeKey: 'sent-1',
      mailedAt: new Date(),
    });
    // A different request, still unsent.
    const other = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    });
    await tdb.db.insert(notifications).values({
      tenantId: f.org.id,
      recipientMemberId: f.member.id,
      type: 'request_status_changed',
      requestId: other.id,
      dedupeKey: 'other-1',
    });

    const pending = await withTenant(tdb.db, f.org.id, (tx) =>
      pendingNotifications(tx, f.org.id, request.id),
    );

    expect(pending).toHaveLength(1);
    expect(pending[0]?.email).toBe('digest-pending@example.test');
    expect(pending[0]?.requestCode).toBe(request.code);
    expect(pending[0]?.locale).toBe('en');
  });

  it('reads opt-outs per type and keeps the rest enabled', async () => {
    const f = await fixture('prefs');

    await tdb.db.insert(notificationPreferences).values({
      userId: f.user.id,
      type: 'request_comment',
      channel: 'email',
      enabled: false,
    });

    const enabled = await withTenant(tdb.db, f.org.id, (tx) =>
      emailEnabledTypes(tx, f.user.id, ['request_comment', 'sla_breached']),
    );

    expect([...enabled]).toEqual(['sla_breached']);
  });

  it('treats an absent preference as enabled', async () => {
    const f = await fixture('absent');

    const enabled = await withTenant(tdb.db, f.org.id, (tx) =>
      emailEnabledTypes(tx, f.user.id, ['request_status_changed']),
    );

    expect([...enabled]).toEqual(['request_status_changed']);
  });

  it('stamps exactly the rows it was given', async () => {
    const f = await fixture('stamp');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    });

    const [first] = await tdb.db
      .insert(notifications)
      .values({
        tenantId: f.org.id,
        recipientMemberId: f.member.id,
        type: 'request_status_changed',
        requestId: request.id,
        dedupeKey: 'stamp-1',
      })
      .returning();
    await tdb.db.insert(notifications).values({
      tenantId: f.org.id,
      recipientMemberId: f.member.id,
      type: 'request_status_changed',
      requestId: request.id,
      dedupeKey: 'stamp-2',
    });

    await withTenant(tdb.db, f.org.id, (tx) =>
      markNotificationsMailed(tx, f.org.id, [first?.id ?? '']),
    );

    const rows = await tdb.db.select().from(notifications);
    const mailed = rows.filter((row) => row.mailedAt !== null);

    expect(mailed).toHaveLength(1);
    expect(mailed[0]?.id).toBe(first?.id);
  });
});
