import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createMembership,
  createOrganization,
  createUser,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { createDatabase } from '../client.js';
import { withTenant } from '../tenant.js';

import { notificationPreferences, notifications } from './notifications.js';
import { users as usersTable } from './users.js';

/**
 * The notification tables (P8-T3).
 *
 * The plan's tests are behavioural and live in the API suite; this file covers the
 * guarantees that only the database can make, which is where the two interesting
 * risks are:
 *
 *  - a notification must not be able to name a recipient from another tenant, and
 *  - the same event must not be storable twice, or a retried mutation becomes a
 *    second row and a second email.
 *
 * Row-level security is asserted through a connection running as `fixflow_app`
 * (the role the API uses), not through the owner, because FORCE only proves
 * something when the caller is not the owner.
 */
describe('notifications schema', () => {
  let tdb: TestDatabase;
  let appPool: Pool;
  let appDb: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
    appPool = new Pool({ connectionString: tdb.appConnectionString, max: 2 });
    appDb = createDatabase(appPool);
  }, 180_000);

  afterAll(async () => {
    await appPool.end();
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  async function fixture(suffix: string) {
    const org = await createOrganization(tdb.db, { slug: `notif-${suffix}` });
    const user = await createUser(tdb.db, { email: `notif-${suffix}@example.test` });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    return { org, user, member };
  }

  const row = (
    tenantId: string,
    memberId: string,
    dedupeKey = 'request_status_changed:req-1:2',
  ) => ({
    tenantId,
    recipientMemberId: memberId,
    type: 'request_status_changed' as const,
    payload: { requestId: 'req-1', status: 'in_progress' },
    dedupeKey,
  });

  it('stores a notification for a member of the same tenant', async () => {
    const f = await fixture('insert');

    const [stored] = await tdb.db
      .insert(notifications)
      .values(row(f.org.id, f.member.id))
      .returning();

    expect(stored?.id).toBeDefined();
    expect(stored?.readAt).toBeNull();
    expect(stored?.mailedAt).toBeNull();
  });

  it('refuses a recipient who belongs to another tenant', async () => {
    // The composite foreign key is the point: a plain `recipient_member_id` would
    // accept any membership in the database, and a bug in one tenant's service
    // would then write into another organization's inbox.
    const mine = await fixture('mine');
    const other = await fixture('other');

    await expectPgError(
      tdb.db.insert(notifications).values(row(mine.org.id, other.member.id)).returning(),
      '23503',
    );
  });

  it('refuses the same event twice for the same recipient', async () => {
    const f = await fixture('dedupe');

    await tdb.db.insert(notifications).values(row(f.org.id, f.member.id));
    await expectPgError(tdb.db.insert(notifications).values(row(f.org.id, f.member.id)), '23505');

    // …while the same event for a different recipient is a different notification.
    const second = await createUser(tdb.db, { email: 'dedupe-2@example.test' });
    const secondMember = await createMembership(tdb.db, {
      tenantId: f.org.id,
      userId: second.id,
    });
    await expect(
      tdb.db.insert(notifications).values(row(f.org.id, secondMember.id)),
    ).resolves.toBeDefined();
  });

  it('hides one tenant’s inbox from another, through the runtime role', async () => {
    const alpha = await fixture('alpha');
    const beta = await fixture('beta');

    await tdb.db.insert(notifications).values(row(alpha.org.id, alpha.member.id));
    await tdb.db.insert(notifications).values(row(beta.org.id, beta.member.id, 'other-key'));

    const visibleToAlpha = await withTenant(appDb, alpha.org.id, (tx) =>
      tx.select({ id: notifications.id }).from(notifications),
    );
    const visibleToBeta = await withTenant(appDb, beta.org.id, (tx) =>
      tx.select({ id: notifications.id }).from(notifications),
    );

    expect(visibleToAlpha).toHaveLength(1);
    expect(visibleToBeta).toHaveLength(1);
  });

  it('refuses a write that names another tenant’s id', async () => {
    const alpha = await fixture('write-alpha');
    const beta = await fixture('write-beta');

    // RLS `with check` is what stops this even when the service is wrong.
    await expect(
      withTenant(appDb, alpha.org.id, (tx) =>
        tx.insert(notifications).values(row(beta.org.id, beta.member.id)).returning(),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('rejects an unknown type at the database, not only in TypeScript', async () => {
    const f = await fixture('type');

    await expectPgError(
      tdb.db.insert(notifications).values({
        ...row(f.org.id, f.member.id),
        type: 'made_up',
      }),
      '23514',
    );
  });

  it('keeps preferences global per user and unique per channel', async () => {
    const f = await fixture('prefs');

    await tdb.db.insert(notificationPreferences).values({
      userId: f.user.id,
      type: 'request_comment',
      channel: 'email',
      enabled: false,
    });

    // A second "off" for the same triple is the same decision, not a new row.
    await expectPgError(
      tdb.db.insert(notificationPreferences).values({
        userId: f.user.id,
        type: 'request_comment',
        channel: 'email',
        enabled: true,
      }),
      '23505',
    );

    // A different channel is a different decision.
    await expect(
      tdb.db
        .insert(notificationPreferences)
        .values({ userId: f.user.id, type: 'request_comment', channel: 'in_app', enabled: true }),
    ).resolves.toBeDefined();
  });

  it('rejects an unknown preference type or channel', async () => {
    const f = await fixture('prefs-check');

    await expectPgError(
      tdb.db
        .insert(notificationPreferences)
        .values({ userId: f.user.id, type: 'nope', channel: 'email', enabled: false }),
      '23514',
    );
    await expectPgError(
      tdb.db.insert(notificationPreferences).values({
        userId: f.user.id,
        type: 'request_comment',
        channel: 'carrier-pigeon',
        enabled: false,
      }),
      '23514',
    );
  });

  it('removes a user’s preferences with the user', async () => {
    const f = await fixture('prefs-cascade');
    await tdb.db
      .insert(notificationPreferences)
      .values({ userId: f.user.id, type: 'request_comment', channel: 'email', enabled: false });

    await tdb.db.delete(usersTable).where(eq(usersTable.id, f.user.id));

    const remaining = await tdb.db.select().from(notificationPreferences);
    expect(remaining).toHaveLength(0);
  });
});
