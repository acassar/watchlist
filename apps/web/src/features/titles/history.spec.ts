import { media, titleOf } from '@/test/titles';
import {
  HistoryFilter,
  filterHistory,
  isNotForMe,
  parseHistoryFilter,
} from './history';

const notForMe = titleOf(media(1), {
  id: 'n',
  mine: 'NOT_INTERESTED',
  view: 'HIDDEN',
});
const archivedNotForMe = titleOf(media(2), {
  id: 'na',
  mine: 'NOT_INTERESTED',
  theirs: 'NOT_INTERESTED',
  view: 'ARCHIVED',
});
const aloneWatched = titleOf(media(3), {
  id: 'w',
  view: 'HIDDEN',
  myWatchedAloneAt: '2026-11-20T21:00:00.000Z',
});
// Écarté puis vu quand même avec le groupe : compte comme vu.
const togetherWatched = titleOf(media(4), {
  id: 't',
  mine: 'NOT_INTERESTED',
  view: 'ARCHIVED',
  watchedTogetherAt: '2026-11-21T21:00:00.000Z',
});
const all = [notForMe, archivedNotForMe, aloneWatched, togetherWatched];

describe('filtres de l’historique', () => {
  it('« Pas pour moi » : écarté sans avoir été vu, archivé ou non', () => {
    expect(all.filter(isNotForMe).map((t) => t.id)).toEqual(['n', 'na']);
  });

  it('chaque filtre garde l’ordre, « Tout » garde tout', () => {
    const ids = (f: HistoryFilter) => filterHistory(all, f).map((t) => t.id);
    expect(ids(HistoryFilter.ALL)).toEqual(['n', 'na', 'w', 't']);
    expect(ids(HistoryFilter.NOT_INTERESTED)).toEqual(['n', 'na']);
    expect(ids(HistoryFilter.WATCHED)).toEqual(['w', 't']);
  });

  it('un filtre inconnu dans l’URL revient à « Tout »', () => {
    expect(parseHistoryFilter('not-interested')).toBe('not-interested');
    expect(parseHistoryFilter('nimporte')).toBe('all');
    expect(parseHistoryFilter(['watched'])).toBe('all');
    expect(parseHistoryFilter(undefined)).toBe('all');
  });
});
