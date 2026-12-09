import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { authApi, type Me, type MyMembership } from './auth-api';

import { isApiError } from '@/lib/api';
import { clearAllDrafts } from '@/lib/form-draft';

export const authKeys = {
  me: ['auth', 'me'] as const,
  membership: ['auth', 'membership'] as const,
};

/**
 * Who is signed in, or `null`.
 *
 * A 401 is not an error here — it is the answer for a visitor, and the guard
 * needs to distinguish "nobody" from "the request failed". Anything else (a
 * network failure, a 500) propagates, so the guard can show an error rather than
 * silently treating a broken server as a signed-out user.
 */
export function useMe() {
  return useQuery<Me | null>({
    queryKey: authKeys.me,
    staleTime: 60_000,
    queryFn: async () => {
      try {
        return await authApi.me();
      } catch (error) {
        if (isApiError(error) && error.status === 401) return null;
        throw error;
      }
    },
  });
}

/** The caller's membership once we know who they are. */
export function useMembership(enabled: boolean) {
  return useQuery<MyMembership | null>({
    queryKey: authKeys.membership,
    enabled,
    queryFn: async () => (await authApi.myMembership()).data,
  });
}

/**
 * The id of the organization the caller is acting in.
 *
 * Every tenant-scoped request needs it in the path, and the guard upstream has
 * already fetched the membership, so this is a cache read rather than a second
 * request. Returning `undefined` while it loads is deliberate: a caller that
 * fires a request with `undefined` in the URL would ask the API about a tenant
 * called "undefined", and the query hooks disable themselves until it arrives.
 */
export function useActiveOrganizationId(): string | undefined {
  const membership = useMembership(true);
  return membership.data?.organization.id;
}

/**
 * Sign in.
 *
 * The whole query cache is invalidated, not just `me`: the previous user's
 * requests, roster, and dashboard must not survive into the next session.
 */
export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: authApi.login,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: authApi.logout,
    onSuccess: () => {
      /**
       * A **full navigation**, not a router call.
       *
       * Signing out ends the session, and two things make an in-app navigation the
       * wrong tool here:
       *
       *  - The session provider sits above the router. Clearing the cache detached
       *    the `me` query from it and left the signed-in name in the public header
       *    indefinitely (found 2026-12-05).
       *  - Updating `me` to `null` first made the shell's guard render
       *    `<Navigate to="/login">` in an effect that landed *after* the router
       *    call — so "sign out" ended on the sign-in form, the screen the person
       *    just asked to leave.
       *
       * A reload settles both: no cached tenant answer, no mounted guard, and the
       * landing page asks the server once (it answers anonymously). The same
       * reasoning the 401 handler in `lib/http.ts` already uses for a session that
       * ends under a screen.
       */
      clearAllDrafts();
      queryClient.clear();
      window.location.assign('/');
    },
  });
}

/**
 * Registration.
 *
 * Deliberately does not touch the cache: no session exists yet, so there is
 * nothing to invalidate and nothing to leak into the next signed-in user.
 */
export function useRegister() {
  return useMutation({ mutationFn: authApi.register });
}

/**
 * Whether this deployment is a demo (P13-T12).
 *
 * Cached for the life of the tab: the answer is a deployment fact, not state
 * that changes while somebody fills in a form.
 */
export function useDemoStatus() {
  return useQuery({
    queryKey: ['demo-status'],
    queryFn: authApi.demoStatus,
    staleTime: Infinity,
    retry: false,
  });
}
