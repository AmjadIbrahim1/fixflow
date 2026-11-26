import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ThemePreference } from '@/lib/theme';

import { Button } from '@/components/ui/button';
import { useThemeStore } from '@/stores/theme-store';

const ORDER: ThemePreference[] = ['light', 'dark', 'system'];

const ICON = {
  light: Sun,
  dark: Moon,
  system: Monitor,
} as const;

const LABEL_KEY = {
  light: 'theme.light',
  dark: 'theme.dark',
  system: 'theme.system',
} as const;

/**
 * Cycles light → dark → system.
 *
 * A cycle rather than a dropdown: three states do not justify a menu, and the
 * icon plus its accessible label make the current state readable without
 * opening anything.
 */
export function ThemeToggle() {
  const { t } = useTranslation();
  const preference = useThemeStore((state) => state.preference);
  const setPreference = useThemeStore((state) => state.setPreference);

  const currentIndex = ORDER.indexOf(preference);
  const next = ORDER[(currentIndex + 1) % ORDER.length] ?? 'system';
  const Icon = ICON[preference];

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setPreference(next)}
      // The label states the *current* theme; the title hints the next one.
      aria-label={t(LABEL_KEY[preference])}
      title={t(LABEL_KEY[next])}
    >
      <Icon />
    </Button>
  );
}
