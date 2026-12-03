import { api } from '@/lib/http';

/**
 * The public invitation pair (P10-T2).
 *
 * No session and no tenant: the token in the link is the credential, and the
 * organization is what the reply names. `preview` decides whether the page asks
 * for a password (a new address) or tells the person to sign in (an existing
 * account) — guessing either way would be wrong for the other half of the users.
 */
export interface InvitationPreview {
  organization: { id: string; name: string; slug: string };
  email: string;
  hasAccount: boolean;
  expiresAt: string;
}

export const invitationApi = {
  preview: (token: string) =>
    api.post<InvitationPreview>('/invitations/preview', { body: { token } }),

  accept: (input: { token: string; name?: string; password?: string }) =>
    api.post<{ organization: { id: string; name: string; slug: string }; hasAccount: boolean }>(
      '/invitations/accept',
      { body: input },
    ),
};
