import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Paperclip } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import { requestsApi, type CategoryNode } from './requests-api';
import { useRequestMutations } from './use-requests';

import type { PropertySummary } from '@/features/properties/properties-api';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';
import { useProperties } from '@/features/properties/use-properties';
import { errorMessageKey } from '@/lib/api-errors';
import { readDraft, saveDraft, clearDraft } from '@/lib/form-draft';
import { translateError } from '@/lib/form-errors';
import { useActiveOrganizationId } from '@/session/use-session';

/** The largest image the API accepts, and how many may be attached (edgeCases Q65). */
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

const DRAFT_KEY = 'new-maintenance-request';

const schema = z.object({
  title: z.string().trim().min(1, 'requests.errors.titleRequired').max(140),
  description: z.string().trim().min(1, 'requests.errors.descriptionRequired').max(4000),
  propertyId: z.string().uuid('requests.errors.propertyRequired'),
  categoryId: z.string().uuid('requests.errors.categoryRequired').or(z.literal('')),
  /**
   * The emergency short flow (edgeCases Q40). Not a second form: the plan's
   * requirement is that a gas leak can be reported without first choosing a
   * category, so this flag is what makes the category genuinely optional for the
   * one case that matters. Staff re-triage afterwards.
   */
  isEmergency: z.boolean(),
});

type FormValues = z.infer<typeof schema>;

/**
 * The request form (P5-T6).
 *
 * Three decisions worth naming:
 *
 *  - **The category is required**, so the priority the request inherits is decided
 *    by somebody who knew what they were choosing (R4). The emergency short flow
 *    is the one exception the plan allows (edge Q40): a checkbox that lifts the
 *    requirement, because a gas leak should not wait for a taxonomy decision.
 *  - **Photos are validated before the request exists**, because rejecting the
 *    sixth image after a successful create would leave a request with no evidence
 *    and no way to add it without a second trip.
 *  - **The draft is saved as you type** (edge Q6): a session that expires mid-form
 *    must not cost the description somebody just wrote.
 */
