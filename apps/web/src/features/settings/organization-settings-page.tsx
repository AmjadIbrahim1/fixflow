import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useOrganizationSettings, useOrganizationSettingsMutations } from './use-settings';

import type { OrganizationLocale, OrganizationSettingsRow } from './settings-api';

import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
} from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';

/** The zones an Egyptian operations team actually picks, offered as suggestions. */
const COMMON_ZONES = ['Africa/Cairo', 'Europe/London', 'Asia/Riyadh', 'Asia/Dubai', 'UTC'];

/**
 * The organization's own settings (P10-T3).
 *
 * Two cards and a danger zone, in the order an administrator thinks:
 *
 *  1. **Identity** — the name people search for, the handle their links carry, the
 *     timezone every SLA deadline is computed in, and the language a new member
 *     starts in.
 *  2. **Operations** — how many jobs one technician may hold, whether new work is
 *     staffed automatically, and whether joining needs approval.
 *  3. **Deletion** — behind a dialog that says what actually happens, because a
 *     button labelled "Delete" that signs out the whole organization is not
 *     something to discover afterwards.
 */
export default function OrganizationSettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const organizationId = useActiveOrganizationId();
  const settings = useOrganizationSettings(organizationId);
  const { update, remove } = useOrganizationSettingsMutations(organizationId);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const report = (error: unknown) => toast.error(t(errorMessageKey(error)));

  const save = async (input: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(input);
      toast.success(t('settings.saved'));
    } catch (error) {
      report(error);
    }
  };

  const deleteOrganization = async () => {
    try {
      await remove.mutateAsync();
      toast.success(t('settings.deleted'));
      // Every session is gone, including this one: there is nothing left to stay
      // signed in to, so the only honest destination is the sign-in page.
      await navigate('/login', { replace: true });
    } catch (error) {
      report(error);
    }
  };

  return (
    <Page
      title={t('settings.organizationTitle')}
      description={t('settings.organizationDescription')}
    >
      {settings.isPending ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((index) => (
            <div
              key={index}
              className="h-40 animate-pulse rounded-lg bg-[var(--color-surface-raised)]"
            />
          ))}
        </div>
      ) : settings.isError ? (
        <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center">
          <p className="text-sm font-medium">{t('state.error')}</p>
          <Button variant="secondary" onClick={() => void settings.refetch()}>
            {t('actions.retry')}
          </Button>
        </div>
      ) : (
        <>
          {/*
            Mounted only once the row exists, so the form's initial state is real
            data rather than an empty shell that a later effect has to repair
            (the `rerender-derived-state-no-effect` rule from the agent skills).
          */}
          <SettingsForm organization={settings.data} saving={update.isPending} onSave={save} />

          <Card className="border-[var(--color-danger)]">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-[var(--color-danger)]">
                <Trash2 aria-hidden="true" className="size-4" />
                {t('settings.dangerTitle')}
              </CardTitle>
              <CardDescription>{t('settings.dangerBody')}</CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="danger" onClick={() => setConfirmingDelete(true)}>
                {t('settings.deleteAction')}
              </Button>
            </CardContent>
          </Card>
        </>
      )}

      {confirmingDelete ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirmingDelete(false);
          }}
          title={t('settings.deleteTitle')}
          description={t('settings.deleteHint')}
        >
          <div className="space-y-4">
            <p className="text-sm font-medium" dir="auto">
              {settings.data?.name}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setConfirmingDelete(false)}>
                {t('actions.cancel')}
              </Button>
              <Button type="button" variant="danger" onClick={() => void deleteOrganization()}>
                {t('settings.deleteAction')}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </Page>
  );
}

/** What the form holds, as strings where the input is a string. */
interface Draft {
  name: string;
  slug: string;
  timezone: string;
  defaultLocale: OrganizationLocale;
  joinApprovalRequired: boolean;
  autoAssignWorkOrders: boolean;
  maxOpenWorkOrdersPerTechnician: string;
}

interface SettingsFormProps {
  organization: OrganizationSettingsRow;
  saving: boolean;
  onSave: (input: {
    name: string;
    slug: string;
    timezone: string;
    defaultLocale: OrganizationLocale;
    joinApprovalRequired: boolean;
    autoAssignWorkOrders: boolean;
    maxOpenWorkOrdersPerTechnician: number;
  }) => Promise<void>;
}

/**
 * The form's state and its save button.
 *
 * Its own component so `useState` can take the loaded row as its initial value:
 * mounted only after the query resolves, which is cheaper and clearer than an
 * effect that watches the query and copies it into state
 * (`rerender-derived-state-no-effect`).
 */
