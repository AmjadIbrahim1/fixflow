import { api } from '@/lib/http';

/**
 * The auth and membership calls, typed once.
 *
 * Types mirror `packages/contracts` by hand rather than importing them: the
 * generated OpenAPI client is P9 work, and importing Zod-inferred types into the
 * bundle would ship the validators for data the server already validated. When
 * the generated client lands, this module is the only thing that changes.
 */

export interface Me {
  id: string;
  email: string;
  name: string;
  locale: 'ar' | 'en';
  emailVerifiedAt: string | null;
  activeTenantId: string | null;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
}

interface RoleSummary {
  id: string;
  name: string;
  systemKey: string | null;
}

type MembershipStatus = 'pending' | 'active' | 'suspended';

export interface MyMembership {
  membershipId: string;
  status: MembershipStatus;
  organization: OrganizationSummary;
  roles: RoleSummary[];
  joinedAt: string | null;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  locale?: 'ar' | 'en';
}

export interface CreateOrganizationInput {
  name: string;
  slug: string;
}

export const authApi = {
  me: () => api.get<Me>('/auth/me'),

  login: (input: LoginInput) =>
    api.post<{ userId: string; activeTenantId: string | null }>('/auth/login', { body: input }),

  logout: () => api.post<void>('/auth/logout'),

  register: (input: RegisterInput) =>
    api.post<{ userId: string; requiresEmailVerification: boolean }>('/auth/register', {
      body: input,
    }),

  /**
   * Whether this deployment is a demo (P13-T12).
   *
   * `404` is the ordinary answer outside demo mode: the route is mounted only
   * when the server's demo surface is on, so a real deployment never sees it. Any
   * failure means "no demo note" rather than an error screen — the note is
   * cosmetic, and registration still works either way.
   */
  demoStatus: () =>
    api
      .get<{ demoMode: boolean }>('/demo/status')
      .catch((): { demoMode: boolean } => ({ demoMode: false })),

  verifyEmail: (token: string) =>
    api.post<{ verified: true }>('/auth/verify-email', { body: { token } }),

  resendVerification: (email: string) =>
    api.post<{ accepted: true }>('/auth/resend-verification', { body: { email } }),

  forgotPassword: (email: string) =>
    api.post<{ accepted: true }>('/auth/forgot-password', { body: { email } }),

  resetPassword: (token: string, password: string) =>
    api.post<{ reset: true }>('/auth/reset-password', { body: { token, password } }),

  /** `data: null` means "signed in, but belongs to no organization yet". */
  myMembership: () => api.get<{ data: MyMembership | null }>('/memberships/me'),

  searchOrganizations: (q: string) =>
    api.get<{ results: OrganizationSummary[] }>('/organizations/search', { query: { q } }),

  joinOrganization: (organizationId: string) =>
    api.post<{ accepted: true }>('/memberships/join', { body: { organizationId } }),

  createOrganization: (input: CreateOrganizationInput) =>
    api.post<{ organization: OrganizationSummary; membershipId: string; roleId: string }>(
      '/organizations',
      { body: input },
    ),
};
