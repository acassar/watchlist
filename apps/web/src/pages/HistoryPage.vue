<script setup lang="ts">
import { mdiArrowLeft } from '@mdi/js';
import type { GroupTitle } from '@watchlist/shared';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { useGroupsStore } from '@/features/groups/store';
import NoticeSnackbar from '@/features/titles/components/NoticeSnackbar.vue';
import StatusSheet from '@/features/titles/components/StatusSheet.vue';
import TitleActions from '@/features/titles/components/TitleActions.vue';
import TitleRow from '@/features/titles/components/TitleRow.vue';
import {
  HistoryFilter,
  filterHistory,
  isNotForMe,
  parseHistoryFilter,
} from '@/features/titles/history';
import { useTitlesStore } from '@/features/titles/store';
import { useTitleActions } from '@/features/titles/useTitleActions';

const { t, d } = useI18n();
const groups = useGroupsStore();
const titles = useTitlesStore();
const { notice, editing, watchedAlone, watchedTogether, setStatus } =
  useTitleActions();
const route = useRoute();
const router = useRouter();

/** Filtre dans l'URL : un lien peut ouvrir directement « Pas pour moi ». */
const filter = computed<HistoryFilter>({
  get: () => parseHistoryFilter(route.query.filter),
  set: (value) =>
    router.replace({
      query: value === HistoryFilter.ALL ? {} : { filter: value },
    }),
});
const filters = [
  { value: HistoryFilter.ALL, label: 'history.filters.all' },
  { value: HistoryFilter.WATCHED, label: 'history.filters.watched' },
  {
    value: HistoryFilter.NOT_INTERESTED,
    label: 'history.filters.notInterested',
  },
] as const;
const shown = computed(() => filterHistory(titles.history, filter.value));

watch(
  () => groups.activeGroup?.id,
  (groupId) => {
    if (!groupId) return;
    titles.loadHistory(groupId).catch(() => undefined);
    // Pour la pastille de « Mon avis » et une annulation qui y ramène un titre.
    titles.load(groupId).catch(() => undefined);
  },
  { immediate: true },
);

/** Pourquoi le titre est sorti de mes listes. */
function reason(title: GroupTitle): string {
  if (title.watchedTogetherAt) {
    return t('history.together', {
      date: d(new Date(title.watchedTogetherAt), 'short'),
    });
  }
  if (title.myWatchedAloneAt) {
    return t('history.alone', {
      date: d(new Date(title.myWatchedAloneAt), 'short'),
    });
  }
  if (isNotForMe(title)) return t('history.notInterested');
  return t('history.archived');
}
</script>

<template>
  <v-container class="pa-4">
    <div class="d-flex align-center ga-1 mb-3">
      <v-btn
        :to="{ name: 'alone' }"
        :icon="mdiArrowLeft"
        variant="text"
        :aria-label="$t('common.back')"
      />
      <h1 class="font-display text-headline-small">
        {{ $t('history.title') }}
      </h1>
    </div>

    <v-chip-group
      v-model="filter"
      mandatory
      selected-class="text-primary"
      class="mb-2"
      data-test="history-filters"
    >
      <v-chip
        v-for="f in filters"
        :key="f.value"
        :value="f.value"
        filter
        variant="outlined"
        :data-test="`history-filter-${f.value}`"
      >
        {{ $t(f.label) }}
      </v-chip>
    </v-chip-group>
    <p
      v-if="filter === HistoryFilter.NOT_INTERESTED && shown.length"
      class="text-body-small text-medium-emphasis mb-2"
      data-test="not-interested-hint"
    >
      {{ $t('history.notInterestedHint') }}
    </p>

    <v-alert
      v-if="titles.historyStatus === 'error'"
      type="error"
      variant="tonal"
      :text="$t('titles.loadError')"
    />
    <div v-else-if="shown.length" data-test="history">
      <TitleRow
        v-for="title in shown"
        :key="title.id"
        :title="title"
        @edit="editing = $event"
      >
        <template #info>
          <span class="text-body-small text-primary" data-test="reason">{{
            reason(title)
          }}</span>
        </template>
        <template #actions>
          <TitleActions
            :title="title"
            history
            @watched-alone="(w) => watchedAlone(title, w)"
            @watched-together="(w) => watchedTogether(title, w)"
            @edit="editing = title"
          />
        </template>
      </TitleRow>
    </div>
    <p
      v-else-if="titles.historyStatus === 'ready'"
      class="text-medium-emphasis"
      data-test="history-empty"
    >
      {{
        $t(
          filter === HistoryFilter.NOT_INTERESTED
            ? 'history.emptyNotInterested'
            : filter === HistoryFilter.WATCHED
              ? 'history.emptyWatched'
              : 'history.empty',
        )
      }}
    </p>

    <StatusSheet v-model="editing" @pick="setStatus" />
    <NoticeSnackbar v-model="notice" />
  </v-container>
</template>
