import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import ar from './locales/ar.json';
import en from './locales/en.json';

/** The app source, resolved from the package root Vitest runs in. */
const SOURCE_ROOT = join(process.cwd(), 'src');

/**
 * Guards the screens a reviewer will actually open.
 *
 * Bilingual products break in one specific way: a new screen is written in the
 * developer's language and never wired to the catalogue, so the Arabic UI is
 * half English. That is invisible in an English screenshot and obvious to the
 * target user, so it is checked here rather than left to review.
 *
 * This is a *completeness* check on the catalogue, not a ban on literals: every
 * screen has to name its own copy and its delivery phase through translation
 * keys. Proper nouns (`FixFlow`, `FF`) and values passed in as props are fine.
 */
const KEY_PREFIXES = [
  'app.',
  'meta.',
  'nav.',
  'actions.',
  'state.',
  'notFound.',
  'landing.',
  'auth.',
  'theme.',
  'language.',
  // Shared API failure vocabulary: every feature maps a code to one of these.
  'errors.',
  // P4-T4: the property hierarchy screens. Each group is a screen or a
  // resource's vocabulary, not a bucket for leftovers.
  'properties.',
  'buildings.',
  'units.',
  'assets.',
  'requests.',
  // P6-T5: the technician workspace.
  'workOrders.',
  // P7-T5: service levels — the badge, the overdue queue, and policy settings.
  'sla.',
  // P8-T5: the bell, the inbox page and the preference matrix.
  'notifications.',
  // P9-T2: the operations dashboard. Its own group rather than borrowing the
  // queue's vocabulary: the two screens count different things ("a broken
  // promise" versus "a late resolution") and the copy has to say so.
  'dashboard.',
  // P10-T1: the role editor — roles, the allow/deny matrix, and the permission
  // catalogue it renders.
  'roles.',
  // P10-T2: the roster, the invitation list, and the accept-invitation page's
  // form copy (the page's own labels live under `auth.invitation`).
  'members.',
  // P10-T3: the settings hub and the organization's own settings screen. It is
  // also the phase that retired the `placeholder.` group — no screen is a
  // placeholder any more.
  'settings.',
  // P10-T4: the vendor list and the quote approval queue.
  'vendors.',
  // P10-T5: preventive schedules — the plan, its cadence, and its cycles.
  'preventive.',
  // P11-T2: invoices, their lines, payments, and the fixed issue document.
  'billing.',
  // P15: the demo strip. Its own group rather than `auth.` because the banner is
  // mounted on the landing page and inside the workspace too, so its copy is not
  // the sign-in screen's.
  'demo.',
];

function lookup(locale: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
}

/**
 * Whether the catalogue can answer `key`, plural forms included.
 *
 * i18next resolves `t('roles.memberCount', { count })` to `roles.memberCount_one`
 * or `roles.memberCount_other` (and, in Arabic, `_zero`/`_two`/`_few`/`_many`).
 * A literal-key check that only looked for the bare path reported every correctly
 * pluralised call as missing, which would push copy out of the catalogue to keep a
 * test green — the opposite of what this file is for.
 */
const PLURAL_SUFFIXES = ['_zero', '_one', '_two', '_few', '_many', '_other'] as const;

function hasKey(locale: unknown, key: string): boolean {
  if (lookup(locale, key) !== undefined) return true;

  const parts = key.split('.');
  const leaf = parts[parts.length - 1] ?? '';
  const parent = lookup(locale, parts.slice(0, -1).join('.'));
  if (parent === null || typeof parent !== 'object') return false;

  return PLURAL_SUFFIXES.some(
    (suffix) => (parent as Record<string, unknown>)[`${leaf}${suffix}`] !== undefined,
  );
}

