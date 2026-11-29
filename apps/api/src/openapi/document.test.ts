import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The OpenAPI document, as a client generator sees it (P1-T6).
 *
 * `pnpm generate:api` writes the document and then runs `openapi-typescript`
 * over it. This suite reads the *written* file rather than regenerating it,
 * because the point is to catch a document that generation cannot consume —
 * not to re-test `generateOpenApiDocument`, which `openapi.test.ts` already
 * does against the served route.
 *
 * A missing document is not skipped: skipped tests are how a required build
 * step becomes optional in practice.
 */
const DOCUMENT_PATH = join(process.cwd(), 'openapi.json');

interface OpenApiDocument {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  components?: { schemas?: Record<string, unknown> };
}

function readDocument(): OpenApiDocument {
  return JSON.parse(readFileSync(DOCUMENT_PATH, 'utf8')) as OpenApiDocument;
}

describe('generated OpenAPI document', () => {
  it('exists, because `pnpm generate:api` is what writes it', () => {
    expect(readDocument).not.toThrow();
  });

  it('is 3.1 and carries every documented operation', () => {
    const document = readDocument();

    expect(document.openapi).toBe('3.1.0');

    const operations = Object.values(document.paths).reduce(
      (total, path) =>
        total +
        Object.keys(path).filter((member) =>
          ['get', 'post', 'patch', 'put', 'delete'].includes(member),
        ).length,
      0,
    );

    // A floor rather than an exact count: the number grows with every phase, and
    // a test that has to be edited for each new route would be deleted instead.
    expect(operations).toBeGreaterThan(50);
  });

  it('names every operation so a generated method is readable', () => {
    const document = readDocument();

    const unnamed = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods)
        .filter(([method, value]) => method !== 'parameters' && typeof value === 'object')
        .filter(([, value]) => (value as { operationId?: string }).operationId === undefined)
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    );

    expect(unnamed).toEqual([]);
  });

  it('gives every operation a unique id', () => {
    const document = readDocument();

    const ids = Object.values(document.paths).flatMap((methods) =>
      Object.entries(methods)
        .filter(([method]) => method !== 'parameters')
        .map(([, value]) => (value as { operationId?: string }).operationId ?? ''),
    );

    // Derived from path + method, so a collision means two routes that differ
    // only in a segment the derivation drops. A generator rejects a duplicate
    // id, and finding that out at generation time in CI is cheaper than here —
    // but here is where the reason is written down.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.length > 0)).toBe(true);
  });

  it('uses a placeholder server, never a developer machine', () => {
    const raw = readFileSync(DOCUMENT_PATH, 'utf8');

    // The generated client resolves its host from the caller. Baking a hostname
    // in would ship one environment's address into every consumer.
    expect(raw).not.toContain('127.0.0.1');
  });
});