function SettingsForm({ organization, saving, onSave }: SettingsFormProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft>(() => ({
    name: organization.name,
    slug: organization.slug,
    timezone: organization.timezone,
    defaultLocale: organization.defaultLocale,
    joinApprovalRequired: organization.joinApprovalRequired,
    autoAssignWorkOrders: organization.autoAssignWorkOrders,
    maxOpenWorkOrdersPerTechnician: String(organization.maxOpenWorkOrdersPerTechnician),
  }));

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const cap = Number(draft.maxOpenWorkOrdersPerTechnician);
  const capInvalid = !Number.isInteger(cap) || cap < 1 || cap > 50;

  const submit = () => {
    if (capInvalid) return;
    void onSave({
      name: draft.name.trim(),
      slug: draft.slug.trim(),
      timezone: draft.timezone.trim(),
      defaultLocale: draft.defaultLocale,
      joinApprovalRequired: draft.joinApprovalRequired,
      autoAssignWorkOrders: draft.autoAssignWorkOrders,
      maxOpenWorkOrdersPerTechnician: cap,
    });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.identityTitle')}</CardTitle>
          <CardDescription>{t('settings.identityBody')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label={t('settings.name')}>
            {(control) => (
              <Input
                {...control}
                dir="auto"
                value={draft.name}
                onChange={(event) => set('name', event.target.value)}
              />
            )}
          </Field>

          <Field label={t('settings.slug')} hint={t('settings.slugHint')}>
            {(control) => (
              <Input
                {...control}
                dir="ltr"
                value={draft.slug}
                onChange={(event) => set('slug', event.target.value)}
              />
            )}
          </Field>

          <Field label={t('settings.timezone')} hint={t('settings.timezoneHint')}>
            {(control) => (
              <>
                <Input
                  {...control}
                  dir="ltr"
                  list="timezone-options"
                  value={draft.timezone}
                  onChange={(event) => set('timezone', event.target.value)}
                />
                <datalist id="timezone-options">
                  {COMMON_ZONES.map((zone) => (
                    <option key={zone} value={zone} />
                  ))}
                </datalist>
              </>
            )}
          </Field>

          <Field label={t('settings.defaultLocale')} hint={t('settings.defaultLocaleHint')}>
            {(control) => (
              <select
                id={control.id}
                aria-describedby={control['aria-describedby']}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)]"
                value={draft.defaultLocale}
                onChange={(event) =>
                  set('defaultLocale', event.target.value === 'en' ? 'en' : 'ar')
                }
              >
                <option value="ar">{t('language.ar')}</option>
                <option value="en">{t('language.en')}</option>
              </select>
            )}
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.operationsTitle')}</CardTitle>
          <CardDescription>{t('settings.operationsBody')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field
            label={t('settings.maxOpenWorkOrders')}
            hint={t('settings.maxOpenWorkOrdersHint')}
            error={capInvalid ? t('settings.capInvalid') : undefined}
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={50}
                className="max-w-32"
                value={draft.maxOpenWorkOrdersPerTechnician}
                onChange={(event) => set('maxOpenWorkOrdersPerTechnician', event.target.value)}
              />
            )}
          </Field>

          <label htmlFor="auto-assign" className="flex items-start gap-2 text-sm">
            <input
              id="auto-assign"
              type="checkbox"
              className="mt-0.5 size-4"
              aria-label={t('settings.autoAssign')}
              checked={draft.autoAssignWorkOrders}
              onChange={(event) => set('autoAssignWorkOrders', event.target.checked)}
            />
            <span>
              <span className="font-medium text-[var(--color-ink)]">
                {t('settings.autoAssign')}
              </span>
              <span className="block text-xs text-[var(--color-ink-muted)]">
                {t('settings.autoAssignHint')}
              </span>
            </span>
          </label>

          <label htmlFor="join-approval" className="flex items-start gap-2 text-sm">
            <input
              id="join-approval"
              type="checkbox"
              className="mt-0.5 size-4"
              aria-label={t('settings.joinApproval')}
              checked={draft.joinApprovalRequired}
              onChange={(event) => set('joinApprovalRequired', event.target.checked)}
            />
            <span>
              <span className="font-medium text-[var(--color-ink)]">
                {t('settings.joinApproval')}
              </span>
              <span className="block text-xs text-[var(--color-ink-muted)]">
                {t('settings.joinApprovalHint')}
              </span>
            </span>
          </label>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button type="button" onClick={submit} disabled={saving || capInvalid}>
          {t('actions.save')}
        </Button>
      </div>
    </div>
  );
}
