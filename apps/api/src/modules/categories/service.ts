import { maintenanceCategories, withTenant } from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { notFound } from '../../lib/tenant-rows.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  CategoryNode,
  CategoryPriority,
  CreateCategoryRequest,
  CategoryListQuery,
  CategoryListResponse,
  UpdateCategoryRequest,
} from '@fixflow/contracts';
import type { Transaction, Database } from '@fixflow/db';

/** A category row as the service reads it. */
type CategoryRow = typeof maintenanceCategories.$inferSelect;

/**
 * The maximum nesting depth: root → child → grandchild.
 *
 * Enforced here rather than in SQL because a CHECK cannot see ancestors without a
 * trigger; a trigger would pay a recursive walk on every insert for a rule that
 * changes once a year.
 */
const MAX_DEPTH = 3;

/**
 * Maintenance categories (P5-T1).
 *
 * Two rules this module owns, both about trees:
 *
 *  1. **Depth.** Three levels, and a re-parent is checked against the height of
 *     the subtree being moved, not just the node — otherwise a two-level branch
 *     could be dragged under a level-two parent and produce a level-four leaf.
 *  2. **No cycles.** Re-parenting a category under its own descendant would
 *     detach that branch from every root: it stays live in the database and
 *     invisible in every picker.
 *
 * "Disabled" is computed on read (`effectiveDisabled`) instead of being copied
 * onto children on write: a copied flag would have to be repaired every time a
 * parent changes, and the repair would be the thing that drifts.
 */
export interface CategoryServiceOptions {
  db: Database;
}

export class CategoryService {
  private readonly db: Database;

  constructor(options: CategoryServiceOptions) {
    this.db = options.db;
  }

  /**
   * The tree, for a picker or for management.
   *
   * Default (`available` implied) hides every category that cannot be chosen,
   * with its subtree. `includeDisabled` returns everything live and flags it.
   */
  async list(scope: TenantScope, query: CategoryListQuery): Promise<CategoryListResponse> {
    const rows = await withTenant(this.db, scope.tenantId, (tx) => loadRows(tx, scope.tenantId));

    return { data: buildTree(rows, query.includeDisabled === true) };
  }

  async create(scope: TenantScope, input: CreateCategoryRequest): Promise<CategoryNode> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      // The depth/cycle check is a read followed by a write. Serialise tree
      // edits per tenant; otherwise two concurrent re-parents can each validate
      // against pre-commit state and both commit a cycle or a fourth level.
      await lockCategoryTree(tx, scope.tenantId);
      const rows = await loadRows(tx, scope.tenantId);

      if (input.parentId !== undefined) {
        const parent = rows.find((row) => row.id === input.parentId);
        if (parent === undefined) throw notFound('التصنيف الأب غير موجود.');

        if (depthOf(parent.id, rows) + 1 > MAX_DEPTH) throw depthExceeded();
      }

      const [row] = await tx
        .insert(maintenanceCategories)
        .values({
          tenantId: scope.tenantId,
          nameAr: input.nameAr,
          nameEn: input.nameEn,
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.defaultPriority !== undefined
            ? { defaultPriority: input.defaultPriority }
            : {}),
          ...(input.sort !== undefined ? { sort: input.sort } : {}),
        })
        .returning();

      if (!row) throw new Error('createCategory: insert returned no row');
      // A disabled parent hides its whole subtree in the picker, so a new child of
      // one is born hidden. Reporting the row's own flag alone told the client the
      // opposite of what `list` would then render.
      return toNode(row, row.isDisabled || isAncestorDisabled(row.parentId, rows), []);
    });
  }

  async update(
    scope: TenantScope,
    categoryId: string,
    input: UpdateCategoryRequest,
  ): Promise<CategoryNode> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      await lockCategoryTree(tx, scope.tenantId);
      const rows = await loadRows(tx, scope.tenantId);
      const existing = rows.find((row) => row.id === categoryId);
      if (existing === undefined) throw notFound('التصنيف غير موجود.');

      if (input.parentId !== undefined && input.parentId !== null) {
        if (input.parentId === categoryId) {
          throw new AppError('VALIDATION_ERROR', 400, 'لا يمكن أن يكون التصنيف أبًا لنفسه.', [
            { path: 'parentId', message: 'a category cannot be its own parent' },
          ]);
        }

        const parent = rows.find((row) => row.id === input.parentId);
        if (parent === undefined) throw notFound('التصنيف الأب غير موجود.');

        if (descendantsOf(categoryId, rows).has(input.parentId)) {
          throw new AppError('VALIDATION_ERROR', 400, 'لا يمكن نقل تصنيف تحت أحد أبنائه.', [
            { path: 'parentId', message: 'a category cannot be moved under its own descendant' },
          ]);
        }

        // A move has to respect the *subtree's* height, not just the node's depth.
        if (depthOf(parent.id, rows) + 1 + heightOf(categoryId, rows) > MAX_DEPTH) {
          throw depthExceeded();
        }
      }

      const [row] = await tx
        .update(maintenanceCategories)
        .set({
          ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
          ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.defaultPriority !== undefined
            ? { defaultPriority: input.defaultPriority }
            : {}),
          ...(input.sort !== undefined ? { sort: input.sort } : {}),
          ...(input.isDisabled !== undefined ? { isDisabled: input.isDisabled } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(maintenanceCategories.tenantId, scope.tenantId),
            eq(maintenanceCategories.id, categoryId),
            isNull(maintenanceCategories.deletedAt),
          ),
        )
        .returning();

      if (!row) throw notFound('التصنيف غير موجود.');

      // The response carries the effective flag as if the tree had been re-read,
      // so a client that only has this one node can still render it correctly.
      const effective = row.isDisabled || isAncestorDisabled(row.parentId, rows);
      return toNode(row, effective, []);
    });
  }
}

