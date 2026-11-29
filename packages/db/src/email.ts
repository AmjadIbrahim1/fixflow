import { and, eq, sql } from 'drizzle-orm';

import { users } from './schema/users.js';

import type { Database, Transaction } from './tenant.js';

/**
 * Email recipient state (P8-T2, edgeCases Q72).
 *
 * `users` is deliberately global — a person exists before any organization —
 * so these helpers take either a transaction or the pool. The worker calls them
 * inside the job's transaction so that "the address is invalid" and "this job
 * already ran" commit together.
 */

export type EmailExecutor = Database | Transaction;

export interface EmailRecipient {
  userId: string;
  /** True once a provider reported a hard bounce or a complaint. */
  emailInvalid: boolean;
}

/** Case-insensitive lookup, matching the unique index on `lower(email)`. */
export async function findEmailRecipient(
  executor: EmailExecutor,
  email: string,
): Promise<EmailRecipient | null> {
  const [row] = await executor
    .select({ userId: users.id, emailInvalid: users.emailInvalid })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);

  return row ?? null;
}

/**
 * Flags an address as invalid and reports whether this call changed anything.
 *
 * The `email_invalid = false` predicate makes it idempotent: a second hard bounce
 * for the same address is a no-op rather than an update that looks like a new
 * decision. An address that belongs to no user is left alone — an invitation to
 * a stranger may still be deliverable, and there is no row to flag.
 */
export async function markEmailInvalid(executor: EmailExecutor, email: string): Promise<boolean> {
  const updated = await executor
    .update(users)
    .set({ emailInvalid: true, updatedAt: new Date() })
    .where(and(sql`lower(${users.email}) = lower(${email})`, eq(users.emailInvalid, false)))
    .returning({ id: users.id });

  return updated.length > 0;
}
