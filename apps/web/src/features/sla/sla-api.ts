import { api } from '@/lib/http';

/**
 * SLA policies, the badge, and the overdue queue (P7-T5).
 *
 * Shapes mirror `packages/contracts` by hand for the same reason every other API
 * module here does: importing the package would ship Zod validators to the browser
 * to describe data the server already validated.
 *
 * The badge is `null`-able on purpose. A tenant with no SLA policy has no promise to
 * render, and a component that had to distinguish "no clock" from "on track" by
 * guessing would eventually render "on track" for a request nobody is tracking.
 */

export type SlaState = 'met' | 'completed' | 'breached' | 'at_risk' | 'on_track';

export interface SlaBadge {
  state: SlaState;
  policyVersion: number;
  responseDueAt: string;
  responseMetAt: string | null;
  resolutionDueAt: string;
  completedAt: string | null;
  pausedAt: string | null;
  pausedTotalSeconds: number;
  breachedAt: string | null;
  escalationLevel: number;
  responseMissed: boolean;
}

export interface SlaPolicy {
  id: string;
  name: string;
  version: number;
  isActive: boolean;
  categoryId: string | null;
  responseMinutes: number;
  resolutionMinutes: number;
  pauseStatuses: string[];
  criticalMultiplier: number;
  highMultiplier: number;
  createdFromId: string | null;
  createdAt: string;
}

export interface OverdueRow {
  requestId: string;
  requestCode: string;
  requestTitle: string;
  requestStatus: string;
  requestPriority: string;
  sla: SlaBadge;
}

export interface CreateSlaPolicyInput {
  name: string;
  categoryId?: string | null;
  responseMinutes: number;
  resolutionMinutes: number;
  pauseStatuses?: Array<'waiting_parts'>;
  criticalMultiplier?: number;
  highMultiplier?: number;
}

export interface UpdateSlaPolicyInput {
  responseMinutes?: number;
  resolutionMinutes?: number;
  pauseStatuses?: Array<'waiting_parts'>;
  criticalMultiplier?: number;
  highMultiplier?: number;
}

export const slaApi = {
  listPolicies: (organizationId: string) =>
    api.get<{ data: SlaPolicy[] }>(`/organizations/${organizationId}/sla/policies`),

  createPolicy: (organizationId: string, input: CreateSlaPolicyInput) =>
    api.post<{ policy: SlaPolicy }>(`/organizations/${organizationId}/sla/policies`, {
      body: input,
    }),

  /**
   * Creates the next version.
   *
   * `POST .../versions`, not `PATCH` on the policy: the operation creates a row, and a
   * client that retried a `PATCH` after a timeout would otherwise mint two versions of
   * a policy nobody edited twice.
   */
  createVersion: (organizationId: string, policyId: string, input: UpdateSlaPolicyInput) =>
    api.post<{ policy: SlaPolicy }>(
      `/organizations/${organizationId}/sla/policies/${policyId}/versions`,
      { body: input },
    ),

  overdue: (organizationId: string) =>
    api.get<{ data: OverdueRow[] }>(`/organizations/${organizationId}/sla/overdue`),
};
