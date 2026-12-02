import { Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { PermissionMatrix } from './permission-matrix';
import { useRoleMutations, useRoles } from './use-roles';

import type { PermissionPosition, RoleGrant, RoleRow } from './roles-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';

/** Which dialog is open, and about what. */
type DialogState =
  | { mode: 'create' }
  | { mode: 'edit'; role: RoleRow }
  | { mode: 'duplicate'; role: RoleRow }
  | null;

/** The matrix as the editor holds it: one position per catalogued permission. */
type Matrix = Record<string, PermissionPosition>;

/** The matrix a role currently stands at, as the editor edits it. */
function matrixOf(role: RoleRow | null): Matrix {
  if (role === null) return {};
  return Object.fromEntries(
    role.grants.map((grant) => [grant.permission, grant.effect] as const),
  ) as Matrix;
}

/**
 * Only what is not `inherit` becomes a row: an unset permission is the absence of a
 * row, and sending it as one would either violate the primary key or invent an
 * effect the administrator never chose.
 */
function grantsOf(matrix: Matrix): RoleGrant[] {
  const grants: RoleGrant[] = [];
  for (const [permission, position] of Object.entries(matrix)) {
    if (position === 'allow' || position === 'deny') grants.push({ permission, effect: position });
  }
  return grants;
}

/** A name a person can confirm without inventing one. */
function copyNameOf(source: string): string {
  const suffix = ' (copy)';
  return `${source.slice(0, 60 - suffix.length).trimEnd()}${suffix}`;
}

/**
 * Roles and the permission matrix (P10-T1).
 *
 * Three product decisions are visible in this screen, and each one is why a
 * particular control exists or does not:
 *
 *  - **A shipped role cannot be edited, only duplicated.** "Resident, but without
 *    the queue" is a *new* role: editing the shipped one would change what the role
 *    means for every org that ships it (edgeCases Q22).
 *  - **`unset` is a position.** A two-state switch would write a deny for every
 *    permission nobody touched, which silently narrows a role on save.
 *  - **A disabled role stays listed.** The rows still point at it, and the history
 *    of who could do what has to survive a temporary revoke (edgeCases Q18).
 */
export default function RolesPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const roles = useRoles(organizationId);
  const { createRole, updateRole, duplicateRole } = useRoleMutations(organizationId);

  const [dialog, setDialog] = useState<DialogState>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [matrix, setMatrix] = useState<Matrix>({});
  const [nameError, setNameError] = useState<string | null>(null);

  const rows = roles.data?.data ?? [];
  const catalog = roles.data?.catalog ?? [];

  const openCreate = () => {
    setDialog({ mode: 'create' });
    setName('');
    setDescription('');
    setMatrix({});
    setNameError(null);
  };

  const openEdit = (role: RoleRow) => {
    setDialog({ mode: 'edit', role });
    setName(role.name);
    setDescription(role.description ?? '');
    setMatrix(matrixOf(role));
    setNameError(null);
  };

  const openDuplicate = (role: RoleRow) => {
    setDialog({ mode: 'duplicate', role });
    setName(copyNameOf(role.name));
    setDescription('');
    setMatrix(matrixOf(role));
    setNameError(null);
  };

  const setPosition = (permission: string, position: PermissionPosition) => {
    setMatrix((current) => ({ ...current, [permission]: position }));
  };

  const submit = async () => {
    if (name.trim().length === 0) {
      setNameError('roles.nameRequired');
      return;
    }
    if (dialog === null) return;

    const trimmedDescription = description.trim();

    try {
      if (dialog.mode === 'create') {
        await createRole.mutateAsync({
          name: name.trim(),
          description: trimmedDescription.length === 0 ? null : trimmedDescription,
          grants: grantsOf(matrix),
        });
        toast.success(t('roles.saved'));
      } else if (dialog.mode === 'edit') {
        await updateRole.mutateAsync({
          roleId: dialog.role.id,
          input: {
            name: name.trim(),
            description: trimmedDescription.length === 0 ? null : trimmedDescription,
            grants: grantsOf(matrix),
          },
        });
        toast.success(t('roles.saved'));
      } else {
        await duplicateRole.mutateAsync({ roleId: dialog.role.id, name: name.trim() });
        toast.success(t('roles.duplicated'));
      }
      setDialog(null);
    } catch (error) {
      // Mapped through the code, like every other screen: the API's prose is
      // Arabic-only and written for the log, not for the English interface.
      toast.error(t(errorMessageKey(error)));
    }
  };

  const toggleDisabled = async (role: RoleRow) => {
    try {
      await updateRole.mutateAsync({ roleId: role.id, input: { isDisabled: !role.isDisabled } });
      toast.success(t(role.isDisabled ? 'roles.enabled' : 'roles.disabledToast'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const dialogTitle =
    dialog === null
      ? ''
      : dialog.mode === 'create'
        ? t('roles.new')
        : dialog.mode === 'edit'
          ? t('roles.editTitle')
          : t('roles.duplicateTitle');

  const submitLabel =
    dialog === null
      ? t('actions.save')
      : dialog.mode === 'create'
        ? t('actions.create')
        : dialog.mode === 'edit'
          ? t('actions.save')
          : t('roles.createCopy');

  return (
    <Page
      title={t('roles.title')}
      description={t('roles.description')}
      actions={
        <Button onClick={openCreate}>
          <Plus aria-hidden="true" className="size-4" />
          {t('roles.new')}
        </Button>
      }
    >
      <Card>
        {roles.isPending ? (
          <div className="space-y-2 p-4" aria-busy="true">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-16 animate-pulse rounded-md bg-[var(--color-surface-raised)]"
              />
            ))}
          </div>
        ) : roles.isError ? (
          // A failed read must not render the empty state: telling an operator with
          // configured roles that they have none is the worst possible answer.
          <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium">{t('state.error')}</p>
            <Button variant="secondary" onClick={() => void roles.refetch()}>
              {t('actions.retry')}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium">{t('roles.empty')}</p>
            <p className="mt-1 text-xs text-[var(--color-ink-muted)]">{t('roles.emptyHint')}</p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {rows.map((role) => (
              <li key={role.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 text-sm font-medium"
                      dir="auto"
                    >
                      <ShieldCheck
                        aria-hidden="true"
                        className="size-4 text-[var(--color-ink-muted)]"
                      />
                      {role.name}
                    </span>
                    <Badge tone={role.isSystem ? 'info' : 'neutral'}>
                      {role.isSystem ? t('roles.system') : t('roles.custom')}
                    </Badge>
                    {role.isDisabled ? <Badge tone="danger">{t('roles.disabled')}</Badge> : null}
                    <span className="text-xs text-[var(--color-ink-muted)]">
                      {t('roles.memberCount', { count: role.memberCount })}
                    </span>
                    <span className="text-xs text-[var(--color-ink-muted)]">
                      {t('roles.grantSummary', { count: role.grants.length })}
                    </span>
                  </div>
                  {role.description === null ? null : (
                    <p className="mt-1 text-xs text-[var(--color-ink-muted)]" dir="auto">
                      {role.description}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {role.isSystem ? (
                    <Button variant="secondary" onClick={() => openDuplicate(role)}>
                      {t('roles.duplicate')}
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={() => openEdit(role)}>
                      {t('actions.edit')}
                    </Button>
                  )}
                  {role.isSystem ? null : (
                    <Button variant="secondary" onClick={() => void toggleDisabled(role)}>
                      {role.isDisabled ? t('roles.enable') : t('roles.disable')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {dialog === null ? null : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          title={dialogTitle}
          description={
            dialog.mode === 'duplicate' ? t('roles.duplicateHint') : t('roles.matrixHint')
          }
        >
          <div className="space-y-4">
            <Field
              label={t('roles.formName')}
              error={nameError === null ? undefined : t(nameError)}
            >
              {(control) => (
                <Input
                  {...control}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </Field>

            {dialog.mode === 'duplicate' ? null : (
              <>
                <Field label={t('roles.formDescription')}>
                  {(control) => (
                    <Input
                      {...control}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                    />
                  )}
                </Field>

                <div>
                  <p className="mb-2 text-sm font-medium text-[var(--color-ink)]">
                    {t('roles.matrix')}
                  </p>
                  <PermissionMatrix catalog={catalog} value={matrix} onChange={setPosition} />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDialog(null)}>
                {t('actions.cancel')}
              </Button>
              <Button type="button" onClick={() => void submit()}>
                {submitLabel}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Page>
  );
}
