import { deflateSync } from 'node:zlib';

/**
 * Deterministic identity and real file bytes for the production demo (P14).
 *
 * Two problems this file exists to solve, both of them about a seed that can be
 * run twice:
 *
 *  1. **Every row needs the same id on the second run.** The seed is idempotent by
 *     inserting with fixed primary keys and `on conflict do nothing`, which repairs
 *     a half-finished run instead of dying on a duplicate key. A random UUID would
 *     make the second run a second tenant.
 *  2. **An attachment must point at bytes that exist.** The alternative — a row
 *     with a plausible `storage_key` and nothing behind it — is the exact defect
 *     the brief forbids, and it fails silently until somebody clicks the image.
 *
 * The id layout is `TTTTTTTT-KKKK-7000-8000-NNNNNNNNNNNN`: a per-organization
 * prefix, a per-entity-kind code, and a counter. It is a valid UUID (version 7
 * nibble, RFC 9562 variant) but it is **not** time-ordered — unlike ids the
 * application generates. That is cosmetic: nothing in the product parses a
 * timestamp out of an id, and the existing demo seed already ships literal ids for
 * the same reason.
 */

/** The two tenants this seed owns. Nothing else is ever written by it. */
export type DemoOrg = 'acme' | 'horizon';

const ORG_PREFIX: Record<DemoOrg, string> = {
  // 0x019f_0001 / 0x019f_0002 — far from the hand-written ids the first demo seed
  // uses (`018f0000-…`) so the two datasets can coexist in one database.
  acme: '019f0001',
  horizon: '019f0002',
};

/**
 * One four-hex block per entity kind.
 *
 * A shared counter would collide as soon as two kinds were seeded in a different
 * order, so the kind is part of the key rather than a comment about it.
 */
const KIND_CODE = {
  /** The tenant row itself. */
  org: '0000',
  user: '0001',
  member: '0002',
  role: '0003',
  category: '0004',
  property: '0005',
  building: '0006',
  unit: '0007',
  unitMember: '0008',
  policy: '0009',
  request: '000a',
  sla: '000b',
  activity: '000c',
  comment: '000d',
  attachment: '000e',
  workOrder: '000f',
  assignment: '0010',
  woTask: '0011',
  workLog: '0012',
} as const;

export type DemoKind = keyof typeof KIND_CODE;

/** The fixed primary key for one row. `n` is stable per kind within one tenant. */
export function demoId(org: DemoOrg, kind: DemoKind, n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error(`demoId: n must be a non-negative integer`);
  const suffix = n.toString(16).padStart(12, '0');
  return `${ORG_PREFIX[org]}-${KIND_CODE[kind]}-7000-8000-${suffix}`;
}

/** Every account in both tenants shares one password, like the existing demo seed. */
export const DEMO_ACCOUNT_PASSWORD = 'FixFlow!Demo2026';

/**
 * The demo organizations' slugs. These are the idempotency handles: the seed asks
 * "does this slug exist?" before writing anything.
 */
export const DEMO_ORG_SLUGS: Record<DemoOrg, string> = {
  acme: 'acme-technology-solutions',
  horizon: 'horizon-creative-agency',
};

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const kind = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([kind, data])), 0);
  return Buffer.concat([length, kind, data, crc]);
}

/**
 * A real, valid PNG of one flat colour.
 *
 * Not a placeholder constant: the API validates uploads by **magic bytes**
 * (`image-signature.ts`, edgeCases Q68), so a seeded attachment that is not
 * actually a PNG is refused by the same code a visitor's upload goes through
 * — which is the only way this seed proves anything.
 *
 * The colour is derived from the label so two attachments on the same request are
 * visibly different rather than two identical squares.
 */
export function demoPng(label: string, width = 320, height = 200): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const hash = [...label].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 0xffffff, 7);
  const rgb: [number, number, number] = [
    0x40 + ((hash >> 16) & 0x7f),
    0x40 + ((hash >> 8) & 0x7f),
    0x40 + (hash & 0x7f),
  ];

  // A soft vertical gradient keeps the file a little larger than a single line,
  // which exercises the byte-size column with something believable.
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type: none
    const shade = Math.round((y / height) * 24);
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = Math.min(255, rgb[0] + shade);
      raw[p + 1] = Math.min(255, rgb[1] + shade);
      raw[p + 2] = Math.min(255, rgb[2] + shade);
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
