import { zodResolver } from '@hookform/resolvers/zod';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { Archive, Plus } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import { useAssetMutations, useAssets } from './use-assets';

import type { AssetListQuery, AssetStatus, AssetSummary } from './assets-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { useProperties } from '@/features/properties/use-properties';

const columnHelper = createColumnHelper<AssetSummary>();

const createSchema = z.object({
  name: z.string().trim().min(1, 'assets.form.nameRequired').max(120),
  category: z.string().trim().min(1, 'assets.form.categoryRequired').max(60),
  propertyId: z.string().uuid('assets.form.propertyRequired'),
  serial: z.string().trim().max(80).optional(),
});

type CreateValues = z.infer<typeof createSchema>;

/**
 * The asset inventory (P4-T3's API, reachable at last).
 *
 * Four decisions worth naming:
 *
 *  - **Filtering is the server's job.** The search box sends `q` rather than
 *    filtering the loaded page, because the list is cursor-paged: a client-side
 *    filter would search the twenty-five rows that happen to be loaded and report
 *    "no such asset" for the rest.
 *  - **Retiring is not deleting.** Retiring keeps the row and its history and only
 *    takes the asset out of the pickers used to open new requests. The button says
 *    "retire", never "delete", because that is what the server does.
 *  - **A retired asset stays visible here.** The screen has a status filter so an
 *    operator can find what went out of service; the *picker* is the place that
 *    hides it.
 *  - **The property name is resolved from a second query.** The API returns
 *    `propertyId`, and a table of UUIDs is not an inventory; the property list is
 *    already cached for the rest of the app, so mapping ids to names costs one
 *    request, not one per row.
 */
