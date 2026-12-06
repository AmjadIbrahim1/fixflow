import { createContext, useContext } from 'react';

import { useMe } from './use-session';

import type { Me } from './auth-api';
import type { ReactNode } from 'react';

/**
 * Who is signed in, resolved **once** for the whole application.
 *
 * The public header appears on the landing page and on every authentication
 * screen, so it needs the session. Calling `useMe()` inside it would still be one
 * query (TanStack Query dedupes by key), but it would also make a bare page render
 * — a unit test, a story, a future embedded widget — fire `/auth/me` on mount and
 * turn "the form validates without touching the network" into a false statement.
 *
 * One provider above the router settles it: the query runs once, every consumer
 * reads the same answer, and a component rendered outside the provider defaults to
 * **anonymous** — which is what a page in isolation is.
 *
 * `loading` is a state, not "anonymous yet". The header renders a quiet placeholder
 * for it, because showing "sign in" to a signed-in person for 150 ms and then
 * swapping it for their name is exactly the flash this fix exists to remove.
 */
export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: Me }
  | { status: 'error' };

const SessionContext = createContext<SessionState>({ status: 'anonymous' });

export function SessionProvider({ children }: { children: ReactNode }) {
  const { data, isPending, isError } = useMe();

  const state: SessionState = isError
    ? { status: 'error' }
    : isPending || data === undefined
      ? { status: 'loading' }
      : data === null
        ? { status: 'anonymous' }
        : { status: 'authenticated', user: data };

  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}

/** The current session as the nearest provider knows it; anonymous without one. */
export function useSessionState(): SessionState {
  return useContext(SessionContext);
}
