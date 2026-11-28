import { zodResolver } from '@hookform/resolvers/zod';
import { Building2, ChevronDown, Plus } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { z } from 'zod';

import { useBuildingUnits, useProperty, usePropertyMutations } from './use-properties';

import type { BuildingSummary } from './properties-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { useMembership } from '@/features/auth/use-session';

const buildingSchema = z.object({
  name: z.string().trim().min(1, 'properties.form.nameRequired').max(120),
  floors: z.string().trim().optional(),
});

const unitSchema = z.object({
  label: z.string().trim().min(1, 'properties.form.labelRequired').max(40),
  floor: z.string().trim().optional(),
  bedrooms: z.string().trim().optional(),
});

type BuildingValues = z.infer<typeof buildingSchema>;
type UnitValues = z.infer<typeof unitSchema>;

/**
 * One property and the buildings inside it (P4-T4).
 *
 * The unit list of a building is loaded **when it is opened**, not with the page:
 * a compound can hold hundreds of units across a dozen blocks, and fetching all of
 * them to show eleven collapsed rows is the kind of screen that feels slow for no
 * visible reason.
 */
export default function PropertyDetailPage() {
  const { t } = useTranslation();
  const { propertyId } = useParams<{ propertyId: string }>();

  const organizationId = useActiveOrganizationId();
  const detail = useProperty(organizationId, propertyId);
  const mutations = usePropertyMutations(organizationId);

  const [buildingDialogOpen, setBuildingDialogOpen] = useState(false);
  const [unitDialogFor, setUnitDialogFor] = useState<BuildingSummary | null>(null);

  const buildingForm = useForm<BuildingValues>({
    resolver: zodResolver(buildingSchema),
    defaultValues: { name: '', floors: '' },
  });
  const unitForm = useForm<UnitValues>({
    resolver: zodResolver(unitSchema),
    defaultValues: { label: '', floor: '0', bedrooms: '' },
  });

  const onAddBuilding = buildingForm.handleSubmit(async (values) => {
    if (propertyId === undefined) return;
    await mutations.addBuilding.mutateAsync({
      propertyId,
      input: {
        name: values.name,
        ...(values.floors ? { floors: Number(values.floors) } : {}),
      },
    });
    setBuildingDialogOpen(false);
    buildingForm.reset();
  });

  const onAddUnit = unitForm.handleSubmit(async (values) => {
    if (unitDialogFor === null) return;
    await mutations.addUnit.mutateAsync({
      buildingId: unitDialogFor.id,
      input: {
        label: values.label,
        ...(values.floor ? { floor: Number(values.floor) } : {}),
        ...(values.bedrooms ? { bedrooms: Number(values.bedrooms) } : {}),
      },
    });
    setUnitDialogFor(null);
    unitForm.reset();
  });

  if (detail.isPending) {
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

  if (detail.isError || detail.data === undefined) {
    return (
      <Page title={t('properties.notFound')} description={t('state.errorHint')}>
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

  const { property, buildings } = detail.data;

  return (
    <Page
      title={property.name}
      description={`${property.code}${property.city ? ` · ${property.city}` : ''}`}
      actions={
        <>
          <Button variant="ghost" asChild>
            <Link to="/app/properties">{t('properties.backToList')}</Link>
          </Button>
          <Button onClick={() => setBuildingDialogOpen(true)}>
            <Plus aria-hidden="true" />
            {t('buildings.new')}
          </Button>
        </>
      }
    >
      {buildings.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium text-[var(--color-ink)]">{t('buildings.empty')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('buildings.emptyHint')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {buildings.map((building) => (
            <BuildingCard
              key={building.id}
              organizationId={organizationId}
              building={building}
              onAddUnit={() => {
                unitForm.reset({ label: '', floor: '0', bedrooms: '' });
                setUnitDialogFor(building);
              }}
            />
          ))}
        </div>
      )}

      <Dialog
        open={buildingDialogOpen}
        onOpenChange={setBuildingDialogOpen}
        title={t('buildings.new')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setBuildingDialogOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button onClick={() => void onAddBuilding()}>{t('actions.create')}</Button>
          </>
        }
      >
        <form className="flex flex-col gap-3" onSubmit={(event) => void onAddBuilding(event)}>
          <Field
            label={t('buildings.name')}
            error={
              buildingForm.formState.errors.name
                ? t(buildingForm.formState.errors.name.message ?? '')
                : undefined
            }
            required
          >
            {(controlProps) => <Input {...controlProps} {...buildingForm.register('name')} />}
          </Field>
          <Field label={t('buildings.floors')} error={undefined}>
            {(controlProps) => (
              <Input {...controlProps} inputMode="numeric" {...buildingForm.register('floors')} />
            )}
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={unitDialogFor !== null}
        onOpenChange={(open) => {
          if (!open) setUnitDialogFor(null);
        }}
        title={t('units.new')}
        {...(unitDialogFor === null ? {} : { description: unitDialogFor.name })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setUnitDialogFor(null)}>
              {t('actions.cancel')}
            </Button>
            <Button onClick={() => void onAddUnit()}>{t('actions.create')}</Button>
          </>
        }
      >
        <form className="flex flex-col gap-3" onSubmit={(event) => void onAddUnit(event)}>
          <Field
            label={t('units.label')}
            error={
              unitForm.formState.errors.label
                ? t(unitForm.formState.errors.label.message ?? '')
                : undefined
            }
            required
          >
            {(controlProps) => <Input {...controlProps} {...unitForm.register('label')} />}
          </Field>
          <Field label={t('units.floor')} error={undefined}>
            {(controlProps) => (
              <Input {...controlProps} inputMode="numeric" {...unitForm.register('floor')} />
            )}
          </Field>
          <Field label={t('units.bedrooms')} error={undefined}>
            {(controlProps) => (
              <Input {...controlProps} inputMode="numeric" {...unitForm.register('bedrooms')} />
            )}
          </Field>
        </form>
      </Dialog>
    </Page>
  );
}

/** Reads the active organization from the membership the guard already cached. */
function useActiveOrganizationId(): string | undefined {
  const membership = useMembership(true);
  return membership.data?.organization.id;
}

function BuildingCard({
  organizationId,
  building,
  onAddUnit,
}: {
  organizationId: string | undefined;
  building: BuildingSummary;
  onAddUnit: () => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const units = useBuildingUnits(expanded ? organizationId : undefined, building.id);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Building2 aria-hidden="true" className="size-4 text-[var(--color-ink-subtle)]" />
          <CardTitle>{building.name}</CardTitle>
          <Badge tone="neutral">{t('buildings.unitCount', { count: building.unitCount })}</Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="secondary" onClick={onAddUnit}>
            <Plus aria-hidden="true" />
            {t('units.new')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown
              aria-hidden="true"
              className={expanded ? 'rotate-180 transition-transform' : 'transition-transform'}
            />
            {expanded ? t('actions.close') : t('buildings.showUnits')}
          </Button>
        </div>
      </CardHeader>

      {expanded ? (
        <CardContent>
          {units.isPending ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
          ) : (units.data?.data.length ?? 0) === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('units.empty')}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {units.data?.data.map((unit) => (
                <li key={unit.id}>
                  <Link
                    to={`/app/units/${unit.id}`}
                    className="flex items-center gap-2 rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm hover:bg-[var(--color-primary-soft)]"
                  >
                    <span className="font-medium">{unit.label}</span>
                    <Badge tone={unit.status === 'occupied' ? 'info' : 'pending'}>
                      {t(`units.status.${unit.status}`)}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}
