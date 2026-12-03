import { FileText, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useBillingMutations, useInvoices } from './use-billing';

import type { InvoiceStatus } from './billing-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { useWorkOrders } from '@/features/work-orders/use-work-orders';
import { errorMessageKey } from '@/lib/api-errors';

/**
 * The invoice list (P11-T2).
 *
 * An invoice starts here from a **completed** work order; the server refuses an
 * open one, because a bill for work that is not done is a promise, not a receipt.
 * The dialog can send priced lines, or leave them empty and let the server prefill
 * from the approved quote or the logged time — the draft is the place to fix a
 * price, not the issued document.
 */
export default function BillingPage() {
  const { t, i18n } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const navigate = useNavigate();
  const [status, setStatus] = useState<InvoiceStatus | ''>('');
  const invoices = useInvoices(organizationId, status === '' ? {} : { status });
  const completed = useWorkOrders(organizationId, { status: 'completed', limit: 100 });
  const { createInvoice } = useBillingMutations(organizationId);

  const [creating, setCreating] = useState(false);
  const [workOrderId, setWorkOrderId] = useState('');
  const [tax, setTax] = useState('14');
  const [dueAt, setDueAt] = useState('');
  const [lines, setLines] = useState([{ description: '', amount: '' }]);
  const [formError, setFormError] = useState<string | null>(null);

  const rows = invoices.data?.data ?? [];
  const completedOrders = completed.data?.data ?? [];

  const openCreate = () => {
    setCreating(true);
    setWorkOrderId(completedOrders[0]?.id ?? '');
    setTax('14');
    setDueAt('');
    setLines([{ description: '', amount: '' }]);
    setFormError(null);
  };

  const setLine = (index: number, field: 'description' | 'amount', value: string) => {
    setLines((current) =>
      current.map((line, position) => (position === index ? { ...line, [field]: value } : line)),
    );
  };

  const submit = async () => {
    if (workOrderId === '') {
      setFormError('billing.errors.workOrderRequired');
      return;
    }

    const taxValue = Number(tax);
    if (!Number.isFinite(taxValue) || taxValue < 0 || taxValue > 100) {
      setFormError('billing.errors.taxInvalid');
      return;
    }

    const priced = lines.filter(
      (line) => line.description.trim() !== '' || line.amount.trim() !== '',
    );
    for (const line of priced) {
      if (line.description.trim() === '') {
        setFormError('billing.errors.lineRequired');
        return;
      }
      if (!/^\d{1,10}(\.\d{1,2})?$/.test(line.amount.trim())) {
        setFormError(
          line.amount.trim() === ''
            ? 'billing.errors.amountRequired'
            : 'billing.errors.amountInvalid',
        );
        return;
      }
    }

    try {
      const created = await createInvoice.mutateAsync({
        workOrderId,
        taxRateBasisPoints: Math.round(taxValue * 100),
        ...(dueAt === '' ? {} : { dueAt: new Date(dueAt).toISOString() }),
        ...(priced.length === 0
          ? {}
          : {
              lines: priced.map((line) => ({
                description: line.description.trim(),
                amount: line.amount.trim(),
              })),
            }),
      });
      toast.success(t('billing.draftSaved'));
      setCreating(false);
      await navigate(`/app/invoices/${created.invoice.id}`);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  return (
    <Page
      title={t('billing.title')}
      description={t('billing.description')}
      actions={
        <Button onClick={openCreate}>
          <Plus className="size-4" aria-hidden="true" />
          {t('billing.add')}
        </Button>
      }
    >
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{t('billing.listTitle')}</CardTitle>
          <label className="flex items-center gap-2 text-sm text-[var(--color-ink-muted)]">
            <span>{t('billing.columns.status')}</span>
            <select
              className="h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2 text-sm text-[var(--color-ink)]"
              value={status}
              onChange={(event) => setStatus(event.target.value as InvoiceStatus | '')}
            >
              <option value="">{t('billing.filters.all')}</option>
              {(['draft', 'issued', 'partially_paid', 'paid', 'void'] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`billing.statuses.${value}`)}
                </option>
              ))}
            </select>
          </label>
        </CardHeader>
        <CardContent>
          {invoices.isLoading ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <FileText className="size-8 text-[var(--color-ink-subtle)]" aria-hidden="true" />
              <p className="text-sm text-[var(--color-ink-muted)]">{t('billing.empty')}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--color-border)] text-start text-xs text-[var(--color-ink-muted)]">
                    <th className="py-2 pe-3 text-start">{t('billing.columns.number')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.job')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.total')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.paid')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.balance')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.status')}</th>
                    <th className="py-2 pe-3 text-start">{t('billing.columns.issued')}</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className="border-b border-[var(--color-border)] last:border-0"
                    >
                      <td className="py-2 pe-3 font-medium">{row.invoiceNumber}</td>
                      <td className="py-2 pe-3">
                        <span className="block">{row.workOrderTitle}</span>
                        <span className="block text-xs text-[var(--color-ink-muted)]">
                          {row.requestCode} · {row.propertyName}
                        </span>
                      </td>
                      <td className="py-2 pe-3 tabular-nums">{row.total} EGP</td>
                      <td className="py-2 pe-3 tabular-nums">{row.paidAmount} EGP</td>
                      <td className="py-2 pe-3 tabular-nums">{row.balance} EGP</td>
                      <td className="py-2 pe-3">
                        <Badge tone={toneFor(row.status)}>
                          {t(`billing.statuses.${row.status}`)}
                        </Badge>
                      </td>
                      <td className="py-2 pe-3 text-xs text-[var(--color-ink-muted)]">
                        {row.issuedAt === null
                          ? '—'
                          : new Intl.DateTimeFormat(i18n.language, {
                              dateStyle: 'medium',
                            }).format(new Date(row.issuedAt))}
                      </td>
                      <td className="py-2 text-end">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            void navigate(`/app/invoices/${row.id}`);
                          }}
                        >
                          {t('billing.open')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={t('billing.add')}
        description={t('billing.addDescription')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)}>
              {t('actions.cancel')}
            </Button>
            <Button
              onClick={() => {
                void submit();
              }}
              disabled={createInvoice.isPending}
            >
              {t('actions.save')}
            </Button>
          </>
        }
      >
        <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto pe-1">
          <Field
            label={t('billing.fields.workOrder')}
            required
            error={formError === 'billing.errors.workOrderRequired' ? t(formError) : undefined}
          >
            {(props) => (
              <select
                id={props.id}
                aria-describedby={props['aria-describedby']}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)]"
                value={workOrderId}
                onChange={(event) => setWorkOrderId(event.target.value)}
              >
                <option value="">{t('billing.fields.workOrderPlaceholder')}</option>
                {completedOrders.map((order) => (
                  <option key={order.id} value={order.id}>
                    {order.requestCode} — {order.title}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field
              label={t('billing.fields.taxRate')}
              error={formError === 'billing.errors.taxInvalid' ? t(formError) : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={tax}
                  onChange={(event) => setTax(event.target.value)}
                />
              )}
            </Field>
            <Field label={t('billing.fields.dueDate')}>
              {(props) => (
                <Input
                  {...props}
                  type="date"
                  value={dueAt}
                  onChange={(event) => setDueAt(event.target.value)}
                />
              )}
            </Field>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-[var(--color-ink)]">
                {t('billing.linesTitle')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLines((current) => [...current, { description: '', amount: '' }])}
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('actions.add')}
              </Button>
            </div>
            {lines.map((line, index) => (
              <div key={index} className="grid grid-cols-[1fr_9rem_2.5rem] items-end gap-2">
                <Input
                  aria-label={t('billing.fields.lineDescription')}
                  placeholder={t('billing.fields.lineDescription')}
                  value={line.description}
                  onChange={(event) => setLine(index, 'description', event.target.value)}
                />
                <Input
                  aria-label={t('billing.fields.lineAmount')}
                  placeholder="0.00"
                  inputMode="decimal"
                  value={line.amount}
                  onChange={(event) => setLine(index, 'amount', event.target.value)}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('actions.remove')}
                  disabled={lines.length === 1}
                  onClick={() =>
                    setLines((current) => current.filter((_, position) => position !== index))
                  }
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ))}
            <p className="text-xs text-[var(--color-ink-muted)]">{t('billing.addDescription')}</p>
          </div>

          {formError !== null &&
          formError !== 'billing.errors.workOrderRequired' &&
          formError !== 'billing.errors.taxInvalid' ? (
            <p role="alert" className="text-sm text-[var(--color-danger)]">
              {t(formError)}
            </p>
          ) : null}
        </div>
      </Dialog>
    </Page>
  );
}

function toneFor(status: InvoiceStatus): 'neutral' | 'info' | 'warning' | 'success' | 'danger' {
  switch (status) {
    case 'draft':
      return 'neutral';
    case 'issued':
      return 'info';
    case 'partially_paid':
      return 'warning';
    case 'paid':
      return 'success';
    case 'void':
      return 'danger';
  }
}
