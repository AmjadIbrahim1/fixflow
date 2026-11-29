import type { SlaBadge } from '@/features/sla/sla-api';
import type { QueryValue } from '@/lib/api';

import { api } from '@/lib/http';

/**
 * Requests, comments, the timeline, and uploads — typed once.
 *
 * Shapes mirror `packages/contracts` by hand for the same reason the other API
 * modules do: importing the package would ship the Zod validators to the browser to
 * describe data the server already validated.
 */
export type RequestStatus =
  | 'pending'
  | 'assigned'
  | 'in_progress'
  | 'waiting_parts'
  | 'resolved'
  | 'closed'
  | 'rejected'
  | 'cancelled';

export type RequestPriority = 'low' | 'medium' | 'high' | 'critical';

/**
 * The statuses a client may ask for by name (P6-T6).
 *
 * `cancelled` is absent: cancellation has a fixed vocabulary of reasons and its
 * own route, so the board cannot be the way around it.
 */
export type RequestStatusTarget = Exclude<RequestStatus, 'cancelled'>;

export interface RequestSummary {
  id: string;
  code: string;
  title: string;
  status: RequestStatus;
  priority: RequestPriority;
  source: 'web' | 'staff';
  isEmergency: boolean;
  propertyId: string;
  unitId: string | null;
  categoryId: string | null;
  assetId: string | null;
  requesterMemberId: string;
  requesterName: string;
  version: number;
  reopenCount: number;
  closedAt: string | null;
  cancelledReason: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * The service level, or `null` when the tenant has no policy (P7-T5).
   *
   * Optional because the server leaves it out of rows it did not resolve a badge for
   * (the `related` list on a detail page). Absent and `null` are different claims: one
   * means "not looked up", the other "no policy", and a badge that rendered both as
   * nothing would be guessing.
   *
   * Imported as a type from the SLA feature rather than redeclared: two shapes for one
   * server field is how a field gets renamed in one place and rendered stale in the
   * other.
   */
  sla?: SlaBadge | null;
}

export interface RequestDetail extends RequestSummary {
  description: string;
}

export interface RequestListResponse {
  data: RequestSummary[];
  nextCursor: string | null;
}

export interface RequestDetailResponse {
  request: RequestDetail;
  related: RequestSummary[];
}

export interface RequestComment {
  id: string;
  requestId: string;
  authorMemberId: string;
  authorName: string;
  body: string;
  visibility: 'public' | 'internal';
  createdAt: string;
}

export interface ActivityEvent {
  id: string;
  requestId: string;
  type: string;
  actorMemberId: string | null;
  actorName: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface RequestListQuery {
  cursor?: string;
  limit?: number;
  status?: RequestStatus;
  priority?: RequestPriority;
  q?: string;
  mine?: boolean;
  propertyId?: string;
  unitId?: string;
}

export interface CreateRequestInput {
  propertyId: string;
  unitId?: string;
  categoryId?: string;
  title: string;
  description: string;
  isEmergency?: boolean;
}

export interface PresignedUpload {
  uploadId: string;
  uploadUrl: string;
  expiresAt: string;
}

/** A category, as the picker needs it (flattened by the caller). */
export interface CategoryNode {
  id: string;
  parentId: string | null;
  nameAr: string;
  nameEn: string;
  defaultPriority: RequestPriority;
  effectiveDisabled: boolean;
  children: CategoryNode[];
}

export interface AttachmentSummary {
  id: string;
  originalName: string;
  contentType: string;
  byteSize: number;
  url: string;
  expiresAt: string;
}

function asQuery(query: RequestListQuery): Record<string, QueryValue> {
  return {
    cursor: query.cursor,
    limit: query.limit,
    status: query.status,
    priority: query.priority,
    q: query.q,
    mine: query.mine === undefined ? undefined : String(query.mine),
    propertyId: query.propertyId,
    unitId: query.unitId,
  };
}

export const requestsApi = {
  list: (organizationId: string, query: RequestListQuery = {}) =>
    api.get<RequestListResponse>(`/organizations/${organizationId}/maintenance-requests`, {
      query: asQuery(query),
    }),

  create: (organizationId: string, input: CreateRequestInput) =>
    api.post<RequestDetailResponse>(`/organizations/${organizationId}/maintenance-requests`, {
      body: input,
    }),

  detail: (organizationId: string, requestId: string) =>
    api.get<RequestDetailResponse>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}`,
    ),

  update: (
    organizationId: string,
    requestId: string,
    input: { title?: string; description?: string; priority?: RequestPriority; version?: number },
  ) =>
    api.patch<RequestDetailResponse>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}`,
      { body: input },
    ),

  /**
   * One move along the status table.
   *
   * `version` travels with it: the board may have been rendered minutes ago, and
   * the second dispatcher to drag a card must lose rather than overwrite.
   */
  setStatus: (
    organizationId: string,
    requestId: string,
    input: { status: RequestStatusTarget; version: number; reason?: string },
  ) =>
    api.post<RequestDetailResponse>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/status`,
      { body: input },
    ),

  cancel: (organizationId: string, requestId: string, reason: string) =>
    api.post<RequestDetailResponse>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/cancel`,
      { body: { reason } },
    ),

  reopen: (organizationId: string, requestId: string, reason: string) =>
    api.post<RequestDetailResponse>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/reopen`,
      { body: { reason } },
    ),

  comments: (organizationId: string, requestId: string, limit = 50) =>
    api.get<{ data: RequestComment[]; nextCursor: string | null }>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/comments`,
      { query: { limit } },
    ),

  addComment: (
    organizationId: string,
    requestId: string,
    input: { body: string; visibility?: 'public' | 'internal' },
  ) =>
    api.post<RequestComment>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/comments`,
      { body: input },
    ),

  activity: (organizationId: string, requestId: string, limit = 50) =>
    api.get<{ data: ActivityEvent[]; nextCursor: string | null }>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/activity`,
      { query: { limit } },
    ),

  presignUpload: (
    organizationId: string,
    input: { fileName: string; contentType: string; byteSize: number },
  ) =>
    api.post<PresignedUpload>(`/organizations/${organizationId}/uploads/presign`, {
      body: input,
    }),

  /**
   * Sends the bytes to the route the server named.
   *
   * Deliberately not the `api` client: that one sets a JSON content type and
   * parses a body, and the upload is neither. The session cookie still travels
   * (`credentials: 'include'`), which is what authorises it.
   */
  uploadBytes: async (uploadUrl: string, file: File): Promise<void> => {
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    if (!response.ok) throw new Error(`upload failed: ${response.status}`);
  },

  attach: (organizationId: string, requestId: string, uploadId: string) =>
    api.post<{ id: string; requestId: string }>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/attachments`,
      { body: { uploadId } },
    ),

  attachmentUrl: (organizationId: string, attachmentId: string) =>
    api.get<{ url: string; expiresAt: string }>(
      `/organizations/${organizationId}/attachments/${attachmentId}/url`,
    ),

  /** The category tree a request is filed under; disabled branches are absent. */
  categories: (organizationId: string) =>
    api.get<{ data: CategoryNode[] }>(`/organizations/${organizationId}/categories`, {
      query: { available: 'true' },
    }),

  attachments: (organizationId: string, requestId: string) =>
    api.get<{ data: AttachmentSummary[] }>(
      `/organizations/${organizationId}/maintenance-requests/${requestId}/attachments`,
    ),
};
