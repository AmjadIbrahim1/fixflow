import { CalendarClock, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  flattenCategories,
  usePreventiveMutations,
  usePreventiveSchedules,
  useScheduleCategories,
} from './use-preventive';

import type { PreventiveMode, PreventiveScheduleRow } from './preventive-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { useProperties } from '@/features/properties/use-properties';
import { errorMessageKey } from '@/lib/api-errors';

/**
 * Preventive maintenance (P10-T5).
 *
 * The screen is a plan, not a queue: it says **what** is serviced at **which**
 * property, on **which cadence**, and when it next fires. The generated requests
 * and work orders belong to the request queue, where they are indistinguishable
 * from any other work — which is the point, because a technician should not need a
 * second inbox.
 *
 * Two states deserve words rather than a blank cell:
 *
 *  - `nextRunAt === null` on a `from_completion` schedule means "waiting for the
 *    job it generated to finish", not "never".
 *  - `lastRun === null` means the schedule has not fired yet — which is what a
 *    brand-new plan looks like, and what a paused one looks like forever.
 *
 * The cadence is entered in days and the mode is chosen, because those are the two
 * questions the generator asks. There is no "run now" button: generation belongs to
 * the worker's sweep, and a second entry point is the one that forgets the lock.
 */
export default function PreventivePage() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith('ar') ? 'ar' : 'en';
  const organizationId = useActiveOrganizationId();
  const schedules = usePreventiveSchedules(organizationId);
  const categories = useScheduleCategories(organizationId);
  const properties = useProperties(organizationId, { limit: 100 });
  const { createSchedule, updateSchedule, removeSchedule } = usePreventiveMutations(organizationId);

  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [mode, setMode] = useState<PreventiveMode>('fixed_interval');
  const [intervalDays, setIntervalDays] = useState('30');
  const [formError, setFormError] = useState<string | null>(null);

  const rows = schedules.data?.data ?? [];
  const propertyOptions = properties.data?.pages.flatMap((page) => page.data) ?? [];
  const categoryOptions = flattenCategories(categories.data?.data ?? [], locale);

  const openCreate = () => {
    setCreating(true);
    setTitle('');
    setDescription('');
    setPropertyId(propertyOptions[0]?.id ?? '');
    setCategoryId('');
    setMode('fixed_interval');
    setIntervalDays('30');
    setFormError(null);
  };

  const submit = async () => {
    const days = Number.parseInt(intervalDays, 10);

    if (title.trim().length === 0) {
      setFormError('preventive.errors.titleRequired');
      return;
    }
    if (description.trim().length === 0) {
      setFormError('preventive.errors.descriptionRequired');
      return;
    }
    if (propertyId === '') {
      setFormError('preventive.errors.propertyRequired');
      return;
    }
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      setFormError('preventive.errors.intervalRange');
      return;
    }

    try {
      await createSchedule.mutateAsync({
        title: title.trim(),
        description: description.trim(),
        propertyId,
        ...(categoryId === '' ? {} : { categoryId }),
        mode,
        intervalDays: days,
      });
      toast.success(t('preventive.saved'));
      setCreating(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const toggleActive = async (schedule: PreventiveScheduleRow) => {
    try {
      await updateSchedule.mutateAsync({
        scheduleId: schedule.id,
        input: { isActive: !schedule.isActive, version: schedule.version },
      });
      toast.success(t(schedule.isActive ? 'preventive.paused' : 'preventive.resumed'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const remove = async (schedule: PreventiveScheduleRow) => {
    try {
      await removeSchedule.mutateAsync(schedule.id);
      toast.success(t('preventive.removed'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  return (
    <Page
      title={t('preventive.title')}
      description={t('preventive.description')}
      actions={
        <Button onClick={openCreate}>
          <Plus aria-hidden="true" className="size-4" />
          {t('preventive.add')}
        </Button>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <CalendarClock aria-hidden="true" className="size-4" />
            {t('preventive.listTitle')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-[var(--color-muted-fg)]">{t('preventive.empty')}</p>
          ) : (
            <ul className="divide-y divide-[var(--color-border)]">
              {rows.map((schedule) => (
                <li
                  key={schedule.id}
                  className="flex flex-wrap items-start justify-between gap-3 py-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{schedule.title}</span>
                      <Badge tone={schedule.isActive ? 'success' : 'neutral'}>
                        {t(schedule.isActive ? 'preventive.active' : 'preventive.pausedBadge')}
                      </Badge>
                      <Badge tone="info">
                        {t(
                          schedule.mode === 'fixed_interval'
                            ? 'preventive.everyDays'
                            : 'preventive.fromCompletion',
                          { count: schedule.intervalDays },
                        )}
                      </Badge>
                    </div>
                    <p className="text-sm text-[var(--color-muted-fg)]">
                      {schedule.propertyName}
                      {schedule.unitLabel === null ? '' : ` · ${schedule.unitLabel}`}
                      {schedule.categoryNameAr === null
                        ? ''
                        : ` · ${locale === 'ar' ? schedule.categoryNameAr : schedule.categoryNameEn}`}
                    </p>
                    <p className="text-xs text-[var(--color-muted-fg)]">
                      {schedule.nextRunAt === null
                        ? t('preventive.waitingForCompletion')
                        : t('preventive.nextRun', { date: schedule.nextRunAt })}
                      {schedule.lastRun === null
                        ? ` · ${t('preventive.neverRan')}`
                        : ` · ${t('preventive.lastRun', {
                            code: schedule.lastRun.requestCode,
                            status: schedule.lastRun.workOrderStatus,
                          })}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void toggleActive(schedule)}
                    >
                      {t(schedule.isActive ? 'preventive.pause' : 'preventive.resume')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void remove(schedule)}>
                      {t('preventive.remove')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={creating}
        onOpenChange={(open) => setCreating(open)}
        title={t('preventive.add')}
        description={t('preventive.addDescription')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>
              {t('actions.cancel')}
            </Button>
            <Button onClick={() => void submit()}>{t('actions.save')}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label={t('preventive.fields.title')}
            error={formError === null ? undefined : t(formError)}
            required
          >
            {(control) => (
              <Input
                {...control}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('preventive.fields.description')} required>
            {(control) => (
              <Input
                {...control}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('preventive.fields.property')} required>
            {(control) => (
              <select
                {...control}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3"
                value={propertyId}
                onChange={(event) => setPropertyId(event.target.value)}
              >
                <option value="">{t('preventive.fields.propertyPlaceholder')}</option>
                {propertyOptions.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('preventive.fields.category')}>
            {(control) => (
              <select
                {...control}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3"
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
              >
                <option value="">{t('preventive.fields.categoryPlaceholder')}</option>
                {categoryOptions.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('preventive.fields.mode')} required>
            {(control) => (
              <select
                {...control}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3"
                value={mode}
                onChange={(event) =>
                  setMode(
                    event.target.value === 'from_completion' ? 'from_completion' : 'fixed_interval',
                  )
                }
              >
                <option value="fixed_interval">{t('preventive.modeFixed')}</option>
                <option value="from_completion">{t('preventive.modeFromCompletion')}</option>
              </select>
            )}
          </Field>
          <Field label={t('preventive.fields.interval')} required>
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={365}
                value={intervalDays}
                onChange={(event) => setIntervalDays(event.target.value)}
              />
            )}
          </Field>
        </div>
      </Dialog>
    </Page>
  );
}
