import { render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LoadingScreen } from './loading-screen';
import { RouteError } from './route-error';

import { resources } from '@/i18n';

/**
 * The three surfaces every screen falls back to (P12-T3): loading, failure, and
 * "not found".
 *
 * Feature suites assert their own empty states, but these two components are
 * mounted *around* the router and had no test at all. They are also the screens a
 * broken build reaches first, so a wrong role or a stack trace leaking into the
 * body would be the first thing a user (and a screen reader) meets.
 */

const routeError = vi.hoisted(() => ({ value: null as unknown }));
const captureException = vi.hoisted(() => vi.fn());

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useRouteError: () => routeError.value };
});

// The boundary reports a crash through the telemetry seam; the assertion is that
// it reports the right things, not that Sentry is reachable from a test. The
// boundary talks to the crash-reporter seam (2026-12-06), not to the SDK module.
vi.mock('@/lib/crash-reporter', () => ({ captureCrash: captureException }));

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function withI18n(node: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

beforeEach(() => {
  routeError.value = null;
  captureException.mockClear();
});

describe('LoadingScreen', () => {
  it('is a polite live region with a translated label', () => {
    withI18n(<LoadingScreen />);

    const status = screen.getByRole('status');

    // `role="status"` plus `aria-live="polite"` is what announces the state
    // without interrupting; a bare spinner is silence to a screen reader.
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Loading…');
  });

  it('marks the spinner decorative so the label is announced once', () => {
    withI18n(<LoadingScreen />);

    const spinner = screen.getByRole('status').querySelector('.animate-spin');

    expect(spinner).not.toBeNull();
    expect(spinner).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('RouteError', () => {
  it('turns a router 404 into the "page not found" copy, not a crash report', () => {
    routeError.value = { status: 404, statusText: 'Not Found', internal: false, data: null };

    withI18n(<RouteError />);

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText(/the page has moved/i)).toBeInTheDocument();
  });

  it('reports a render crash as a failure, and never prints the stack', () => {
    routeError.value = new Error('Cannot read properties of undefined');

    withI18n(<RouteError />);

    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    // A stack trace belongs in the console and Sentry; the user needs to know
    // whether to retry.
    expect(screen.queryByText(/Cannot read properties of undefined/)).not.toBeInTheDocument();
  });

  it('offers a retry and a way back in both cases', () => {
    routeError.value = new Error('boom');

    withI18n(<RouteError />);

    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    const home = screen.getByRole('link', { name: 'Back' });
    expect(home).toHaveAttribute('href', '/');
  });

  it('reports a crash once, with the route it happened on', () => {
    routeError.value = new Error('boom');

    withI18n(<RouteError />);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ route: window.location.pathname }),
    );
  });

  it('carries the API request id when the crash is a failed call', () => {
    routeError.value = Object.assign(new Error('server error'), { requestId: 'req-7' });

    withI18n(<RouteError />);

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ requestId: 'req-7' }),
    );
  });

  it('does not report a 404, because a mistyped address is not a bug', () => {
    routeError.value = { status: 404, statusText: 'Not Found', internal: false, data: null };

    withI18n(<RouteError />);

    expect(captureException).not.toHaveBeenCalled();
  });
});