export function RequestForm({
  onCreated,
  onCancel,
}: {
  onCreated: (requestId: string) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const organizationId = useActiveOrganizationId();
  // The tenant is part of the key as well as the logout cleanup: a draft must
  // never belong to the origin alone.
  const draftKey = organizationId === undefined ? DRAFT_KEY : `${DRAFT_KEY}:${organizationId}`;
  const mutations = useRequestMutations(organizationId);

  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const properties = useProperties(organizationId, { limit: 100 });
  const categories = useQuery({
    queryKey: ['requests', organizationId ?? 'none', 'categories'],
    enabled: organizationId !== undefined,
    queryFn: () => requestsApi.categories(organizationId as string),
  });

  const draft = readDraft<FormValues>(draftKey);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: draft?.title ?? '',
      description: draft?.description ?? '',
      propertyId: draft?.propertyId ?? '',
      categoryId: draft?.categoryId ?? '',
      isEmergency: (draft as { isEmergency?: string } | null)?.isEmergency === 'true',
    },
  });

  // Persist on every change; a draft is a convenience, never a promise (the helper
  // swallows storage failures).
  useEffect(() => {
    const subscription = form.watch((values) => {
      saveDraft(draftKey, {
        title: values.title ?? '',
        description: values.description ?? '',
        propertyId: values.propertyId ?? '',
        categoryId: values.categoryId ?? '',
        // `saveDraft` stores strings only — a contract worth keeping, since the
        // helper is shared and "nothing but text" is what makes it safe for
        // search terms. The flag is a string here and parsed on read.
        isEmergency: String(values.isEmergency ?? false),
      });
    });
    return () => subscription.unsubscribe();
  }, [form, draftKey]);

  function onPickFiles(event: React.ChangeEvent<HTMLInputElement>): void {
    const picked = Array.from(event.target.files ?? []);
    setFileError(null);

    if (picked.length + files.length > MAX_IMAGES) {
      setFileError(t('requests.errors.tooManyImages', { max: MAX_IMAGES }));
      return;
    }

    const invalid = picked.find(
      (file) => !ALLOWED_TYPES.includes(file.type) || file.size > MAX_IMAGE_BYTES,
    );
    if (invalid !== undefined) {
      setFileError(
        invalid.size > MAX_IMAGE_BYTES
          ? t('requests.errors.imageTooLarge', { name: invalid.name })
          : t('requests.errors.imageType', { name: invalid.name }),
      );
      return;
    }

    setFiles((current) => [...current, ...picked]);
  }

  const onSubmit = form.handleSubmit(async (values) => {
    /**
     * The category is required *unless* this is an emergency (edgeCases Q40).
     *
     * Kept out of the Zod schema on purpose: a conditional requirement expressed
     * through `superRefine` widens the resolver's inferred type, and every read of
     * `values` then needs an index-signature cast — which is how a form ends up
     * passing `undefined` to the API and calling it type-safe. Setting the error on
     * the field keeps the message where the user is looking.
     */
    if (!values.isEmergency && values.categoryId === '') {
      form.setError('categoryId', { message: 'requests.errors.categoryRequired' });
      return;
    }

    try {
      const created = await mutations.createRequest.mutateAsync({
        propertyId: values.propertyId,
        ...(values.categoryId === '' ? {} : { categoryId: values.categoryId }),
        title: values.title,
        description: values.description,
        ...(values.isEmergency ? { isEmergency: true } : {}),
      });
      const requestId = created.request.id;

      // The request exists from here on, so the dialog must not stay open offering
      // to create a second one: a failed photo upload used to be swallowed, which
      // left a live request behind a form whose next click duplicated it. The
      // uploads are retried from the request screen; the failure is reported.
      clearDraft(draftKey);
      setSubmitError(null);
      onCreated(requestId);

      let uploadFailed = false;
      for (const file of files) {
        try {
          await mutations.attachImage.mutateAsync({ requestId, file });
        } catch {
          uploadFailed = true;
        }
      }
      if (uploadFailed) {
        toast.error(t('requests.errors.photoUpload'));
      }
    } catch (error) {
      // Translated from the API's code, not shown as the server's Arabic prose.
      setSubmitError(errorMessageKey(error));
    }
  });

  const flatCategories = flatten(categories.data?.data ?? []);
  const propertyList: PropertySummary[] = properties.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => void onSubmit(event)}>
      <Field
        label={t('requests.form.title')}
        error={translateError(form.formState.errors.title?.message, t)}
        required
      >
        {(controlProps) => <Input {...controlProps} {...form.register('title')} />}
      </Field>

      <Field
        label={t('requests.form.description')}
        error={translateError(form.formState.errors.description?.message, t)}
        required
      >
        {(controlProps) => (
          <textarea
            {...controlProps}
            {...form.register('description')}
            rows={4}
            className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-[var(--color-focus)]"
          />
        )}
      </Field>

      <Field
        label={t('requests.form.property')}
        error={translateError(form.formState.errors.propertyId?.message, t)}
        required
      >
        {(controlProps) => (
          <select
            {...controlProps}
            {...form.register('propertyId')}
            className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm"
          >
            <option value="">{t('requests.form.chooseProperty')}</option>
            {propertyList.map((property) => (
              <option key={property.id} value={property.id}>
                {property.name}
              </option>
            ))}
          </select>
        )}
      </Field>

      {/*
        The emergency short flow (edgeCases Q40), placed above the category so the
        person reporting a gas leak meets the shortcut before they meet the thing
        it makes optional.
      */}
      <label className="flex items-start gap-2 rounded-md bg-[var(--color-surface-raised)] p-3 text-sm">
        <input type="checkbox" className="mt-0.5" {...form.register('isEmergency')} />
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">{t('requests.form.emergency')}</span>
          <span className="text-xs text-[var(--color-ink-muted)]">
            {t('requests.form.emergencyHint')}
          </span>
        </span>
      </label>

      <Field
        label={t('requests.form.category')}
        hint={t('requests.form.categoryHint')}
        error={translateError(form.formState.errors.categoryId?.message, t)}
        required={!form.watch('isEmergency')}
      >
        {(controlProps) => (
          <select
            {...controlProps}
            {...form.register('categoryId')}
            className="h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm"
          >
            <option value="">{t('requests.form.chooseCategory')}</option>
            {flatCategories.map((category) => (
              <option key={category.id} value={category.id}>
                {i18n.language === 'ar' ? category.nameAr : category.nameEn}
                {category.depth > 0 ? ` — ${category.nameEn}` : ''}
              </option>
            ))}
          </select>
        )}
      </Field>

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" htmlFor="request-images">
          {t('requests.form.photos', { max: MAX_IMAGES })}
        </label>
        <input
          id="request-images"
          type="file"
          accept={ALLOWED_TYPES.join(',')}
          multiple
          onChange={onPickFiles}
          className="text-sm"
        />
        {files.length > 0 ? (
          <ul className="flex flex-wrap gap-2" data-testid="selected-images">
            {files.map((file) => (
              <li
                key={file.name}
                className="flex items-center gap-1 rounded-md bg-[var(--color-surface-raised)] px-2 py-1 text-xs"
              >
                <Paperclip aria-hidden="true" className="size-3" />
                {file.name}
              </li>
            ))}
          </ul>
        ) : null}
        {fileError ? (
          <p role="alert" className="text-xs text-[var(--color-danger)]">
            {fileError}
          </p>
        ) : null}
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {t('actions.create')}
        </Button>
      </div>
      {submitError ? (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {t(submitError)}
        </p>
      ) : null}
    </form>
  );
}

interface FlatCategory extends CategoryNode {
  depth: number;
}

/** Depth-first flattening, so the `<select>` shows the tree without extra markup. */
function flatten(nodes: CategoryNode[], depth = 0): FlatCategory[] {
  return nodes.flatMap((node) => [{ ...node, depth }, ...flatten(node.children ?? [], depth + 1)]);
}
