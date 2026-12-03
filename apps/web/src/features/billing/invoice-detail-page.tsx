import { ArrowRight, FileDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';

import { billingApi } from './billing-api';
import { useBillingMutations, useInvoice } from './use-billing';

import type { InvoiceStatus, PaymentMethod } from './billing-api';

import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { errorMessageKey } from '@/lib/api-errors';

/**
 * One invoice (P11-T2).
 *
 * The screen is the lifecycle: a draft can be edited or issued; an issued bill
 * can take payments; an unsettled bill can be voided with a reason; a paid bill
 * can only be read (and downloaded). There is no "edit" once issued, because the
 * backend has no such operation — the missing button is the honest interface for
 * the missing route.
 *
 * The PDF button points at the same-origin download URL so the session cookie
 * travels with it; for an issued bill the server serves the stored snapshot, not
 * a fresh render.
 */
export default function InvoiceDetailPage() {
  const { t, i18n } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const navigate = useNavigate();
  const query = useInvoice(organizationId, invoiceId);
  const { issueInvoice, recordPayment, voidInvoice, updateInvoice } =
    useBillingMutations(organizationId);

  const [issueOpen, setIssueOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [receivedAt, setReceivedAt] = useState('');
  const [reason, setReason] = useState('');
  const [tax, setTax] = useState('0');
  const [dueAt, setDueAt] = useState('');
  const [lines, setLines] = useState<{ description: string; amount: string }[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const invoice = query.data?.invoice;

  if (query.isLoading) {
    return (
      <Page title={t('billing.title')}>
        <p className="text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
      </Page>
    );
  }

  if (invoice === undefined) {
    return (
      <Page title={t('billing.title')} description={t('state.errorHint')}>
        <Button
          variant="ghost"
          onClick={() => {
            void navigate('/app/invoices');
          }}
        >
          {t('actions.back')}
        </Button>
      </Page>
    );
  }

  const openPayment = () => {
    setAmount(invoice.balance);
    setMethod('cash');
    setReference('');
    setReceivedAt(toDateTimeInput(new Date()));
    setFormError(null);
    setPaymentOpen(true);
  };

  const openVoid = () => {
    setReason('');
    setFormError(null);
    setVoidOpen(true);
  };

  const openEdit = () => {
    setTax((invoice.taxRateBasisPoints / 100).toFixed(2));
    setDueAt(invoice.dueAt === null ? '' : toDateInput(new Date(invoice.dueAt)));
    setLines(invoice.lines.map((line) => ({ description: line.description, amount: line.amount })));
    setFormError(null);
    setEditOpen(true);
  };

  const submitIssue = async () => {
    try {
      await issueInvoice.mutateAsync({
        invoiceId: invoice.id,
        input: {
          version: invoice.version,
          lang: i18n.language.startsWith('ar') ? 'ar' : 'en',
        },
      });
      toast.success(t('billing.issued'));
      setIssueOpen(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const submitPayment = async () => {
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) {
      setFormError('billing.errors.amountInvalid');
      return;
    }
    try {
      await recordPayment.mutateAsync({
        invoiceId: invoice.id,
        input: {
          amount,
          method,
          ...(reference.trim() === '' ? {} : { reference: reference.trim() }),
          ...(receivedAt === '' ? {} : { receivedAt: new Date(receivedAt).toISOString() }),
        },
      });
      toast.success(t('billing.paymentSaved'));
      setPaymentOpen(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const submitVoid = async () => {
    if (reason.trim() === '') {
      setFormError('billing.errors.reasonRequired');
      return;
    }
    try {
      await voidInvoice.mutateAsync({
        invoiceId: invoice.id,
        input: { version: invoice.version, reason: reason.trim() },
      });
      toast.success(t('billing.voided'));
      setVoidOpen(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const submitEdit = async () => {
    const taxValue = Number(tax);
    if (!Number.isFinite(taxValue) || taxValue < 0 || taxValue > 100) {
      setFormError('billing.errors.taxInvalid');
      return;
    }
    if (
      lines.some(
        (line) =>
          line.description.trim() === '' || !/^\d{1,10}(\.\d{1,2})?$/.test(line.amount.trim()),
      )
    ) {
      setFormError('billing.errors.amountInvalid');
      return;
    }
    try {
      await updateInvoice.mutateAsync({
        invoiceId: invoice.id,
        input: {
          version: invoice.version,
          taxRateBasisPoints: Math.round(taxValue * 100),
          dueAt: dueAt === '' ? null : new Date(dueAt).toISOString(),
          lines: lines.map((line) => ({
            description: line.description.trim(),
            amount: line.amount.trim(),
          })),
        },
      });
      toast.success(t('billing.draftSaved'));
      setEditOpen(false);
    } catch (error) {
      toast.error(t(errorMessageKey(error)));
    }
  };

  const setLine = (index: number, field: 'description' | 'amount', value: string) => {
    setLines((current) =>
      current.map((line, position) => (position === index ? { ...line, [field]: value } : line)),
    );
  };

  return (
    <Page
      title={invoice.invoiceNumber}
      description={`${invoice.workOrderTitle} · ${invoice.requestCode}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={toneFor(invoice.status)}>{t(`billing.statuses.${invoice.status}`)}</Badge>
          <a
            className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--color-border-strong)] px-3 text-sm font-medium text-[var(--color-ink)] hover:bg-[var(--color-primary-soft)]"
            href={billingApi.pdfUrl(organizationId as string, invoice.id)}
            target="_blank"
            rel="noreferrer"
          >
            <FileDown className="size-4" aria-hidden="true" />
            {t('billing.downloadPdf')}
          </a>
          <Button
            variant="ghost"
            onClick={() => {
              void navigate('/app/invoices');
            }}
          >
            <ArrowRight className="size-4 rtl:rotate-180" aria-hidden="true" />
            {t('actions.back')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>{t('billing.linesTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] text-start text-xs text-[var(--color-ink-muted)]">
                  <th className="py-2 pe-3 text-start">#</th>
                  <th className="py-2 pe-3 text-start">{t('billing.fields.lineDescription')}</th>
                  <th className="py-2 text-end">{t('billing.fields.lineAmount')}</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line, index) => (
                  <tr key={line.id} className="border-b border-[var(--color-border)] last:border-0">
                    <td className="py-2 pe-3 text-[var(--color-ink-muted)]">{index + 1}</td>
                    <td className="py-2 pe-3">{line.description}</td>
                    <td className="py-2 text-end tabular-nums">{line.amount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="ms-auto mt-4 flex w-64 flex-col gap-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-[var(--color-ink-muted)]">{t('billing.fields.subtotal')}</dt>
                <dd className="tabular-nums">{invoice.subtotal} EGP</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--color-ink-muted)]">
                  {t('billing.fields.tax')} ({invoice.taxRateBasisPoints / 100}%)
                </dt>
                <dd className="tabular-nums">{invoice.tax} EGP</dd>
              </div>
              <div className="flex justify-between border-t border-[var(--color-border-strong)] pt-1 text-base font-semibold">
                <dt>{t('billing.columns.total')}</dt>
                <dd className="tabular-nums">{invoice.total} EGP</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('billing.paymentsTitle')}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="mb-4 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <p className="text-xs text-[var(--color-ink-muted)]">
                    {t('billing.columns.paid')}
                  </p>
                  <p className="font-semibold tabular-nums">{invoice.paidAmount} EGP</p>
                </div>
                <div>
                  <p className="text-xs text-[var(--color-ink-muted)]">
                    {t('billing.columns.balance')}
                  </p>
                  <p className="font-semibold tabular-nums">{invoice.balance} EGP</p>
                </div>
              </div>
              {invoice.payments.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-muted)]">{t('billing.noPayments')}</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {invoice.payments.map((payment) => (
                    <li
                      key={payment.id}
                      className="rounded-md border border-[var(--color-border)] p-2"
                    >
                      <p className="font-medium tabular-nums">{payment.amount} EGP</p>
                      <p className="text-xs text-[var(--color-ink-muted)]">
                        {t('billing.paymentRecordedBy', {
                          name: payment.recordedByName ?? '—',
                          method: t(`billing.methods.${payment.method}`),
                          date: formatDateTime(payment.receivedAt, i18n.language),
                        })}
                      </p>
                      <p className="text-xs text-[var(--color-ink-muted)]">
                        {t('billing.recordedAt', {
                          date: formatDateTime(payment.createdAt, i18n.language),
                        })}
                      </p>
                      {payment.reference === null ? null : (
                        <p className="text-xs text-[var(--color-ink-muted)]">
                          {t('billing.fields.reference')}: {payment.reference}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('billing.columns.job')}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              <p>{invoice.workOrderTitle}</p>
              <p className="text-[var(--color-ink-muted)]">
                {invoice.requestCode} · {invoice.requestTitle}
              </p>
              <p className="text-[var(--color-ink-muted)]">
                {invoice.propertyName}
                {invoice.unitLabel === null ? '' : ` · ${invoice.unitLabel}`}
              </p>
              {invoice.issuedAt === null ? null : (
                <p className="text-xs text-[var(--color-ink-muted)]">
                  {t('billing.issuedOn', { date: formatDate(invoice.issuedAt, i18n.language) })}
                </p>
              )}
              {invoice.dueAt === null ? null : (
                <p className="text-xs text-[var(--color-ink-muted)]">
                  {t('billing.due', { date: formatDate(invoice.dueAt, i18n.language) })}
                </p>
              )}
              {invoice.status === 'void' && invoice.voidReason !== null ? (
                <p className="rounded-md bg-[var(--color-surface-sunken)] p-2 text-xs">
                  {t('billing.reasonLabel', { reason: invoice.voidReason })}
                </p>
              ) : null}
            </CardContent>
          </Card>

          <div className="flex flex-wrap gap-2">
            {invoice.status === 'draft' ? (
              <Button variant="ghost" onClick={openEdit}>
                {t('billing.editDraft')}
              </Button>
            ) : null}
            {invoice.status === 'draft' ? (
              <Button onClick={() => setIssueOpen(true)}>{t('billing.issue')}</Button>
            ) : null}
            {invoice.status === 'issued' || invoice.status === 'partially_paid' ? (
              <Button onClick={openPayment}>{t('billing.recordPayment')}</Button>
            ) : null}
            {invoice.status !== 'paid' && invoice.status !== 'void' ? (
              <Button variant="danger" onClick={openVoid}>
                {t('billing.void')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <p className="text-xs text-[var(--color-ink-muted)]">{t('billing.snapshotNote')}</p>

      <Dialog
        open={issueOpen}
        onOpenChange={setIssueOpen}
        title={t('billing.issue')}
        description={t('billing.issueConfirm')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setIssueOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button
              onClick={() => {
                void submitIssue();
              }}
              disabled={issueInvoice.isPending}
            >
              {t('actions.confirm')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--color-ink-muted)]">{t('billing.snapshotNote')}</p>
      </Dialog>

      <Dialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        title={t('billing.recordPayment')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPaymentOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button
              onClick={() => {
                void submitPayment();
              }}
              disabled={recordPayment.isPending}
            >
              {t('actions.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('billing.fields.amount')} required>
            {(props) => (
              <Input
                {...props}
                value={amount}
                inputMode="decimal"
                onChange={(event) => setAmount(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('billing.fields.method')}>
            {(props) => (
              <select
                id={props.id}
                aria-describedby={props['aria-describedby']}
                className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)]"
                value={method}
                onChange={(event) => setMethod(event.target.value as PaymentMethod)}
              >
                {(['cash', 'bank_transfer', 'cheque'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`billing.methods.${value}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('billing.fields.reference')}>
            {(props) => (
              <Input
                {...props}
                value={reference}
                onChange={(event) => setReference(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('billing.fields.receivedAt')}>
            {(props) => (
              <Input
                {...props}
                type="datetime-local"
                value={receivedAt}
                onChange={(event) => setReceivedAt(event.target.value)}
              />
            )}
          </Field>
          {formError === 'billing.errors.amountInvalid' ? (
            <p role="alert" className="text-sm text-[var(--color-danger)]">
              {t(formError)}
            </p>
          ) : null}
        </div>
      </Dialog>

      <Dialog
        open={voidOpen}
        onOpenChange={setVoidOpen}
        title={t('billing.voidTitle')}
        description={t('billing.voidHint')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setVoidOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                void submitVoid();
              }}
              disabled={voidInvoice.isPending}
            >
              {t('billing.void')}
            </Button>
          </>
        }
      >
        <Field
          label={t('billing.fields.reason')}
          required
          error={formError === 'billing.errors.reasonRequired' ? t(formError) : undefined}
        >
          {(props) => (
            <Input {...props} value={reason} onChange={(event) => setReason(event.target.value)} />
          )}
        </Field>
      </Dialog>

      <Dialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t('billing.editDraft')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button
              onClick={() => {
                void submitEdit();
              }}
              disabled={updateInvoice.isPending}
            >
              {t('billing.saveDraft')}
            </Button>
          </>
        }
      >
        <div className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto pe-1">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('billing.fields.taxRate')}>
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
          {lines.map((line, index) => (
            <div key={index} className="grid grid-cols-[1fr_9rem_2.5rem] items-end gap-2">
              <Input
                aria-label={t('billing.fields.lineDescription')}
                value={line.description}
                onChange={(event) => setLine(index, 'description', event.target.value)}
              />
              <Input
                aria-label={t('billing.fields.lineAmount')}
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
                ×
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLines((current) => [...current, { description: '', amount: '' }])}
          >
            {t('actions.add')}
          </Button>
          {formError !== null ? (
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

function formatDate(value: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(value));
}

function formatDateTime(value: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function toDateInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function toDateTimeInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
