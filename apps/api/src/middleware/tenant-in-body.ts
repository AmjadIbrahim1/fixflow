import { AppError } from '@fixflow/shared';

import type { RequestHandler } from 'express';

/**
 * Refuses a request that tries to name its tenant.
 *
 * The tenant comes from the authenticated membership, never from the request
 * (Global Constraint 4). Everything downstream — the guards, `withTenant()`, the
 * RLS policies — already ignores a client-supplied tenant, so this middleware is
 * not what keeps a request isolated: it is what makes the attempt **visible**
 * instead of silently discarded.
 *
 * That distinction matters for the failure it prevents. A client that sends
 * `tenantId` believes it is choosing the tenant. If the server ignores the field
 * and answers with the caller's own tenant, the client looks correct in testing
 * and the mistake surfaces later as "the switch does not work" — or worse, as a
 * bug report that someone fixes by *honouring* the field.
 *
 * The key is matched case-insensitively at any depth (`tenantMargin` is not
 * matched; `TENANT_ID` and `property.tenantId` are). Depth matters because a
 * nested key is not a smaller mistake, and the error names the path so the client
 * author can find it.
 */
const TENANT_KEY = /^tenant_?id$/i;

export const rejectTenantInBody: RequestHandler = (req, _res, next) => {
  const inBody = findTenantKey(req.body, '');
  if (inBody !== null) {
    next(tenantInRequest(inBody));
    return;
  }

  const inQuery = findTenantKey(req.query, '');
  if (inQuery !== null) {
    next(tenantInRequest(inQuery));
    return;
  }

  next();
};

/** Depth-first search for a tenant key; returns its dotted path or `null`. */
function findTenantKey(value: unknown, path: string): string | null {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const found = findTenantKey(entry, path === '' ? String(index) : `${path}.${index}`);
      if (found !== null) return found;
    }
    return null;
  }

  if (typeof value !== 'object' || value === null) return null;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path === '' ? key : `${path}.${key}`;
    if (TENANT_KEY.test(key)) return childPath;

    const found = findTenantKey(entry, childPath);
    if (found !== null) return found;
  }

  return null;
}

function tenantInRequest(path: string): AppError {
  return new AppError('TENANT_IN_BODY', 400, 'معرّف المؤسسة لا يُقبل من الطلب؛ يُحدَّد من الجلسة.', [
    { path, message: 'the tenant is resolved from the session, not from the request' },
  ]);
}
