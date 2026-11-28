import type { QueryValue } from '@/lib/api';

import { api } from '@/lib/http';

/**
 * The asset calls, typed once.
 *
 * Types mirror `@fixflow/contracts` instead of importing it, for the reason the
 * property client gives: importing the contract package would ship the Zod
 * validators to the browser to describe data the server has already validated.
 * The server's schema stays the single source of truth; this is a type-only copy.
 */

export type AssetStatus = 'active' | 'retired';

export interface AssetSummary {
  id: string;
  propertyId: string;
  /** `null` for property-level equipment such as a lift or a generator. */
  unitId: string | null;
  category: string;
  name: string;
  serial: string | null;
  installedAt: string | null;
  status: AssetStatus;
  deletedAt: string | null;
  createdAt: string;
}

export interface AssetListResponse {
  data: AssetSummary[];
  nextCursor: string | null;
}

export interface AssetHistoryEntry {
  requestId: string;
  title: string;
  /** Stored verbatim: an old row keeps parsing after the lifecycle gains a status. */
  status: string;
  createdAt: string;
}

export interface AssetDetailResponse {
  asset: AssetSummary;
  history: AssetHistoryEntry[];
}

export interface AssetListQuery {
  cursor?: string;
  limit?: number;
  propertyId?: string;
  status?: AssetStatus;
  q?: string;
}

export interface CreateAssetInput {
  propertyId: string;
  unitId?: string;
  category: string;
  name: string;
  serial?: string;
  installedAt?: string;
}

/** The client turns `undefined` into "not sent", so a filter is either present or absent. */
function asQuery(query: AssetListQuery): Record<string, QueryValue> {
  return {
    cursor: query.cursor,
    limit: query.limit,
    propertyId: query.propertyId,
    status: query.status,
    q: query.q,
  };
}

export const assetsApi = {
  list: (organizationId: string, query: AssetListQuery = {}) =>
    api.get<AssetListResponse>(`/organizations/${organizationId}/assets`, {
      query: asQuery(query),
    }),

  detail: (organizationId: string, assetId: string) =>
    api.get<AssetDetailResponse>(`/organizations/${organizationId}/assets/${assetId}`),

  create: (organizationId: string, input: CreateAssetInput) =>
    api.post<AssetSummary>(`/organizations/${organizationId}/assets`, { body: input }),

  /**
   * Retiring is a verb, not `PATCH { status: 'retired' }`: the server answers `409`
   * when the asset is already out of service, and a caller should not have to know
   * that the way to take a lift out of service is to write a field.
   */
  retire: (organizationId: string, assetId: string) =>
    api.post<AssetSummary>(`/organizations/${organizationId}/assets/${assetId}/retire`),
};
