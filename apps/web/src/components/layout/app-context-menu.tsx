import { LogOut } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import { navItemsFor } from './nav-items';

import type { KeyboardEvent } from 'react';

import { useSessionState } from '@/features/auth/session-context';
import { useLogout, useMembership } from '@/features/auth/use-session';

/** Distance from the viewport edge, so the menu never touches it. */
const EDGE = 8;

interface MenuPosition {
  x: number;
  y: number;
}

/**
 * Whether the native context menu is the right answer here.
 *
 * Right-clicking inside a text field is how people paste, and right-clicking a
 * selection is how they copy. Replacing those menus would break real work to show
 * a navigation shortcut, so those two cases keep the browser's menu.
 */
function keepsNativeMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest('input, textarea, select, [contenteditable="true"]') !== null) return true;
  return (window.getSelection()?.toString() ?? '') !== '';
}

/**
 * The signed-in quick-navigation menu (owner request, 2026-12-05).
 *
 * Right-click anywhere in the product and the destinations a member can open are
 * one gesture away — the same list the sidebar renders, filtered by the roles the
 * membership actually holds, plus the way out. It is mounted by the root layout,
 * so it also works on the landing page and the authentication screens while a
 * session exists; a visitor never sees it.
 *
 * Rendered in a portal at the pointer, clamped to the viewport, with the keyboard
 * contract a menu is expected to have: arrows move, Home/End jump, Escape closes
 * and focus returns to where it was, Tab dismisses. Right-click again and the menu
 * moves rather than stacking.
 */
export function AppContextMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSessionState();
  const authenticated = session.status === 'authenticated';
  const membership = useMembership(authenticated);
  const logout = useLogout();

  const [position, setPosition] = useState<MenuPosition | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);

  const items = navItemsFor((membership.data?.roles ?? []).map((role) => role.systemKey ?? ''));

  function close(): void {
    setPosition(null);
    const target = returnFocusTo.current;
    returnFocusTo.current = null;
    if (target !== null && target.isConnected) target.focus();
  }

  function openAt(event: MouseEvent): void {
    if (keepsNativeMenu(event.target)) return;

    event.preventDefault();
    returnFocusTo.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPosition({ x: event.clientX, y: event.clientY });
  }

  // Open on right-click. The menu is dismissed by an explicit gesture later —
  // **not** by scrolling: see the note on the listener set below.
  useEffect(() => {
    if (!authenticated) {
      setPosition(null);
      return;
    }

    const onContextMenu = (event: MouseEvent) => {
      openAt(event);
    };

    /**
     * A resize is the one ambient dismissal kept: the menu is positioned in
     * viewport coordinates, and shrinking the window can leave it hanging off the
     * edge. It is also not something a person does by accident while reaching for
     * a destination.
     */
    const onResize = () => {
      setPosition(null);
    };

    /**
     * **No `scroll` listener, deliberately.**
     *
     * The list is taller than the panel on a short screen (thirteen destinations),
     * so it scrolls internally. A document-level capture listener saw those scroll
     * events as "the page moved" and closed the menu before the hidden items could
     * be reached — dragging its scrollbar or using the middle-button autoscroll
     * both ended the menu (reported 2026-12-05). The menu now stays where it was
     * opened until a click / Escape / Tab / navigation says otherwise.
     */
    document.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', onResize);
    };
    // `openAt` only reads refs and state setters; the session flag is the trigger.
  }, [authenticated]);

  // A route change is a dismissal: the menu must not outlive the page it opened on.
  useEffect(() => {
    setPosition(null);
  }, [location.pathname]);

  // A click anywhere outside the menu closes it — left, right, or middle. A
  // right-click outside also re-opens it at the new pointer position (the global
  // `contextmenu` handler above), which is how a context menu is expected to move.
  useEffect(() => {
    if (position === null) return;

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setPosition(null);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [position]);

  // Clamp after the first paint, when the real size is known.
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (element === null || position === null) return;

    const rect = element.getBoundingClientRect();
    const x = Math.max(EDGE, Math.min(position.x, window.innerWidth - rect.width - EDGE));
    const y = Math.max(EDGE, Math.min(position.y, window.innerHeight - rect.height - EDGE));

    if (x !== position.x || y !== position.y) setPosition({ x, y });
  }, [position]);

  // Focus the first destination, so the menu is usable without a mouse.
  useEffect(() => {
    if (position === null) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [position]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Tab') {
      // Tab leaves a menu; letting it walk into the page behind is the trap.
      setPosition(null);
      return;
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    const entries = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (entries.length === 0) return;

    event.preventDefault();
    const current = entries.indexOf(document.activeElement as HTMLElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? entries.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % entries.length
            : (current - 1 + entries.length) % entries.length;

    entries[nextIndex]?.focus();
  }

  function go(to: string): void {
    close();
    void navigate(to);
  }

  if (!authenticated || position === null) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('nav.menu')}
      style={{ left: position.x, top: position.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
      className="fixed z-[60] max-h-[min(70vh,30rem)] w-64 overflow-y-auto overscroll-contain rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 shadow-[0_30px_80px_-30px_rgb(0_0_0/0.85)] backdrop-blur-sm"
    >
      <div className="px-2.5 pt-1.5 pb-2">
        <p className="truncate text-sm font-semibold text-[var(--color-ink)]">
          {session.user.name}
        </p>
        <p className="truncate text-[11px] text-[var(--color-ink-muted)]">
          {membership.data?.organization.name ?? session.user.email}
        </p>
      </div>

      <p className="px-2.5 pb-1 text-[10px] font-medium text-[var(--color-ink-subtle)]">
        {t('nav.quickNav')}
      </p>

      <div role="none" className="flex flex-col">
        {items.map((item) => (
          <button
            key={item.to}
            type="button"
            role="menuitem"
            onClick={() => {
              go(item.to);
            }}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-start text-sm text-[var(--color-ink-muted)] transition-colors hover:bg-[var(--color-primary-soft)] hover:text-[var(--color-ink)] focus-visible:bg-[var(--color-primary-soft)] focus-visible:text-[var(--color-ink)]"
          >
            <item.icon aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">{t(item.labelKey)}</span>
          </button>
        ))}
      </div>

      <div role="none" className="mt-1 border-t border-[var(--color-border)] pt-1">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            close();
            void logout.mutate();
          }}
          className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-start text-sm text-[var(--color-ink-muted)] transition-colors hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)] focus-visible:bg-[var(--color-danger)]/10 focus-visible:text-[var(--color-danger)]"
        >
          <LogOut aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{t('auth.signOut')}</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
