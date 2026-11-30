import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES } from '@fixflow/shared';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { useNotificationPreferences, useUpdateNotificationPreferences } from './use-notifications';

import type { NotificationChannel, NotificationType } from '@fixflow/shared';

import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { useActiveOrganizationId } from '@/features/auth/use-session';

/**
 * The preference matrix (P8-T5, consuming P8-T3's endpoints).
 *
 * The server materialises every cell with its default, so this page never has to
 * know that "absent means on" — it renders exactly what `GET` returned and saves
 * the whole matrix back. That is why a new notification type appears here without
 * a client change: the type list is `NOTIFICATION_TYPES`, the same constant the
 * API validates against.
 *
 * Rows are keyed on the person, not the membership (edge Q73), so the settings
 * follow the user into any organization — the screen says so rather than leaving
 * the reader to discover it.
 */
type CellKey = `${NotificationType}:${NotificationChannel}`;

const cellKey = (type: NotificationType, channel: NotificationChannel): CellKey =>
  `${type}:${channel}`;

export default function NotificationPreferencesPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const preferences = useNotificationPreferences(organizationId);
  const update = useUpdateNotificationPreferences(organizationId);

  const [draft, setDraft] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (preferences.data === undefined) return;
    const next: Record<string, boolean> = {};
    for (const row of preferences.data.data) next[cellKey(row.type, row.channel)] = row.enabled;
    setDraft(next);
  }, [preferences.data]);

  const isEnabled = (type: NotificationType, channel: NotificationChannel): boolean =>
    draft[cellKey(type, channel)] ?? true;

  const dirty = useMemo(() => {
    if (preferences.data === undefined) return false;
    return preferences.data.data.some(
      (row) => row.enabled !== (draft[cellKey(row.type, row.channel)] ?? true),
    );
  }, [preferences.data, draft]);

  const save = (): void => {
    update.mutate(
      {
        preferences: NOTIFICATION_TYPES.flatMap((type) =>
          NOTIFICATION_CHANNELS.map((channel) => ({
            type,
            channel,
            enabled: isEnabled(type, channel),
          })),
        ),
      },
      {
        onSuccess: () => toast.success(t('notifications.preferencesSaved')),
        onError: () => toast.error(t('notifications.preferencesError')),
      },
    );
  };

  return (
    <Page
      title={t('notifications.preferencesTitle')}
      description={t('notifications.preferencesDescription')}
      actions={
        <Button onClick={save} disabled={!dirty || update.isPending}>
          {t('actions.save')}
        </Button>
      }
    >
      {preferences.isPending ? (
        <p className="text-sm text-[var(--color-ink-subtle)]">{t('state.loading')}</p>
      ) : preferences.isError ? (
        <p className="text-sm text-[var(--color-danger)]">{t('state.error')}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[var(--color-border)]">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('notifications.preferencesTitle')}</caption>
            <thead>
              <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] text-start">
                <th scope="col" className="px-4 py-2 text-start font-medium">
                  {t('notifications.eventColumn')}
                </th>
                {NOTIFICATION_CHANNELS.map((channel) => (
                  <th key={channel} scope="col" className="w-28 px-4 py-2 text-center font-medium">
                    {t(`notifications.channels.${channel}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {NOTIFICATION_TYPES.map((type) => (
                <tr key={type} className="border-b border-[var(--color-border)] last:border-0">
                  <th scope="row" className="px-4 py-2 text-start font-normal">
                    {t(`notifications.types.${type}`)}
                  </th>
                  {NOTIFICATION_CHANNELS.map((channel) => (
                    <td key={channel} className="px-4 py-2 text-center">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-primary)]"
                        checked={isEnabled(type, channel)}
                        aria-label={t('notifications.preferenceLabel', {
                          event: t(`notifications.types.${type}`),
                          channel: t(`notifications.channels.${channel}`),
                        })}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            [cellKey(type, channel)]: event.target.checked,
                          }))
                        }
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
