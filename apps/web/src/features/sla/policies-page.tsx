import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, History } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import { useSlaMutations, useSlaPolicies } from './use-sla';

import type { SlaPolicy } from './sla-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';
import { translateError } from '@/lib/form-errors';

const createSchema = z
  .object({
    name: z.string().trim().min(1, 'sla.formNameRequired').max(80),
    responseMinutes: z.coerce.number().int().min(1).max(43_200),
    resolutionMinutes: z.coerce.number().int().min(1).max(129_600),
    pauseOnParts: z.boolean(),
  })
  .refine((value) => value.resolutionMinutes >= value.responseMinutes, {
    // The same rule the server enforces, said in the same place the person can fix
    // it. A form that submits a value the API will reject is a form that wastes a
    // round trip and an explanation.
    message: 'sla.responseMustPrecedeResolution',
    path: ['resolutionMinutes'],
  });

type CreateValues = z.infer<typeof createSchema>;

/**
 * SLA policy settings (P7-T5).
 *
 * Two product decisions are visible in this screen and worth naming:
 *
 *  - **Editing is "save as new version".** The button says so, and the note under it
 *    says what happens to running requests, because "edit" is the word that would
 *    make a manager expect the change to apply retroactively. It does not, and that
 *    is the feature: a request that breached under the old terms is not un-breached
 *    by relaxing them afterwards.
 *  - **Superseded versions stay listed.** They are the record of what the target used
 *    to be, so a past breach remains explainable a year later.
 */
export default function SlaPoliciesPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const policies = useSlaPolicies(organizationId);
  const { createPolicy, createVersion } = useSlaMutations(organizationId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<SlaPolicy | null>(null);

  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', responseMinutes: 60, resolutionMinutes: 240, pauseOnParts: true },
  });

  const openCreate = () => {
    setEditing(null);
    form.reset({ name: '', responseMinutes: 60, resolutionMinutes: 240, pauseOnParts: true });
    setDialogOpen(true);
  };

  const openEdit = (policy: SlaPolicy) => {
    setEditing(policy);
    form.reset({
      name: policy.name,
      responseMinutes: policy.responseMinutes,
      resolutionMinutes: policy.resolutionMinutes,
      pauseOnParts: policy.pauseStatuses.includes('waiting_parts'),
    });
    setDialogOpen(true);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      if (editing === null) {
        await createPolicy.mutateAsync({
          name: values.name,
          responseMinutes: values.responseMinutes,
          resolutionMinutes: values.resolutionMinutes,
          pauseStatuses: values.pauseOnParts ? ['waiting_parts'] : [],
        });
      } else {
        // The name is not sent: it identifies the chain, and renaming it would start
        // a new one with no history behind it.
        await createVersion.mutateAsync({
          policyId: editing.id,
          input: {
            responseMinutes: values.responseMinutes,
            resolutionMinutes: values.resolutionMinutes,
            pauseStatuses: values.pauseOnParts ? ['waiting_parts'] : [],
          },
        });
      }
      setDialogOpen(false);
      toast.success(t('sla.saved'));
    } catch (error) {
      // Mapped through the code, like every other screen: the API's prose is
      // Arabic-only and is written for the log, not for the English interface.
      toast.error(t(errorMessageKey(error)));
    }
  });

  const rows = policies.data?.data ?? [];

  return (
    <Page
      title={t('sla.title')}
      description={t('sla.description')}
      actions={
        <Button onClick={openCreate}>
          <Plus aria-hidden="true" className="size-4" />
          {t('sla.new')}
        </Button>
      }
    >
      <Card>
        {policies.isPending ? (
          <div className="space-y-2 p-4" aria-busy="true">
            {[0, 1].map((index) => (
              <div
                key={index}
                className="h-16 animate-pulse rounded-md bg-[var(--color-surface-raised)]"
              />
            ))}
          </div>
        ) : policies.isError ? (
          // A failed read used to render the empty state, telling an operator with
          // configured policies that they had none.
          <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium">{t('state.error')}</p>
            <Button variant="secondary" onClick={() => void policies.refetch()}>
              {t('actions.retry')}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium">{t('sla.empty')}</p>
            <p className="mt-1 text-xs text-[var(--color-ink-muted)]">{t('sla.emptyHint')}</p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {rows.map((policy) => (
              <li key={policy.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium" dir="auto">
                      {policy.name}
                    </span>
                    <Badge tone={policy.isActive ? 'success' : 'neutral'}>
                      {policy.isActive ? t('sla.active') : t('sla.superseded')}
                    </Badge>
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--color-ink-muted)]">
                      <History aria-hidden="true" className="size-3" />
                      {t('sla.version')} {policy.version}
                    </span>
                    <Badge tone="neutral">
                      {policy.categoryId === null ? t('sla.defaultScope') : t('sla.categoryScope')}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
                    {t('sla.responseMinutes')}:{' '}
                    {t('sla.unitMinutes', { count: policy.responseMinutes })} ·{' '}
                    {t('sla.resolutionMinutes')}:{' '}
                    {t('sla.unitMinutes', { count: policy.resolutionMinutes })}
                  </p>
                </div>
                {policy.isActive ? (
                  <Button variant="secondary" onClick={() => openEdit(policy)}>
                    {t('sla.createVersion')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={editing === null ? t('sla.new') : t('sla.createVersion')}
      >
        <form
          // `void` at the call site: `handleSubmit` returns a promise, and an event
          // handler's return value is ignored — passing the promise directly is how a
          // rejection ends up unhandled instead of reaching the toast below.
          onSubmit={(event) => {
            void onSubmit(event);
          }}
          className="space-y-4"
          noValidate
        >
          <Field
            label={t('sla.formName')}
            error={translateError(form.formState.errors.name?.message, t)}
          >
            {(control) => (
              <Input {...control} {...form.register('name')} disabled={editing !== null} />
            )}
          </Field>

          <Field
            label={t('sla.responseMinutes')}
            error={translateError(form.formState.errors.responseMinutes?.message, t)}
          >
            {(control) => (
              <Input {...control} type="number" min={1} {...form.register('responseMinutes')} />
            )}
          </Field>

          <Field
            label={t('sla.resolutionMinutes')}
            error={translateError(form.formState.errors.resolutionMinutes?.message, t)}
          >
            {(control) => (
              <Input {...control} type="number" min={1} {...form.register('resolutionMinutes')} />
            )}
          </Field>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...form.register('pauseOnParts')} />
            {t('sla.pauseStatuses')}
          </label>

          {editing !== null ? (
            <p className="rounded-md bg-[var(--color-surface-raised)] p-3 text-xs text-[var(--color-ink-muted)]">
              {t('sla.versionNote', {
                version: editing.version + 1,
                previous: editing.version,
              })}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDialogOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {editing === null ? t('sla.new') : t('sla.createVersion')}
            </Button>
          </div>
        </form>
      </Dialog>
    </Page>
  );
}