describe('screen copy comes from the catalogue', () => {
  it('has copy for the not-found screen in both languages', () => {
    for (const key of ['title', 'body', 'backHome']) {
      expect(lookup(ar, `notFound.${key}`)).toEqual(expect.any(String));
      expect(lookup(en, `notFound.${key}`)).toEqual(expect.any(String));
    }
  });

  it('has a document title and description in both languages', () => {
    expect(ar.meta.title).toContain('FixFlow');
    expect(en.meta.title).toContain('FixFlow');
    expect(ar.meta.description.length).toBeGreaterThan(20);
    expect(en.meta.description.length).toBeGreaterThan(20);
  });

  it('keeps the catalogue free of stray top-level groups', () => {
    // A typo in a top-level group silently orphans every key under it, because
    // i18n happily serves `undefined` for a path that does not exist.
    const groups = new Set(KEY_PREFIXES.map((prefix) => prefix.slice(0, -1)));
    const actual = Object.keys(ar);
    expect(actual.filter((key) => !groups.has(key))).toEqual([]);
    expect(Object.keys(en).filter((key) => !groups.has(key))).toEqual([]);
  });

  it('leaves no translation key called from a screen out of the catalogue', () => {
    // Found in the browser, not in a test: the request detail rendered the literal
    // string `requests.noComments`, because the key was used and never written. The
    // top-level check above cannot see it — `requests` existed, the leaf did not —
    // and `screens.test` only looks at declared prefixes.
    //
    // Reads the source instead of the rendered DOM, because the bug lives in the gap
    // between the two and no single render exercises every screen.
    const files = readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' }).filter(
      (name) => name.endsWith('.tsx') && !name.includes('.test.'),
    );

    const missing: string[] = [];
    for (const name of files) {
      const source = readFileSync(join(SOURCE_ROOT, name), 'utf8');
      for (const match of source.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) {
        const key = match[1];
        // A one-word key is a namespace lookup the plural machinery builds at runtime
        // (`t(status)`), not a literal path this check can resolve.
        if (key === undefined || !key.includes('.')) continue;
        for (const [label, locale] of [
          ['en', en],
          ['ar', ar],
        ] as const) {
          if (!hasKey(locale, key)) missing.push(`${label}:${key} (${name})`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('names every activity event the server can write', () => {
    // The timeline renders `requests.event.<type>` with `defaultValue: event.type`,
    // so an event type with no copy does not fail — it prints its identifier. The
    // browser showed `sla_escalated` and eight `work_order_*` rows this way, and a
    // dynamic key like that cannot be found by the literal-key check above.
    //
    // The list is read from the API source, so a new event type is a failing test
    // rather than a raw slug in a user's timeline.
    const apiModules = join(process.cwd(), '..', 'api', 'src', 'modules');
    const scans = join(process.cwd(), '..', '..', 'packages', 'db', 'src', 'sla-scan.ts');
    // The preventive generator writes its own event from `packages/db` (P10-T5), so
    // it is scanned by name: a new generator that forgot its copy would otherwise
    // print a slug in the timeline exactly like the SLA scan once did.
    const preventiveWrites = join(
      process.cwd(),
      '..',
      '..',
      'packages',
      'db',
      'src',
      'preventive.ts',
    );

    const sources = [
      ...readdirSync(apiModules, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && !name.includes('.test.'))
        .map((name) => readFileSync(join(apiModules, name), 'utf8')),
      readFileSync(scans, 'utf8'),
      readFileSync(preventiveWrites, 'utf8'),
    ].join('\n');

    const types = new Set<string>();
    // `recordEvent(tx, scope, id, 'type', …)` across the API modules, plus the
    // scan's own `type: 'sla_escalated'`.
    // `\w+` on the third argument is not enough: half the call sites pass
    // `existing.requestId`, and a dot is not a word character.
    for (const match of sources.matchAll(/recordEvent\(\s*\w+,\s*\w+,\s*[\w.]+,\s*'([a-z_]+)'/g)) {
      if (match[1] !== undefined) types.add(match[1]);
    }
    // Scoped to the scan on purpose: the same `type: '…'` shape is now also used by
    // the notification producer, and those are notification types rather than
    // timeline events — scanning every module made this test demand copy for an
    // event the timeline never renders.
    for (const match of readFileSync(scans, 'utf8').matchAll(/^\s*type: '([a-z_]+)',?$/gm)) {
      if (match[1] !== undefined) types.add(match[1]);
    }

    // The work-order module alone writes nine of these; a count this low means the
    // extraction broke, and an empty set would make the loop below vacuous.
    expect(types.size).toBeGreaterThan(12);

    const missing: string[] = [];
    for (const type of types) {
      for (const [label, locale] of [
        ['en', en],
        ['ar', ar],
      ] as const) {
        if (lookup(locale, `requests.event.${type}`) === undefined) {
          missing.push(`${label}:requests.event.${type}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('names every reason an event can carry', () => {
    // Same defect as the event types, one level down: the timeline printed
    // `response_missed` under "السبب:", because a reason is a code the engine writes.
    // The two vocabularies are read from the repository rather than retyped here so
    // this test is about the product, not about a copy of the product.
    const scan = readFileSync(
      join(process.cwd(), '..', '..', 'packages', 'db', 'src', 'sla-scan.ts'),
      'utf8',
    );

    // `export type EscalationReason = 'response_missed' | 'resolution_missed' | …`
    const declaration = /export type EscalationReason =([^;]+);/.exec(scan);
    expect(declaration).not.toBeNull();

    const escalation = [...(declaration?.[1] ?? '').matchAll(/'([a-z_]+)'/g)]
      .map((match) => match[1])
      .filter((value): value is string => value !== undefined);

    // The cancellation vocabulary is already in the catalogue; the reason copy has to
    // cover the same codes a cancel row can carry.
    const cancels = Object.keys(en.requests.cancelWhy);

    expect(escalation).toHaveLength(3);
    expect(cancels.length).toBeGreaterThan(3);

    const missing: string[] = [];
    for (const reason of [...escalation, ...cancels]) {
      for (const [label, locale] of [
        ['en', en],
        ['ar', ar],
      ] as const) {
        if (lookup(locale, `requests.reason.${reason}`) === undefined) {
          missing.push(`${label}:requests.reason.${reason}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});
