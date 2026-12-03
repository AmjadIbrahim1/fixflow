import { Plus, Store, Truck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { usePendingQuotes, useVendorMutations, useVendors } from './use-vendors';

import type { VendorRow } from './vendors-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';

/**
 * Vendors and their quotes (P10-T4).
 *
 * Two lists, one screen, because the question an operations manager opens this for
 * is a single one — "who is doing the outside work, and what is waiting for my
 * signature?" A vendor with a submitted quote is a decision, and burying that on a
 * second screen would leave quotes sitting unapproved.
 *
 * Deliberately absent: assigning a vendor to a work order. That belongs to the
 * work-order screen, where the job and its checklist are, and a second picker here
 * would be a second place to keep in sync. This screen keeps the *firms* and
 * decides their *prices*.
 *
 * Money is rendered from the API's decimal string: the value already has exactly
 * two places, and a formatter that rounded it would be rewriting a price.
 */
export default function VendorsPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const vendors = useVendors(organizationId);
  const pending = usePendingQuotes(organizationId);
  const { createVendor, updateVendor, removeVendor, decideQuote } =
    useVendorMutations(organizationId);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);

  const rows = vendors.data?.data ?? [];
  const queue = pending.data?.data ?? [];

  const openCreate = () => {
    setCreating(true);
    setName('');
    setContactName('');
    setEmail('');
    setPhone('');
    setNameError(null);
  };

  const submit = async () => {
    if (name.trim().length === 0) {
      setNameError('vendors.nameRequired');
      return;
    }

    try {
      await createVendor.mutateAsync({
        name: name.trim(),
        ...(contactName.trim().length === 0 ? {} : { contactName: contactName.trim() }),
        ...(email.trim().length === 0 ? {} : { email: email.trim() }),
        ...(phone.trim().length === 0 ? {} : { phone: phone.trim() }),
      });
      toast.success(t('vendors.saved'));
      setCreating(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const toggleActive = async (vendor: VendorRow) => {
    try {
      await updateVendor.mutateAsync({
        vendorId: vendor.id,
        input: { isActive: !vendor.isActive },
      });
      toast.success(t(vendor.isActive ? 'vendors.retired' : 'vendors.reactivated'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const remove = async (vendor: VendorRow) => {
    try {
      await removeVendor.mutateAsync(vendor.id);
      toast.success(t('vendors.removed'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const decide = async (quoteId: string, decision: 'approve' | 'reject') => {
    try {
      await decideQuote.mutateAsync({ quoteId, decision });
      toast.success(t(decision === 'approve' ? 'vendors.approved' : 'vendors.rejected'));
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  return (
    <Page
      title={t('vendors.title')}
      description={t('vendors.description')}
      actions={
        <Button onClick={openCreate}>
          <Plus aria-hidden="true" className="size-4" />
          {t('vendors.add')}
        </Button>
      }
    >
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('vendors.listTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            {rows.length === 0 ? (
              <p className="text-sm text-[var(--color-muted-fg)]">{t('vendors.empty')}</p>
            ) : (
              <ul className="divide-y divide-[var(--color-border)]">
                {rows.map((vendor) => (
                  <li
                    key={vendor.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{vendor.name}</span>
                        <Badge tone={vendor.isActive ? 'success' : 'neutral'}>
                          {t(vendor.isActive ? 'vendors.active' : 'vendors.inactive')}
                        </Badge>
                        {vendor.quotesAwaitingDecision > 0 ? (
                          <Badge tone="warning">
                            {t('vendors.awaitingBadge', { count: vendor.quotesAwaitingDecision })}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-sm text-[var(--color-muted-fg)]">
                        {[
                          vendor.contactName,
                          vendor.phone,
                          vendor.email,
                          vendor.linkedMemberName === null
                            ? null
                            : t('vendors.portalLinked', { name: vendor.linkedMemberName }),
                        ]
                          .filter((part): part is string => part !== null && part.length > 0)
                          .join(' · ') || t('vendors.noContact')}
                      </p>
                      <p className="text-xs text-[var(--color-muted-fg)]">
                        {t('vendors.openOrders', { count: vendor.openWorkOrders })}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void toggleActive(vendor)}
                      >
                        {t(vendor.isActive ? 'vendors.retire' : 'vendors.reactivate')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void remove(vendor)}>
                        {t('vendors.remove')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Truck aria-hidden="true" className="size-4" />
              {t('vendors.queueTitle')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {queue.length === 0 ? (
              <p className="text-sm text-[var(--color-muted-fg)]">{t('vendors.queueEmpty')}</p>
            ) : (
              <ul className="divide-y divide-[var(--color-border)]">
                {queue.map((quote) => (
                  <li
                    key={quote.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium">
                        {quote.vendorName} — {quote.amount} {quote.currency}
                      </p>
                      <p className="text-sm text-[var(--color-muted-fg)]">
                        {quote.requestCode} · {quote.workOrderTitle}
                      </p>
                      {quote.note === null ? null : (
                        <p className="text-xs text-[var(--color-muted-fg)]">{quote.note}</p>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void decide(quote.id, 'approve')}>
                        {t('vendors.approve')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void decide(quote.id, 'reject')}
                      >
                        {t('vendors.reject')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={creating}
        onOpenChange={(open) => setCreating(open)}
        title={t('vendors.add')}
        description={t('vendors.addDescription')}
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
            label={t('vendors.fields.name')}
            error={nameError === null ? undefined : t(nameError)}
            required
          >
            {(control) => (
              <Input {...control} value={name} onChange={(event) => setName(event.target.value)} />
            )}
          </Field>
          <Field label={t('vendors.fields.contact')}>
            {(control) => (
              <Input
                {...control}
                value={contactName}
                onChange={(event) => setContactName(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('vendors.fields.phone')}>
            {(control) => (
              <Input
                {...control}
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                inputMode="tel"
              />
            )}
          </Field>
          <Field label={t('vendors.fields.email')}>
            {(control) => (
              <Input
                {...control}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>
          <p className="flex items-center gap-2 text-xs text-[var(--color-muted-fg)]">
            <Store aria-hidden="true" className="size-3" />
            {t('vendors.portalHint')}
          </p>
        </div>
      </Dialog>
    </Page>
  );
}
