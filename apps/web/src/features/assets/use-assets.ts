import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { assetsApi, type AssetListQuery } from './assets-api';

/**
 * Query keys for assets.
 *
 * The organization id is part of every key for the same reason it is on the
 * property keys: a key without the tenant would let one organization's cached
 * assets be served after switching to another.
 */
export const assetKeys = {
  all: ['assets'] as const,
  list: (organizationId: string, query: AssetListQuery) =>
    ['assets', organizationId, 'list', query] as const,
  detail: (organizationId: string, assetId: string) =>
    ['assets', organizationId, 'detail', assetId] as const,
};

/**
 * The asset list, page by page.
 *
 * Cursor-paged for the same reason the property list is: "the next page" is
 * everything older than the last row already on screen, which cannot skip a row
 * when a colleague adds equipment while the page is open.
 */
export function useAssets(organizationId: string | undefined, query: AssetListQuery) {
  return useInfiniteQuery({
    queryKey: assetKeys.list(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      assetsApi.list(organizationId as string, {
        ...query,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/**
 * Mutations.
 *
 * Each invalidates the whole `assets` tree, not one key: retiring an asset also
 * changes what the request form and the unit page offer as "which asset is this
 * about", and those read the same rows through different queries.
 */
export function useAssetMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: assetKeys.all });

  const createAsset = useMutation({
    mutationFn: (input: Parameters<typeof assetsApi.create>[1]) => assetsApi.create(org, input),
    onSuccess: invalidate,
  });

  const retireAsset = useMutation({
    mutationFn: (assetId: string) => assetsApi.retire(org, assetId),
    onSuccess: invalidate,
  });

  return { createAsset, retireAsset };
}