// -----------------------------------------------------------------------------
// Tree helpers
// -----------------------------------------------------------------------------

/** Serialises every tree edit for one tenant; held until the transaction ends. */
async function lockCategoryTree(tx: Transaction, tenantId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`fixflow.category_tree:${tenantId}`}))`,
  );
}

async function loadRows(tx: Transaction, tenantId: string): Promise<CategoryRow[]> {
  return tx
    .select()
    .from(maintenanceCategories)
    .where(
      and(eq(maintenanceCategories.tenantId, tenantId), isNull(maintenanceCategories.deletedAt)),
    )
    .orderBy(asc(maintenanceCategories.sort), asc(maintenanceCategories.nameEn));
}

/**
 * Builds the nested response.
 *
 * `effectiveDisabled` is computed top-down (a node is unavailable if it or any
 * ancestor is disabled) and the subtree of an unavailable node is dropped entirely
 * when the caller did not ask for disabled branches — a hidden parent with visible
 * children would render as orphans at the root, which is how a picker starts
 * offering "Gas leak" with no idea where it came from.
 */
function buildTree(rows: CategoryRow[], includeDisabled: boolean): CategoryNode[] {
  const byParent = new Map<string | null, CategoryRow[]>();
  for (const row of rows) {
    const key = row.parentId ?? null;
    const bucket = byParent.get(key);
    if (bucket === undefined) byParent.set(key, [row]);
    else bucket.push(row);
  }

  const build = (parentId: string | null, ancestorDisabled: boolean): CategoryNode[] => {
    const bucket = byParent.get(parentId) ?? [];
    const nodes: CategoryNode[] = [];

    for (const row of bucket) {
      const effective = ancestorDisabled || row.isDisabled;
      if (!includeDisabled && effective) continue;

      nodes.push(toNode(row, effective, build(row.id, effective)));
    }

    return nodes.sort(compareNodes);
  };

  return build(null, false);
}

function compareNodes(a: CategoryNode, b: CategoryNode): number {
  if (a.sort !== b.sort) return a.sort - b.sort;
  return a.nameEn.localeCompare(b.nameEn);
}

function toNode(
  row: CategoryRow,
  effectiveDisabled: boolean,
  children: CategoryNode[],
): CategoryNode {
  return {
    id: row.id,
    parentId: row.parentId,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    defaultPriority: row.defaultPriority as CategoryPriority,
    sort: row.sort,
    isDisabled: row.isDisabled,
    effectiveDisabled,
    children,
  };
}

/** 1 for a root, 2 for its child, 3 for a grandchild. */
function depthOf(id: string, rows: CategoryRow[]): number {
  let depth = 0;
  let current: string | null = id;

  while (current !== null) {
    depth += 1;
    if (depth > MAX_DEPTH + 1) break; // A cycle should be impossible; stop anyway.
    const row = rows.find((candidate) => candidate.id === current);
    current = row?.parentId ?? null;
  }

  return depth;
}

/** How many levels exist below this node (0 for a leaf). */
function heightOf(id: string, rows: CategoryRow[]): number {
  const children = rows.filter((row) => row.parentId === id);
  if (children.length === 0) return 0;

  return 1 + Math.max(...children.map((child) => heightOf(child.id, rows)));
}

function descendantsOf(id: string, rows: CategoryRow[]): Set<string> {
  const found = new Set<string>();
  const queue = [id];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const row of rows) {
      if (row.parentId === current && !found.has(row.id)) {
        found.add(row.id);
        queue.push(row.id);
      }
    }
  }

  return found;
}

function isAncestorDisabled(parentId: string | null, rows: CategoryRow[]): boolean {
  let current = parentId;

  while (current !== null) {
    const row = rows.find((candidate) => candidate.id === current);
    if (row === undefined) return false;
    if (row.isDisabled) return true;
    current = row.parentId;
  }

  return false;
}

function depthExceeded(): AppError {
  return new AppError('DEPTH_EXCEEDED', 400, `التصنيفات تُعمَّق ${MAX_DEPTH} مستويات كحد أقصى.`, [
    { path: 'parentId', message: `categories are limited to ${MAX_DEPTH} levels` },
  ]);
}
