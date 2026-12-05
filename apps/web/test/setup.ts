import '@testing-library/jest-dom/vitest';

import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

import type { RealtimeClient } from '@/lib/socket';

import { setRealtimeClientFactory } from '@/hooks/use-socket';

/**
 * Five seconds, not the one-second default.
 *
 * `findBy*` and `waitFor` poll for one second before they give up, and that is
 * independent of the ten-second `testTimeout` in `vite.config.ts`. Forty files
 * render in parallel, so a screen that needs 300 ms alone can need 1.5 s while
 * coverage instrumentation is running — and the failure it produces says "the
 * button is missing", which is not the truth. This was a real intermittent red:
 * `vendors.test.tsx` failed in the coverage gate (1.19 s) and passed in the
 * plain run, with no code change between them. Raising the *wait* keeps every
 * assertion strict; only the patience changes.
 */
configure({ asyncUtilTimeout: 5_000 });

/**
 * jsdom does not implement `matchMedia`, which the theme resolver calls. A stub
 * returning "no preference" keeps tests deterministic; a test that cares about
 * the system preference overrides it explicitly.
 */
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});

/**
 * jsdom has no layout engine, so `ResizeObserver` (used by Radix) is absent.
 * A no-op implementation is enough: the components under test do not depend on
 * measured sizes.
 */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

/**
 * No test opens a socket.
 *
 * Any render of the app shell mounts the realtime hook, and the real factory would
 * have `io()` reach for a server from jsdom, retry in the background and keep the
 * process alive after the test finished. This stub is disconnected and delivers
 * nothing; a test that needs real client behaviour installs its own factory with
 * `setRealtimeClientFactory` and drives a fake socket through `createRealtimeClient`.
 */
const offlineClient: RealtimeClient = {
  status: 'disconnected',
  on() {
    return () => {};
  },
  onStatusChange(handler) {
    handler('disconnected');
    return () => {};
  },
  async subscribeRequest() {
    return { ok: false, code: 'INTERNAL_ERROR' };
  },
  async unsubscribeRequest() {
    return { ok: false, code: 'INTERNAL_ERROR' };
  },
  disconnect() {},
};

setRealtimeClientFactory(() => offlineClient);

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
});
