import { AppError } from '@fixflow/shared';

import type { Session, SessionStore } from '../modules/auth/session-store.js';

/**
 * Resolves a session cookie value to a live session, or rejects with 401.
 *
 * One function, because "signed in" has to mean the same thing in every module.
 * When each service carried its own copy, a missing cookie and an expired one
 * could drift into different codes and different messages, and a client that
 * branches on `SESSION_EXPIRED` would work on one screen and fail on the next.
 */
export async function requireSession(
  sessions: SessionStore,
  sessionId: string | null,
): Promise<Session> {
  if (sessionId === null) {
    throw new AppError('SESSION_EXPIRED', 401, 'سجّل الدخول للمتابعة.');
  }

  const session = await sessions.read(sessionId);
  if (session === null) {
    throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
  }

  return session;
}
