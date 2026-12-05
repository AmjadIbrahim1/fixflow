import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { beforeEach, describe, expect, it } from 'vitest';

import { ThemeToggle } from './theme-toggle';

import { resources } from '@/i18n';
import { THEME_STORAGE_KEY } from '@/lib/theme';
import { useThemeStore } from '@/stores/theme-store';

/**
 * Theme behaviour at the component boundary (P12-T3).
 *
 * `theme-store.test.ts` proves what is stored; this proves the thing a user
 * actually touches — one button that cycles light → dark → system, paints the
 * `<html>` element the whole stylesheet keys off, and states the current theme to
 * a screen reader.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function renderToggle() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeToggle />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.style.colorScheme = '';
  useThemeStore.setState({ preference: 'light', resolved: 'light' });
});

describe('ThemeToggle', () => {
  it('names the current theme and hints the next one', async () => {
    await i18n.changeLanguage('en');
    renderToggle();

    const toggle = screen.getByRole('button', { name: 'Light' });

    // The label is a state, the title is the action; swapping them makes the
    // button read as a status rather than something pressable.
    expect(toggle).toHaveAttribute('title', 'Dark');
  });

  it('cycles light → dark → system and paints each step', async () => {
    const user = userEvent.setup();
    await i18n.changeLanguage('en');
    renderToggle();

    await user.click(screen.getByRole('button', { name: 'Light' }));

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Dark' }));

    // "System" with no OS preference (the setup stub) resolves to light, and the
    // stored value is the choice itself, so the next load can keep following it.
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');

    await user.click(screen.getByRole('button', { name: 'System' }));

    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('title', 'Dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('speaks the chosen language', async () => {
    await i18n.changeLanguage('ar');

    try {
      renderToggle();

      expect(screen.getByRole('button', { name: 'فاتح' })).toHaveAttribute('title', 'داكن');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
