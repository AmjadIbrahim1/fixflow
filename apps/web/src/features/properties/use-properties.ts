import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { propertiesApi, type PropertyListQuery } from './properties-api';

/**
 * Query keys and hooks for the property hierarchy.
 *
 * Every key starts with the resource and carries the organization id, because a
 * key that omits the tenant would let a cached list from one organization be
 * served to another after a sign-in — the client-side twin of the cross-tenant
 * leak the server's RLS policies exist to prevent.
 */
export const propertyKeys = {
  all: ['properties'] as const,
  list: (organizationId: string, query: PropertyListQuery) =>
    ['properties', organizationId, 'list', query] as const,
  detail: (organizationId: string, propertyId: string) =>
    ['properties', organizationId, 'detail', propertyId] as const,
  units: (organizationId: string, buildingId: string) =>
    ['properties', organizationId, 'units', buildingId] as const,
  unit: (organizationId: string, unitId: string) =>
    ['properties', organizationId, 'unit', unitId] as const,
};

/**
 * The property list, page by page.
 *
 * Infinite rather than offset-paged because the API pages by **cursor**: the next
 * page is "everything older than the last row I have", which cannot skip a row
 * when a colleague creates a property while the list is open (Q62). Appending
 * pages rather than replacing them also means "load more" never blanks the table.
 */
export function useProperties(organizationId: string | undefined, query: PropertyListQuery) {
  return useInfiniteQuery({
    queryKey: propertyKeys.list(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      propertiesApi.list(organizationId as string, {
        ...query,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useProperty(organizationId: string | undefined, propertyId: string | undefined) {
  return useQuery({
    queryKey: propertyKeys.detail(organizationId ?? 'none', propertyId ?? 'none'),
    enabled: organizationId !== undefined && propertyId !== undefined,
    queryFn: () => propertiesApi.detail(organizationId as string, propertyId as string),
  });
}

export function useBuildingUnits(organizationId: string | undefined, buildingId: string) {
  return useQuery({
    queryKey: propertyKeys.units(organizationId ?? 'none', buildingId),
    enabled: organizationId !== undefined,
    queryFn: () => propertiesApi.listUnits(organizationId as string, buildingId),
  });
}

export function useUnit(organizationId: string | undefined, unitId: string | undefined) {
  return useQuery({
    queryKey: propertyKeys.unit(organizationId ?? 'none', unitId ?? 'none'),
    enabled: organizationId !== undefined && unitId !== undefined,
    queryFn: () => propertiesApi.unitDetail(organizationId as string, unitId as string),
  });
}

/**
 * Mutations.
 *
 * Each one invalidates the whole `properties` tree rather than one key: creating a
 * unit changes a building's `unitCount`, and linking a member changes the unit's
 * status — the parent's numbers are derived, so a targeted invalidation would
 * leave a stale count on screen.
 */
export function usePropertyMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: propertyKeys.all });

  const createProperty = useMutation({
    mutationFn: (input: Parameters<typeof propertiesApi.create>[1]) =>
      propertiesApi.create(org, input),
    onSuccess: invalidate,
  });

  const deleteProperty = useMutation({
    mutationFn: (propertyId: string) => propertiesApi.remove(org, propertyId),
    onSuccess: invalidate,
  });

  const restoreProperty = useMutation({
    mutationFn: (propertyId: string) => propertiesApi.restore(org, propertyId),
    onSuccess: invalidate,
  });

  const addBuilding = useMutation({
    mutationFn: (variables: {
      propertyId: string;
      input: Parameters<typeof propertiesApi.addBuilding>[2];
    }) => propertiesApi.addBuilding(org, variables.propertyId, variables.input),
    onSuccess: invalidate,
  });

  const addUnit = useMutation({
    mutationFn: (variables: {
      buildingId: string;
      input: Parameters<typeof propertiesApi.addUnit>[2];
    }) => propertiesApi.addUnit(org, variables.buildingId, variables.input),
    onSuccess: invalidate,
  });

  const removeMember = useMutation({
    mutationFn: (variables: { unitId: string; unitMemberId: string }) =>
      propertiesApi.removeMember(org, variables.unitId, variables.unitMemberId),
    onSuccess: invalidate,
  });

  return {
    createProperty,
    deleteProperty,
    restoreProperty,
    addBuilding,
    addUnit,
    removeMember,
  };
}
