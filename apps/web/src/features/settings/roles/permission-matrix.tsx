import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { PermissionPosition } from './roles-api';

/**
 * The allow / deny / unset matrix (P10-T1).
 *
 * Three positions, not a checkbox, because the model has three states and only one
 * of them is "yes". `unset` is not a column in `role_permissions` — it is the
 * absence of a row, and it means "this role says nothing about this permission",
 * which is what lets a member's other roles decide. A two-state switch would make
 * every untouched row a silent deny the moment someone saves.
 *
 * One `<select>` per permission rather than two toggles: a native select is
 * keyboard- and screen-reader-native, and 19 permissions × 3 controls as radio
 * groups would make Tab order a maze.
 */
const POSITIONS: readonly PermissionPosition[] = ['inherit', 'allow', 'deny'];

export interface PermissionMatrixProps {
  /** Every permission the product implements, in catalogue order. */
  catalog: readonly string[];
  value: Readonly<Record<string, PermissionPosition>>;
  onChange: (permission: string, position: PermissionPosition) => void;
}

/** One matrix row: the capability, and where it stands. */
function PermissionRow({
  permission,
  position,
  onChange,
}: {
  permission: string;
  position: PermissionPosition;
  onChange: (permission: string, position: PermissionPosition) => void;
}) {
  const { t } = useTranslation();
  const id = useId();

  return (
    <tr className="border-t border-[var(--color-border)]">
      <th scope="row" className="py-1.5 pe-3 text-start font-normal">
        <label htmlFor={id} className="text-sm text-[var(--color-ink)]" dir="auto">
          {t(`roles.permission.${permission}`)}
        </label>
      </th>
      <td className="py-1.5">
        <select
          id={id}
          value={position}
          onChange={(event) => onChange(permission, event.target.value as PermissionPosition)}
          className="h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2 text-sm text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus)]"
        >
          {POSITIONS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {t(`roles.effect.${candidate}`)}
            </option>
          ))}
        </select>
      </td>
    </tr>
  );
}

export function PermissionMatrix({ catalog, value, onChange }: PermissionMatrixProps) {
  const { t } = useTranslation();

  /**
   * Grouped by the permission's domain (`request`, `workorder`, …), in catalogue
   * order. Nineteen flat rows is a wall; twelve short groups is a document an
   * administrator can read.
   */
  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const permission of catalog) {
      const group = permission.split('.')[0] ?? permission;
      const permissions = map.get(group) ?? [];
      permissions.push(permission);
      map.set(group, permissions);
    }
    return [...map.entries()];
  }, [catalog]);

  return (
    <div className="max-h-80 overflow-y-auto rounded-md border border-[var(--color-border)]">
      <table className="w-full">
        <caption className="sr-only">{t('roles.matrix')}</caption>
        {groups.map(([group, permissions]) => (
          <tbody key={group}>
            <tr>
              <th
                scope="colgroup"
                colSpan={2}
                className="bg-[var(--color-surface-raised)] px-3 py-1.5 text-start text-xs font-semibold tracking-wide text-[var(--color-ink-muted)] uppercase"
              >
                {t(`roles.group.${group}`)}
              </th>
            </tr>
            {permissions.map((permission) => (
              <PermissionRow
                key={permission}
                permission={permission}
                position={value[permission] ?? 'inherit'}
                onChange={onChange}
              />
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
