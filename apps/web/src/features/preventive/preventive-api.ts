import { api } from '@/lib/http';

/**
 * Preventive schedules (P10-T5).
 *
 * Shapes mirror `packages/contracts` by hand, like every other API module here:
 * importing the package would ship the Zod validators to the browser to describe
 * data the server already validated.
 *
 * `nextRunAt` is `null` for a `from_completion` schedule that is waiting for its
 * generated job to finish. That is a state, not a missing date, and the screen
 * says so in words rather than rendering a blank cell.
 */

export type PreventiveMode = 'fixed_interval' | 'from_completion';

export interface PreventiveRunRow {
  id: string;
  cycleDueAt: string;
  requestId: string;
  requestCode: string;
  requestStatus: string;
  workOrderId: string;
  workOrderStatus: string;
  createdAt: string;
}

export interface PreventiveScheduleRow {
  id: string;
  title: string;
  description: string;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  assetId: string | null;
  categoryId: string | null;
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  mode: PreventiveMode;
  intervalDays: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  isActive: boolean;
  version: number;
  createdByMemberId: string;
  createdByName: string | null;
  lastRun: {
    requestId: string;
    requestCode: string;
    requestStatus: string;
    workOrderStatus: string;
    cycleDueAt: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePreventiveScheduleInput {
  title: string;
  description: string;
  propertyId: string;
  unitId?: string;
  categoryId?: string;
  mode: PreventiveMode;
  intervalDays: number;
  startsAt?: string;
}

export interface UpdatePreventiveScheduleInput {
  title?: string;
  description?: string;
  intervalDays?: number;
  mode?: PreventiveMode;
  isActive?: boolean;
  version: number;
}

export const preventiveApi = {
  list: (organizationId: string) =>
    api.get<{ data: PreventiveScheduleRow[] }>(
      `/organizations/${organizationId}/preventive-schedules`,
    ),

  detail: (organizationId: string, scheduleId: string) =>
    api.get<{ schedule: PreventiveScheduleRow; runs: PreventiveRunRow[] }>(
      `/organizations/${organizationId}/preventive-schedules/${scheduleId}`,
    ),

  create: (organizationId: string, input: CreatePreventiveScheduleInput) =>
    api.post<{ schedule: PreventiveScheduleRow }>(
      `/organizations/${organizationId}/preventive-schedules`,
      { body: input },
    ),

  update: (organizationId: string, scheduleId: string, input: UpdatePreventiveScheduleInput) =>
    api.patch<{ schedule: PreventiveScheduleRow }>(
      `/organizations/${organizationId}/preventive-schedules/${scheduleId}`,
      { body: input },
    ),

  remove: (organizationId: string, scheduleId: string) =>
    api.delete<void>(`/organizations/${organizationId}/preventive-schedules/${scheduleId}`),
};
