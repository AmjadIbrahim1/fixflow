import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

import type { RealtimeClient } from '@/lib/socket';

import { setRealtimeClientFactory } from '@/hooks/use-socket';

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