export default function AssetsPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();

  // The applied query, separate from what is typed: a refetch per keystroke is how
  // a paged table starts flickering under the cursor.
  const [applied, setApplied] = useState<AssetListQuery>({});
  const [searchDraft, setSearchDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState<AssetStatus | ''>('');

  const list = useAssets(organizationId, applied);
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.data) ?? [], [list.data]);

  // The property list, capped at what a picker needs. It is also what turns a
  // property id into a name in the table.
  const properties = useProperties(organizationId, { limit: 100 });
  const propertyNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const property of properties.data?.pages.flatMap((page) => page.data) ?? []) {
      map.set(property.id, property.name);
    }
    return map;
  }, [properties.data]);

  const mutations = useAssetMutations(organizationId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', category: '', propertyId: '', serial: '' },
  });

  const retireAsset = mutations.retireAsset.mutate;

  const onRetire = useCallback(
    (asset: AssetSummary): void => {
      retireAsset(asset.id, {
        onSuccess: () => {
          toast.success(t('assets.retired', { name: asset.name }));
        },
        onError: () => {
          // Already retired (409) or not permitted: the list already shows the truth.
          toast.error(t('state.error'));
        },
      });
    },
    [retireAsset, t],
  );

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', {
        header: () => t('assets.form.name'),
        cell: (info) => (
          <span className="font-medium text-[var(--color-ink)]">{info.getValue()}</span>
        ),
      }),
      columnHelper.accessor('category', {
        header: () => t('assets.form.category'),
        cell: (info) => info.getValue(),
      }),
      columnHelper.accessor('serial', {
        header: () => t('assets.form.serial'),
        cell: (info) =>
          info.getValue() ?? <span className="text-[var(--color-ink-subtle)]">—</span>,
      }),
      columnHelper.accessor('propertyId', {
        header: () => t('assets.form.property'),
        cell: (info) =>
          propertyNames.get(info.getValue()) ?? (
            <span className="text-[var(--color-ink-subtle)]">—</span>
          ),
      }),
      columnHelper.accessor('status', {
        header: () => t('assets.status.label'),
        cell: (info) => <AssetStatusBadge status={info.getValue()} />,
      }),
      columnHelper.display({
        id: 'actions',
        header: () => <span className="sr-only">{t('assets.actions')}</span>,
        cell: (info) => {
          const asset = info.row.original;
          // Nothing to do to a retired asset here: reactivating it is not a route
          // the API offers, and a disabled button would only suggest it does.
          if (asset.status === 'retired') return null;

          return (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('assets.retireLabel', { name: asset.name })}
              onClick={() => {
                onRetire(asset);
              }}
            >
              <Archive aria-hidden="true" />
            </Button>
          );
        },
      }),
    ],
    [t, propertyNames, onRetire],
  );

  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel() });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await mutations.createAsset.mutateAsync({
        name: values.name,
        category: values.category,
        propertyId: values.propertyId,
        ...(values.serial ? { serial: values.serial } : {}),
      });
      toast.success(t('assets.created', { name: values.name }));
      setDialogOpen(false);
      form.reset();
    } catch {
      // The dialog stays open with the typed values; the toast explains why.
      toast.error(t('state.error'));
    }
  });

  const propertyOptions = properties.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <Page
      title={t('nav.assets')}
      description={t('assets.description')}
      actions={
        <Button onClick={() => setDialogOpen(true)} disabled={organizationId === undefined}>
          <Plus aria-hidden="true" />
          {t('assets.new')}
        </Button>
      }
    >
      <Card className="overflow-hidden">
        <form
          className="flex flex-wrap items-end gap-3 border-b border-[var(--color-border)] p-4"
          onSubmit={(event) => {
            event.preventDefault();
            setApplied({
              ...(searchDraft.trim() ? { q: searchDraft.trim() } : {}),
              ...(statusDraft ? { status: statusDraft } : {}),
            });
          }}
        >
          <label className="flex flex-1 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('actions.search')}</span>
            <Input
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={t('assets.searchPlaceholder')}
              aria-label={t('assets.searchPlaceholder')}
            />
          </label>
          <label className="flex w-44 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('assets.status.label')}</span>
            <select
              value={statusDraft}
              onChange={(event) => setStatusDraft(event.target.value as AssetStatus | '')}
              aria-label={t('assets.anyStatus')}
              className="h-9 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-sm"
            >
              <option value="">{t('assets.anyStatus')}</option>
              <option value="active">{t('assets.status.active')}</option>
              <option value="retired">{t('assets.status.retired')}</option>
            </select>
          </label>
          <Button type="submit" variant="secondary">
            {t('actions.filter')}
          </Button>
        </form>

        {list.isPending ? (
          <p className="p-6 text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
        ) : list.isError ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium text-[var(--color-ink)]">{t('state.error')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.errorHint')}</p>
            <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
              {t('state.retry')}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium text-[var(--color-ink)]">{t('assets.empty')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('assets.emptyHint')}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] text-start">
                  {table.getHeaderGroups()[0]?.headers.map((header) => (
                    <th
                      key={header.id}
                      scope="col"
                      className="px-4 py-2 text-start text-xs font-medium text-[var(--color-ink-muted)]"
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="border-b border-[var(--color-border)] last:border-0">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-4 py-3 align-middle">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {list.hasNextPage ? (
          <div className="border-t border-[var(--color-border)] p-3 text-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
            >
              {list.isFetchingNextPage ? t('state.loading') : t('assets.loadMore')}
            </Button>
          </div>
        ) : null}
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={t('assets.new')}
        description={t('assets.form.createHint')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button onClick={() => void onSubmit()} disabled={form.formState.isSubmitting}>
              {t('actions.create')}
            </Button>
          </>
        }
      >
        <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
          <Field
            label={t('assets.form.name')}
            error={
              form.formState.errors.name ? t(form.formState.errors.name.message ?? '') : undefined
            }
            required
          >
            {(controlProps) => (
              <Input
                id={controlProps.id}
                aria-describedby={controlProps['aria-describedby']}
                {...form.register('name')}
              />
            )}
          </Field>
          <Field
            label={t('assets.form.category')}
            hint={t('assets.form.categoryHint')}
            error={
              form.formState.errors.category
                ? t(form.formState.errors.category.message ?? '')
                : undefined
            }
            required
          >
            {(controlProps) => (
              <Input
                id={controlProps.id}
                aria-describedby={controlProps['aria-describedby']}
                {...form.register('category')}
              />
            )}
          </Field>
          <Field
            label={t('assets.form.property')}
            error={
              form.formState.errors.propertyId
                ? t(form.formState.errors.propertyId.message ?? '')
                : undefined
            }
            required
          >
            {(controlProps) => (
              <select
                id={controlProps.id}
                aria-describedby={controlProps['aria-describedby']}
                className="h-9 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-sm"
                {...form.register('propertyId')}
              >
                <option value="">{t('assets.form.propertyPlaceholder')}</option>
                {propertyOptions.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('assets.form.serial')} hint={t('assets.form.serialHint')}>
            {(controlProps) => (
              <Input
                id={controlProps.id}
                aria-describedby={controlProps['aria-describedby']}
                {...form.register('serial')}
              />
            )}
          </Field>
        </form>
      </Dialog>
    </Page>
  );
}

/**
 * Retired and active, told apart by word *and* tone.
 *
 * Not a request status badge: a retired lift is not "closed", and reusing the
 * request vocabulary here would make an inventory row read like a job.
 */
function AssetStatusBadge({ status }: { status: AssetStatus }) {
  const { t } = useTranslation();

  return (
    <Badge tone={status === 'active' ? 'success' : 'warning'}>
      {status === 'active' ? t('assets.status.active') : t('assets.status.retired')}
    </Badge>
  );
}
