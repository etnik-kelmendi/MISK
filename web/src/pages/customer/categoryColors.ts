import type { IconName } from '../../api/types';

/**
 * Tile colours per category icon, from the product demo. They are CSS variables (set in index.css for light and dark
 * mode, D175), so every tile, icon and banner follows the theme without changes where it is used.
 */
export const CATEGORY_COLORS: Record<IconName, { bg: string; fg: string }> = {
  leaf: { bg: 'var(--cat-leaf-bg)', fg: 'var(--cat-leaf-fg)' },
  hammer: { bg: 'var(--cat-hammer-bg)', fg: 'var(--cat-hammer-fg)' },
  drop: { bg: 'var(--cat-drop-bg)', fg: 'var(--cat-drop-fg)' },
  bolt: { bg: 'var(--cat-bolt-bg)', fg: 'var(--cat-bolt-fg)' },
  sparkle: { bg: 'var(--cat-sparkle-bg)', fg: 'var(--cat-sparkle-fg)' },
  brush: { bg: 'var(--cat-brush-bg)', fg: 'var(--cat-brush-fg)' },
  wrench: { bg: 'var(--cat-drop-bg)', fg: 'var(--cat-drop-fg)' },
  sun: { bg: 'var(--cat-hammer-bg)', fg: 'var(--cat-hammer-fg)' },
};
