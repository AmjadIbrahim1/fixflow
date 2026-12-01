/**
 * The storage driver, re-exported from `@fixflow/shared` (P9-T3).
 *
 * It moved because a second process now needs it: the worker writes a stored
 * export and mints the same kind of signed link the API serves. Two copies of an
 * HMAC scheme is two ways for a link to stop verifying, and the failure would only
 * appear in production when a queued export's link 403s.
 *
 * The file stays as a module boundary so the API's imports (and its tests) keep
 * naming `lib/storage.js`, which is what a route reads as "the storage seam".
 */
export {
  InMemoryStorageDriver,
  LocalStorageDriver,
  resolveStorageRoot,
  type SignedUrl,
  type StorageDriver,
} from '@fixflow/shared/storage';
