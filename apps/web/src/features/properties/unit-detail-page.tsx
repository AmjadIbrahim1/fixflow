import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { usePropertyMutations, useUnit } from './use-properties';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { useMembership } from '@/features/auth/use-session';

/**
 * One unit: where it is, who is attached to it, and what equipment lives in it
 * (P4-T4).
 *
 * The unit's `occupied`/`vacant` status is shown next to its label rather than
 * hidden in a column, because it is derived from the member list below — a person
 * who unlinks the last resident sees the status change without reloading, and the
 * two facts sit close enough to be checked against each other.
 */
export default function UnitDetailPage() {
  const { t } = useTranslation();
  const { unitId } = useParams<{ unitId: string }>();

  const membership = useMembership(true);
  const organizationId = membership.data?.organization.id;
  const unit = useUnit(organizationId, unitId);
  const mutations = usePropertyMutations(organizationId);

  if (unit.isPending) {
    return (
      <Page title={t('state.loading')}>
        <Card>
          <CardContent className="p-6 text-sm text-[var(--color-ink-muted)]">
            {t('state.loading')}
          </CardContent>
        </Card>
      </Page>
    );
  }

  if (unit.isError || unit.data === undefined) {
    return (
      <Page title={t('units.notFound')} description={t('state.errorHint')}>
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.error')}</p>
            <Button variant="secondary" size="sm" asChild>
              <Link to="/app/properties">{t('properties.backToList')}</Link>
            </Button>
          </CardContent>
        </Card>
      </Page>
    );
  }

  const { unit: unitRow, property, building, members, assets } = unit.data;

  return (
    <Page
      title={t('units.title', { label: unitRow.label })}
      description={`${property.name} · ${building.name} · ${t('units.floor')} ${unitRow.floor}`}
      actions={
        <Button variant="ghost" asChild>
          <Link to={`/app/properties/${property.id}`}>{t('units.backToProperty')}</Link>
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={unitRow.status === 'occupied' ? 'info' : 'pending'}>
          {t(`units.status.${unitRow.status}`)}
        </Badge>
        {unitRow.bedrooms !== null ? (
          <Badge tone="neutral">{t('units.bedroomsCount', { count: unitRow.bedrooms })}</Badge>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('units.members')}</CardTitle>
        </CardHeader>
        <CardContent>
          {members.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('units.noMembers')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {members.map((member) => (
                <li key={member.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[var(--color-ink)]">
                      {member.name}
                    </span>
                    <Badge tone="neutral">{t(`units.relation.${member.relation}`)}</Badge>
                    {member.isPrimary ? <Badge tone="primary">{t('units.primary')}</Badge> : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('units.removeMemberLabel', { name: member.name })}
                    onClick={() => {
                      if (unitId === undefined) return;
                      mutations.removeMember.mutate({ unitId, unitMemberId: member.id });
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('units.assets')}</CardTitle>
        </CardHeader>
        <CardContent>
          {assets.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('units.noAssets')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {assets.map((asset) => (
                <li key={asset.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[var(--color-ink)]">
                      {asset.name}
                    </span>
                    <span className="text-xs text-[var(--color-ink-subtle)]">{asset.category}</span>
                    {asset.serial ? (
                      <span className="font-mono text-xs text-[var(--color-ink-subtle)]">
                        {asset.serial}
                      </span>
                    ) : null}
                  </div>
                  <Badge tone={asset.status === 'active' ? 'success' : 'warning'}>
                    {t(`assets.status.${asset.status}`)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </Page>
  );
}
