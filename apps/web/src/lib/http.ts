import { createApiClient } from './api';

/**
 * The app's single HTTP client.
 *
 * `baseUrl` is `/api/v1` — same origin, always. In development Vite proxies it to
 * the API; in production the web host rewrites it. That is what keeps the session
 * cookie first-party, so `SameSite=Lax` still works without a custom domain
 * (ruling R13).
 *
 * There is deliberately no `onUnauthorized` handler: a 401 from `/auth/me` means
 * "not signed in", which is a normal answer the session hook turns into `null`.
 * A global redirect on every 401 would fight the guard and log a visitor out of a
 * public page.
 */
export const api = createApiClient({ baseUrl: '/api/v1' });
