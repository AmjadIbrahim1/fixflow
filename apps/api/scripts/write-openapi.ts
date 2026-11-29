#!/usr/bin/env node
/**
 * Writes the OpenAPI document to disk so a client can be generated from it.
 *
 * Exists because the document is a *runtime* value: `generateOpenApiDocument`
 * builds it from the registry that the module files populate on import. A
 * client generator needs a file, and requiring a running server just to produce
 * one would make the typed client unavailable in CI before anything is
 * deployed.
 *
 * The base URL written into `servers` is deliberately a placeholder: a generated
 * client should resolve its host from the caller, not from a document that was
 * built on a laptop.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateOpenApiDocument } from '../src/openapi/document.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUTPUT = resolve(HERE, '..', 'openapi.json');

const document = generateOpenApiDocument('http://localhost:4000');

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, `${JSON.stringify(document, null, 2)}\n`, 'utf8');

const pathCount = Object.keys(document.paths ?? {}).length;
process.stdout.write(`Wrote ${pathCount} paths to ${OUTPUT}\n`);
