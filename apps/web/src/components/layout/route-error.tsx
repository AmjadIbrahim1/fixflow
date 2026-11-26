import { useTranslation } from 'react-i18next';
import { isRouteErrorResponse, useRouteError } from 'react-router';

import { Button } from '@/components/ui/button';

/**
 * Route-level error boundary.
 *
 * Shows a translated message and a way out, never a stack trace: the trace is
 * in the console and in Sentry, while the user needs to know whether to retry
 * or go home. `isRouteErrorResponse` distinguishes a 404 thrown by the router
 * from a render crash.
 */
export function RouteError() {
  const { t } = useTranslation();
  const error = useRouteError();

  const isNotFound = isRouteErrorResponse(error) && error.status === 404;

  return (
    <div className="grid min-h-dvh place-items-center bg-[var(--color-canvas)] p-6">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <h1 className="text-lg font-semibold text-[var(--color-ink)]">
          {isNotFound ? t('notFound.title') : t('state.error')}
        </h1>
        <p className="text-sm text-[var(--color-ink-muted)]">
          {isNotFound ? t('notFound.body') : t('state.errorHint')}
        </p>
        <div className="flex gap-2">
          <Button onClick={() => window.location.reload()}>{t('state.retry')}</Button>
          <Button variant="secondary" asChild>
            <a href="/">{t('actions.back')}</a>
          </Button>
        </div>
      </div>
    </div>
  );
}
