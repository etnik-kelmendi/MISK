import type { Category, IconName } from '../api/types';

/** Garden trades measure in square metres; other trades in how big the job is. */
export function sizeGroup(category: Pick<Category, 'icon'>): 'garden' | 'job' {
  return category.icon === 'leaf' || category.icon === 'sun' ? 'garden' : 'job';
}

export type SizeGuideGroup = 'garden' | 'home' | 'job';

/** What the sizes of a one-off booking measure: gardens by the plot, cleaning by the home, other trades by the job. */
export function bookingSizeGroup(icon: IconName): SizeGuideGroup {
  if (sizeGroup({ icon }) === 'garden') return 'garden';
  return icon === 'sparkle' ? 'home' : 'job';
}
