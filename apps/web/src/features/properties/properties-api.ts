import type { QueryValue } from '@/lib/api';

import { api } from '@/lib/http';

/**
 * The property hierarchy calls, typed once.
 *
 * Types are declared here rather than imported from `@fixflow/contracts` for the
 * same reason `auth-api.ts` does it: importing the package would pull the Zod
 * validators into the browser bundle to describe data the server has already
 * validated. The shapes mirror the contract, and the contract is what the server
 * enforces — the duplication is a type-only cost, not a second source of truth.
 */

export type UnitStatus = 'vacant' | 'occupied';
export type UnitMemberRelation = 'owner' | 'tenant' | 'occupant';

export interface PropertySummary {
  id: string;
  name: string;
  code: string;
  address: string | null;
  city: string | null;
  deletedAt: string | null;
  createdAt: string;
}

export interface BuildingSummary {
  id: string;
  propertyId: string;
  name: string;
  floors: number | null;
  unitCount: number;
  deletedAt: string | null;
  createdAt: string;
}

export interface UnitSummary {
  id: string;
  buildingId: string;
  label: string;
  floor: number;
  bedrooms: number | null;
  status: UnitStatus;
  deletedAt: string | null;
  createdAt: string;
}

export interface UnitMemberSummary {
  id: string;
  memberId: string;
  name: string;
  relation: UnitMemberRelation;
  isPrimary: boolean;
}

export interface UnitAssetSummary {
  id: string;
  category: string;
  name: string;
  serial: string | null;
  status: 'active' | 'retired';
}

export interface PropertyListResponse {
  data: PropertySummary[];
  nextCursor: string | null;
}

export interface PropertyDetailResponse {
  property: PropertySummary;
  buildings: BuildingSummary[];
}

export interface BuildingUnitsResponse {
  data: UnitSummary[];
}

export interface UnitDetailResponse {
  unit: UnitSummary;
  property: PropertySummary;
  building: BuildingSummary;
  members: UnitMemberSummary[];
  assets: UnitAssetSummary[];
}

export interface PropertyListQuery {
  cursor?: string;
  limit?: number;
  q?: string;
  city?: string;
  includeDeleted?: boolean;
}

export interface CreatePropertyInput {
  name: string;
  code: string;
  address?: string;
  city?: string;
}

export interface CreateBuildingInput {
  name: string;
  floors?: number;
}

export interface CreateUnitInput {
  label: string;
  floor?: number;
  bedrooms?: number;
}

export interface AddUnitMemberInput {
  memberId: string;
  relation?: UnitMemberRelation;
  isPrimary?: boolean;
}

/** The client turns `undefined` into "not sent", so a filter is either present or absent. */
function asQuery(query: PropertyListQuery): Record<string, QueryValue> {
  return {
    cursor: query.cursor,
    limit: query.limit,
    q: query.q,
    city: query.city,
    includeDeleted: query.includeDeleted === undefined ? undefined : String(query.includeDeleted),
  };
}

export const propertiesApi = {
  list: (organizationId: string, query: PropertyListQuery = {}) =>
    api.get<PropertyListResponse>(`/organizations/${organizationId}/properties`, {
      query: asQuery(query),
    }),

  create: (organizationId: string, input: CreatePropertyInput) =>
    api.post<PropertySummary>(`/organizations/${organizationId}/properties`, { body: input }),

  detail: (organizationId: string, propertyId: string) =>
    api.get<PropertyDetailResponse>(`/organizations/${organizationId}/properties/${propertyId}`),

  remove: (organizationId: string, propertyId: string) =>
    api.delete<void>(`/organizations/${organizationId}/properties/${propertyId}`),

  restore: (organizationId: string, propertyId: string) =>
    api.post<{ property: PropertySummary }>(
      `/organizations/${organizationId}/properties/${propertyId}/restore`,
    ),

  addBuilding: (organizationId: string, propertyId: string, input: CreateBuildingInput) =>
    api.post<BuildingSummary>(
      `/organizations/${organizationId}/properties/${propertyId}/buildings`,
      { body: input },
    ),

  listUnits: (organizationId: string, buildingId: string) =>
    api.get<BuildingUnitsResponse>(
      `/organizations/${organizationId}/buildings/${buildingId}/units`,
    ),

  addUnit: (organizationId: string, buildingId: string, input: CreateUnitInput) =>
    api.post<UnitSummary>(`/organizations/${organizationId}/buildings/${buildingId}/units`, {
      body: input,
    }),

  unitDetail: (organizationId: string, unitId: string) =>
    api.get<UnitDetailResponse>(`/organizations/${organizationId}/units/${unitId}`),

  addMember: (organizationId: string, unitId: string, input: AddUnitMemberInput) =>
    api.post<UnitMemberSummary>(`/organizations/${organizationId}/units/${unitId}/members`, {
      body: input,
    }),

  removeMember: (organizationId: string, unitId: string, unitMemberId: string) =>
    api.delete<void>(`/organizations/${organizationId}/units/${unitId}/members/${unitMemberId}`),
};
