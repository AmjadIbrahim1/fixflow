import { Bell, Building2, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useOrganizationSettings } from './use-settings';

import { Page } from '@/components/layout/page';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';

interface Section {
  to: string;
  labelKey: string;
  bodyKey: string;
  icon: LucideIcon;
}

/**
 * The settings hub (P10-T3).
 *
 * It replaces the last placeholder screen in the product with the one thing a
 * settings area has to do: name its parts and send the administrator to the right
 * one. Each card leads to a screen that exists — a card pointing at "coming soon"
 * would be worse than the placeholder it replaced.
 *
 * The header carries the tenant's name, handle and timezone, because "am I in the
 * right workspace?" is the first question anybody opens settings to answer.
 */
const SECTIONS: Section[] = [
  {
    to: '/app/settings/organization',
    labelKey: 'settings.sections.organization',
    bodyKey: 'settings.sections.organizationBody',
    icon: Building2,
  },
  {
    to: '/app/settings/roles',
    labelKey: 'settings.sections.roles',
    bodyKey: 'settings.sections.rolesBody',
    icon: ShieldCheck,
  },
  {
    to: '/app/settings/members',
    labelKey: 'settings.sections.members',
    bodyKey: 'settings.sections.membersBody',
    icon: Users,
  },
  {
    to: '/app/settings/notifications',
    labelKey: 'settings.sections.notifications',
    bodyKey: 'settings.sections.notificationsBody',
    icon: Bell,
  },
];

export default function SettingsPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const settings = useOrganizationSettings(organizationId);

  return (
    <Page
      title={t('settings.title')}
      description={
        settings.data === undefined
          ? t('settings.description')
          : t('settings.summary', {
              name: settings.data.name,
              slug: settings.data.slug,
              timezone: settings.data.timezone,
            })
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <Link
            key={section.to}
            to={section.to}
            className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] transition-colors hover:bg-[var(--color-surface-raised)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
          >
            <Card className="border-0 bg-transparent">
              <CardHeader>
                <section.icon aria-hidden="true" className="size-5 text-[var(--color-primary)]" />
                <CardTitle>{t(section.labelKey)}</CardTitle>
                <CardDescription>{t(section.bodyKey)}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </div>
    </Page>
  );
}
