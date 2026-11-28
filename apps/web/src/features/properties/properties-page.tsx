import { zodResolver } from '@hookform/resolvers/zod';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';

import { usePropertyMutations, useProperties } from './use-properties';

import type { PropertySummary } from './properties-api';
import type { Language } from '@/lib/direction';

import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Field, Input } from '@/components/ui/primitives';
import { useMembership } from '@/features/auth/use-session';
import { formatDate } from '@/lib/format';

const columnHelper = createColumnHelper<PropertySummary>();

const createSchema = z.object({
  name: z.string().trim().min(1, 'properties.form.nameRequired').max(120),
  code: z
    .string()
    .trim()
    .min(1, 'properties.form.codeRequired')
    .max(32)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'properties.form.codeFormat'),
  city: z.string().trim().max(80).optional(),
  address: z.string().trim().max(300).optional(),
});

type CreateValues = z.infer<typeof createSchema>;

/**
 * The property list (P4-T4).
 *
 * Three decisions a reader might otherwise assume:
 *
 *  - **Filtering is the server's job.** The city and search boxes send `q`/`city`
 *    to the API rather than filtering the loaded page in the browser, because the
 *    list is paginated: a client-side filter would search only the twenty-five
 *    rows that happen to be loaded and quietly claim there are no others.
 *  - **Deleting is undoable, not confirmed.** A confirmation dialog asks a person
 *    to re-read their own decision; an undo window lets them take it back. The
 *    row disappears immediately and `restore` puts it back.
 *  - **Empty is a state, not an error.** "No properties yet" and "we could not
 *    load them" read differently and lead to different next actions.
 */
export default function PropertiesPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;

  const membership = useMembership(true);
  const organizationId = membership.data?.organization.id;

  // The applied query, separate from what is typed: every keystroke refetching a
  // paginated list is how a table starts flickering under the cursor.
  const [applied, setApplied] = useState<{ q?: string; city?: string }>({});
  const [searchDraft, setSearchDraft] = useState('');
  const [cityDraft, setCityDraft] = useState('');

  const list = useProperties(organizationId, applied);
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.data) ?? [], [list.data]);

  const mutations = usePropertyMutations(organizationId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', code: '', city: '', address: '' },
  });

  const removeProperty = mutations.deleteProperty.mutate;
  const restoreProperty = mutations.restoreProperty.mutate;

  /**
   * Deleting is undoable rather than confirmed: a confirmation asks a person to
   * re-read their own decision, while an undo window lets them take it back.
   */
  const onDelete = useCallback(
    (property: PropertySummary): void => {
      removeProperty(property.id, {
        onSuccess: () => {
          toast.success(t('properties.deleted', { name: property.name }), {
            action: {
              label: t('properties.undo'),
              onClick: () => {
                restoreProperty(property.id, {
                  onError: () => {
                    // The code may have been reused meanwhile; the server answers
                    // `RESTORE_CONFLICT` and the list already shows the truth.
                    toast.error(t('properties.restoreFailed'));
                  },
                });
              },
            },
          });
        },
        onError: () => {
          toast.error(t('state.error'));
        },
      });
    },
    [removeProperty, restoreProperty, t],
  );

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', {
        header: () => t('properties.form.name'),
        cell: (info) => (
          <Link
            to={`/app/properties/${info.row.original.id}`}
            className="font-medium text-[var(--color-primary)] underline-offset-4 hover:underline"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      columnHelper.accessor('code', {
        header: () => t('properties.form.code'),
        cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span>,
      }),
      columnHelper.accessor('city', {
        header: () => t('properties.form.city'),
        cell: (info) =>
          info.getValue() ?? <span className="text-[var(--color-ink-subtle)]">—</span>,
      }),
      columnHelper.accessor('createdAt', {
        header: () => t('properties.createdAt'),
        cell: (info) => (
          <span className="text-[var(--color-ink-muted)]">
            {formatDate(info.getValue(), language)}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'actions',
        header: () => <span className="sr-only">{t('properties.actions')}</span>,
        cell: (info) => (
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('properties.deleteLabel', { name: info.row.original.name })}
            onClick={() => {
              onDelete(info.row.original);
            }}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        ),
      }),
    ],
    [t, language, onDelete],
  );

  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await mutations.createProperty.mutateAsync({
        name: values.name,
        code: values.code,
        ...(values.city ? { city: values.city } : {}),
        ...(values.address ? { address: values.address } : {}),
      });
      toast.success(t('properties.created', { name: values.name }));
      setDialogOpen(false);
      form.reset();
    } catch {
      // The dialog stays open with the typed values; the banner below explains.
      toast.error(t('state.error'));
    }
  });

  const isInitialLoading = list.isPending;
  const hasError = list.isError;

  return (
    <Page
      title={t('nav.properties')}
      description={t('properties.description')}
      actions={
        <Button onClick={() => setDialogOpen(true)} disabled={organizationId === undefined}>
          <Plus aria-hidden="true" />
          {t('properties.new')}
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
              ...(cityDraft.trim() ? { city: cityDraft.trim() } : {}),
            });
          }}
        >
          <label className="flex flex-1 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('actions.search')}</span>
            <Input
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={t('properties.searchPlaceholder')}
              aria-label={t('properties.searchPlaceholder')}
            />
          </label>
          <label className="flex w-40 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('properties.form.city')}</span>
            <Input
              value={cityDraft}
              onChange={(event) => setCityDraft(event.target.value)}
              placeholder={t('properties.cityPlaceholder')}
              aria-label={t('properties.cityPlaceholder')}
            />
          </label>
          <Button type="submit" variant="secondary">
            {t('actions.filter')}
          </Button>
        </form>

        {isInitialLoading ? (
          <p className="p-6 text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
        ) : hasError ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium text-[var(--color-ink)]">{t('state.error')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.errorHint')}</p>
            <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
              {t('state.retry')}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium text-[var(--color-ink)]">{t('properties.empty')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('properties.emptyHint')}</p>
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
              {list.isFetchingNextPage ? t('state.loading') : t('properties.loadMore')}
            </Button>
          </div>
        ) : null}
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={t('properties.new')}
        description={t('properties.form.createHint')}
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
            label={t('properties.form.name')}
            error={
              form.formState.errors.name ? t(form.formState.errors.name.message ?? '') : undefined
            }
            required
          >
            {(controlProps) => <Input {...controlProps} {...form.register('name')} />}
          </Field>
          <Field
            label={t('properties.form.code')}
            hint={t('properties.form.codeHint')}
            error={
              form.formState.errors.code ? t(form.formState.errors.code.message ?? '') : undefined
            }
            required
          >
            {(controlProps) => <Input {...controlProps} {...form.register('code')} />}
          </Field>
          <Field label={t('properties.form.city')} error={undefined}>
            {(controlProps) => <Input {...controlProps} {...form.register('city')} />}
          </Field>
          <Field label={t('properties.form.address')} error={undefined}>
            {(controlProps) => <Input {...controlProps} {...form.register('address')} />}
          </Field>
        </form>
      </Dialog>
    </Page>
  );
}
