import { AppError } from '@fixflow/shared';

/**
 * The slice of a session this helper needs to promise.
 *
 * Deliberately a structural constraint rather than an import of the auth module's
 * `Session` and `SessionStore` types (P13-T10). `lib` is the layer the modules
 * build on, so it must not name a module type — but the whole point of this file
 * is that every module resolves "signed in" the same way. `S` is inferred from the
 * store the caller passes, so a service still receives its own `Session` type
 * exactly, with no cast and no widening; the library only insists that whatever
 * comes back has a `userId`, which is the one field the 401 rules are about.
 */
interface SessionLike {
  readonly userId: string;
}

/** The slice of a session store this helper needs to call. */
interface SessionReader<S extends SessionLike> {
  read(sessionId: string): Promise<S | null>;
}

/**
 * Resolves a session cookie value to a live session, or rejects with 401.
 *
 * One function, because "signed in" has to mean the same thing in every module.
 * When each service carried its own copy, a missing cookie and an expired one
 * could drift into different codes and different messages, and a client that
 * branches on `SESSION_EXPIRED` would work on one screen and fail on the next.
 */
export async function requireSession<S extends SessionLike>(
  sessions: SessionReader<S>,
  sessionId: string | null,
): Promise<S> {
  if (sessionId === null) {
    throw new AppError('SESSION_EXPIRED', 401, 'سجّل الدخول للمتابعة.');
  }

  const session = await sessions.read(sessionId);
  if (session === null) {
    throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
  }

  return session;
}
