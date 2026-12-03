import { Mail, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { useInvitations, useMemberMutations, useMembers, useRoleOptions } from './use-members';

import type { MemberRow, RoleOption } from './members-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';
import { formatDate } from '@/lib/format';

/** Which dialog is open, and about what. */
type DialogState =
  | { mode: 'invite' }
  | { mode: 'approve'; member: MemberRow }
  | { mode: 'roles'; member: MemberRow }
  | { mode: 'remove'; member: MemberRow }
  | null;

/** A picker may only offer a role that still grants something. */
function usableRoles(options: RoleOption[]): RoleOption[] {
  return options.filter((option) => !option.isDisabled);
}

/**
 * Members, join requests, invitations, and role assignment (P10-T2).
 *
 * The screen answers one question four ways: who is in, who wants in, who was
 * invited, and what may each of them do. Three decisions are visible here:
 *
 *  - **A pending request is its own section**, above the roster. Approving has a
 *    deadline — somebody is waiting — and burying it in a long member list is how
 *    a request sits unanswered for a week.
 *  - **Suspend and remove are different actions.** Suspension keeps the grants,
 *    so reactivation restores the person exactly as they were; removal drops
 *    them, and the row then reads "former member". Both are offered, with the
 *    destructive one behind a confirmation.
 *  - **An invitation shows its expiry.** A seven-day link nobody tracked is the
 *    reason "resend" exists.
 */
export default function MembersPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language.startsWith('ar') ? 'ar' : 'en';
  const organizationId = useActiveOrganizationId();
  const members = useMembers(organizationId);
  const invitations = useInvitations(organizationId);
  const options = useRoleOptions(organizationId);
  const { invite, resend, revoke, approve, reject, replaceRoles, suspend, reactivate, remove } =
    useMemberMutations(organizationId);

  const [dialog, setDialog] = useState<DialogState>(null);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [roleId, setRoleId] = useState('');
  const [checked, setChecked] = useState<string[]>([]);

  const rows = members.data?.members ?? [];
  const pending = rows.filter((row) => row.status === 'pending');
  const team = rows.filter((row) => row.status !== 'pending');
  const roleOptions = usableRoles(options.data?.data ?? []);
  const invited = invitations.data?.data ?? [];
  const defaultRoleId = roleOptions.find((role) => role.systemKey === 'resident')?.id ?? '';

  const openInvite = () => {
    setDialog({ mode: 'invite' });
    setEmail('');
    setEmailError(null);
    setRoleId(defaultRoleId);
  };

  const openApprove = (member: MemberRow) => {
    setDialog({ mode: 'approve', member });
    setRoleId(defaultRoleId);
  };

  const openRoles = (member: MemberRow) => {
    setDialog({ mode: 'roles', member });
    setChecked(member.roles.map((role) => role.id));
  };

  /** One place that turns a server refusal into the catalogue's copy. */
  const report = (error: unknown) => toast.error(t(errorMessageKey(error)));

  const act = async (run: () => Promise<unknown>, successKey: string) => {
    try {
      await run();
      toast.success(t(successKey));
      setDialog(null);
    } catch (error) {
      report(error);
    }
  };

  const submitInvite = async () => {
    const address = email.trim();
    if (address.length === 0) {
      setEmailError('members.emailRequired');
      return;
    }
    try {
      await invite.mutateAsync({ email: address, ...(roleId === '' ? {} : { roleId }) });
      toast.success(t('members.invited'));
      setDialog(null);
    } catch (error) {
      report(error);
    }
  };

  const submitApprove = async (member: MemberRow) => {
    try {
      await approve.mutateAsync({
        membershipId: member.membershipId,
        ...(roleId === '' ? {} : { roleId }),
      });
      toast.success(t('members.approved'));
      setDialog(null);
    } catch (error) {
      report(error);
    }
  };

  const submitRoles = async (member: MemberRow) => {
    if (checked.length === 0) {
      toast.error(t('members.roleRequired'));
      return;
    }
    try {
      await replaceRoles.mutateAsync({ membershipId: member.membershipId, roleIds: checked });
      toast.success(t('members.saved'));
      setDialog(null);
    } catch (error) {
      report(error);
    }
  };

  const toggleChecked = (id: string) => {
    setChecked((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  return (
    <Page
      title={t('members.title')}
      description={t('members.description')}
      actions={
        <Button onClick={openInvite}>
          <UserPlus aria-hidden="true" className="size-4" />
          {t('members.invite')}
        </Button>
      }
    >
      <div className="space-y-6">
        {/* Join requests: a decision with a deadline, so it comes first. */}
        <Card>
          <h2 className="flex items-center gap-2 px-4 pb-2 pt-4 text-sm font-semibold">
            <Users aria-hidden="true" className="size-4 text-[var(--color-ink-muted)]" />
            {t('members.pendingTitle')}
            <span className="text-xs font-normal text-[var(--color-ink-muted)]">
              {pending.length}
            </span>
          </h2>
          {pending.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-[var(--color-ink-muted)]">
              {t('members.pendingEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--color-border)]">
              {pending.map((member) => (
                <li
                  key={member.membershipId}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium" dir="auto">
                      {member.name}
                    </p>
                    <p className="text-xs text-[var(--color-ink-muted)]" dir="ltr">
                      {member.email}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={() => openApprove(member)}>
                      {t('members.approve')}
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void act(() => reject.mutateAsync(member.membershipId), 'members.rejected')
                      }
                    >
                      {t('members.reject')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* The roster itself. */}
        <Card>
          <h2 className="px-4 pb-2 pt-4 text-sm font-semibold">{t('members.teamTitle')}</h2>
          {members.isPending ? (
            <div className="space-y-2 p-4" aria-busy="true">
              {[0, 1, 2].map((index) => (
                <div
                  key={index}
                  className="h-16 animate-pulse rounded-md bg-[var(--color-surface-raised)]"
                />
              ))}
            </div>
          ) : members.isError ? (
            <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium">{t('state.error')}</p>
              <Button variant="secondary" onClick={() => void members.refetch()}>
                {t('actions.retry')}
              </Button>
            </div>
          ) : team.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-[var(--color-ink-muted)]">
              {t('members.teamEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--color-border)]">
              {team.map((member) => (
                <li
                  key={member.membershipId}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium" dir="auto">
                        {member.name}
                      </span>
                      <Badge tone={member.status === 'active' ? 'success' : 'neutral'}>
                        {t(`members.status.${member.status}`)}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--color-ink-muted)]" dir="ltr">
                      {member.email}
                    </p>
                    <p className="mt-1 text-xs text-[var(--color-ink-muted)]" dir="auto">
                      {member.roles.length === 0
                        ? t('members.noRoles')
                        : member.roles.map((role) => role.name).join(' · ')}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => openRoles(member)}>
                      {t('members.editRoles')}
                    </Button>
                    {member.status === 'active' ? (
                      <Button
                        variant="secondary"
                        onClick={() =>
                          void act(
                            () => suspend.mutateAsync(member.membershipId),
                            'members.suspendedToast',
                          )
                        }
                      >
                        {t('members.suspend')}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() =>
                          void act(
                            () => reactivate.mutateAsync(member.membershipId),
                            'members.reactivated',
                          )
                        }
                      >
                        {t('members.reactivate')}
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => setDialog({ mode: 'remove', member })}>
                      {t('members.remove')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Outstanding invitations, with their expiry. */}
        <Card>
          <h2 className="flex items-center gap-2 px-4 pb-2 pt-4 text-sm font-semibold">
            <Mail aria-hidden="true" className="size-4 text-[var(--color-ink-muted)]" />
            {t('members.invitationsTitle')}
          </h2>
          {invited.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-[var(--color-ink-muted)]">
              {t('members.invitationsEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--color-border)]">
              {invited.map((invitation) => (
                <li key={invitation.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium" dir="ltr">
                      {invitation.email}
                    </p>
                    <p className="text-xs text-[var(--color-ink-muted)]" dir="auto">
                      {invitation.role.name} ·{' '}
                      {t('members.expires', { date: formatDate(invitation.expiresAt, language) })}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void act(() => resend.mutateAsync(invitation.id), 'members.resent')
                      }
                    >
                      {t('members.resend')}
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void act(() => revoke.mutateAsync(invitation.id), 'members.revoked')
                      }
                    >
                      {t('members.revoke')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {dialog === null ? null : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          title={
            dialog.mode === 'invite'
              ? t('members.inviteTitle')
              : dialog.mode === 'approve'
                ? t('members.approveTitle')
                : dialog.mode === 'roles'
                  ? t('members.editRolesTitle')
                  : t('members.removeTitle')
          }
          description={
            dialog.mode === 'invite'
              ? t('members.inviteHint')
              : dialog.mode === 'approve'
                ? t('members.approveHint')
                : dialog.mode === 'roles'
                  ? t('members.editRolesHint')
                  : t('members.removeHint')
          }
        >
          <div className="space-y-4">
            {dialog.mode === 'invite' ? (
              <>
                <Field
                  label={t('members.email')}
                  error={emailError === null ? undefined : t(emailError)}
                >
                  {(control) => (
                    <Input
                      {...control}
                      type="email"
                      dir="ltr"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  )}
                </Field>
                <RoleSelect
                  label={t('members.role')}
                  roles={roleOptions}
                  value={roleId}
                  onChange={setRoleId}
                />
              </>
            ) : null}

            {dialog.mode === 'approve' ? (
              <RoleSelect
                label={t('members.role')}
                roles={roleOptions}
                value={roleId}
                onChange={setRoleId}
              />
            ) : null}

            {dialog.mode === 'roles' ? (
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-medium text-[var(--color-ink)]">
                  {t('members.roles')}
                </legend>
                {roleOptions.map((role) => (
                  <label key={role.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={checked.includes(role.id)}
                      onChange={() => toggleChecked(role.id)}
                    />
                    <span dir="auto">{role.name}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}

            {dialog.mode === 'remove' ? (
              <p className="text-sm" dir="auto">
                {dialog.member.name} — {dialog.member.email}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDialog(null)}>
                {t('actions.cancel')}
              </Button>
              {dialog.mode === 'invite' ? (
                <Button type="button" onClick={() => void submitInvite()}>
                  {t('members.sendInvite')}
                </Button>
              ) : dialog.mode === 'approve' ? (
                <Button type="button" onClick={() => void submitApprove(dialog.member)}>
                  {t('members.approve')}
                </Button>
              ) : dialog.mode === 'roles' ? (
                <Button type="button" onClick={() => void submitRoles(dialog.member)}>
                  {t('actions.save')}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="danger"
                  onClick={() =>
                    void act(
                      () => remove.mutateAsync(dialog.member.membershipId),
                      'members.removed',
                    )
                  }
                >
                  {t('members.remove')}
                </Button>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </Page>
  );
}

/** One native `<select>`: keyboard- and screen-reader-usable without a library. */
function RoleSelect(props: {
  label: string;
  roles: RoleOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-[var(--color-ink)]">{props.label}</span>
      <select
        className="h-9 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        aria-label={props.label}
      >
        {props.roles.map((role) => (
          <option key={role.id} value={role.id} dir="auto">
            {role.name}
          </option>
        ))}
      </select>
    </label>
  );
}
