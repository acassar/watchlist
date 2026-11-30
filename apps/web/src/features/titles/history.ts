import { WatchStatus, type GroupTitle } from '@watchlist/shared';

/** Filtres de la page « Déjà vus et écartés » (paramètre d'URL `filter`). */
export const HistoryFilter = {
  ALL: 'all',
  WATCHED: 'watched',
  NOT_INTERESTED: 'not-interested',
} as const;
export type HistoryFilter = (typeof HistoryFilter)[keyof typeof HistoryFilter];

const FILTERS: readonly string[] = Object.values(HistoryFilter);

/** Lit le filtre de l'URL ; tout le reste revient à « Tout ». */
export function parseHistoryFilter(value: unknown): HistoryFilter {
  return typeof value === 'string' && FILTERS.includes(value)
    ? (value as HistoryFilter)
    : HistoryFilter.ALL;
}

/**
 * « Pas pour moi » : j'ai écarté le titre sans l'avoir vu (ni seul, ni
 * ensemble). Vrai aussi pour un titre archivé pour tout le groupe.
 */
export function isNotForMe(title: GroupTitle): boolean {
  return (
    title.myStatus === WatchStatus.NOT_INTERESTED &&
    !title.myWatchedAloneAt &&
    !title.watchedTogetherAt
  );
}

export function filterHistory(
  titles: readonly GroupTitle[],
  filter: HistoryFilter,
): GroupTitle[] {
  if (filter === HistoryFilter.NOT_INTERESTED) return titles.filter(isNotForMe);
  if (filter === HistoryFilter.WATCHED)
    return titles.filter((t) => !isNotForMe(t));
  return [...titles];
}
