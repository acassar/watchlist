<script setup lang="ts">
import { mdiContentPaste } from '@mdi/js';
import {
  findFirstUrl,
  formatDuration,
  GROUP_MAX_ACTIVE_TITLES,
  MediaSourceType,
  mediaUrlSchema,
  TITLE_MAX_LENGTH,
  titleTextSchema,
  WatchStatus,
  type MediaInfo,
} from '@watchlist/shared';
import type { GroupSummary } from '@watchlist/shared';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { apiErrorMessage } from '@/features/auth/validation';
import { useGroupsStore } from '@/features/groups/store';
import { titlesApi } from '../api';
import { useTitlesStore } from '../store';
import ActiveTitlesCounter from './ActiveTitlesCounter.vue';
import MediaThumb from './MediaThumb.vue';
import StatusPicker from './StatusPicker.vue';

/**
 * Formulaire d'ajout d'un titre dans un groupe : un lien (collé ou partagé)
 * avec son aperçu, ou un simple titre tapé, puis mon avis. Pour un lien vers
 * un site quelconque, le titre lu sur la page est proposé et modifiable.
 * Utilisé par le panneau « + » et par la page d'ajout (partage Android,
 * iOS). Un nouveau montage = un formulaire vierge.
 */
const props = defineProps<{
  group: GroupSummary;
  /** Lien reçu d'un partage : l'aperçu se charge tout de suite. */
  initialLink?: string | null;
}>();
const emit = defineEmits<{ added: [groupName: string]; cancel: [] }>();
const { t } = useI18n();
const titles = useTitlesStore();
const groups = useGroupsStore();

/** Titres en cours, à jour (le résumé reçu en prop peut dater). */
const activeCount = computed(
  () =>
    groups.groups.find((g) => g.id === props.group.id)?.activeTitleCount ??
    props.group.activeTitleCount,
);
/** Liste pleine : on le dit tout de suite, sans aperçu (ni appel à YouTube). */
const full = computed(() => activeCount.value >= GROUP_MAX_ACTIVE_TITLES);

const link = ref(props.initialLink ?? '');
/** Aperçu d'un lien, lu par l'API. */
const linkPreview = ref<MediaInfo | null>(null);
/** Titre modifiable d'un simple lien (prérempli avec celui de la page). */
const customTitle = ref('');
/** Texte sans lien : c'est un titre libre, aperçu immédiat sans appel. */
const freeTitle = computed(() => {
  const text = link.value ?? '';
  if (findFirstUrl(text)) return null;
  const parsed = titleTextSchema.safeParse(text);
  return parsed.success ? parsed.data : null;
});
const preview = computed<MediaInfo | null>(() =>
  freeTitle.value
    ? {
        source: MediaSourceType.MANUAL,
        externalId: '',
        url: null,
        title: freeTitle.value,
        thumbnailUrl: null,
        author: null,
        durationSec: null,
      }
    : linkPreview.value,
);
const isLink = computed(() => preview.value?.source === MediaSourceType.LINK);
const titleTooLong = computed(
  () =>
    (link.value ?? '').trim().length > TITLE_MAX_LENGTH &&
    !findFirstUrl(link.value ?? ''),
);
const canSubmit = computed(
  () =>
    !!preview.value &&
    (!isLink.value || titleTextSchema.safeParse(customTitle.value).success),
);
/** Celui qui ajoute donne son avis tout de suite ; « Sans moi, ok » présélectionné. */
const status = ref<WatchStatus>(WatchStatus.OK_ALONE);
const error = ref<string | null>(null);
const resolving = ref(false);
const adding = ref(false);
const field = ref<{ focus(): void } | null>(null);
/** Lien de l'aperçu affiché ou en cours de chargement. */
let requested: string | null = null;
/** Numéro de la dernière demande : une réponse arrivée en retard est ignorée. */
let sequence = 0;

const canReadClipboard =
  typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
const meta = computed(() => {
  if (!preview.value) return '';
  if (preview.value.source === MediaSourceType.MANUAL) {
    return t('titles.add.freeTitle');
  }
  return [
    preview.value.author,
    preview.value.durationSec !== null
      ? formatDuration(preview.value.durationSec)
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
});

async function resolve() {
  // Un titre tapé n'a pas besoin d'aperçu : il est déjà affiché.
  if (freeTitle.value) return;
  const parsed = mediaUrlSchema.safeParse(link.value);
  if (!parsed.success) {
    linkPreview.value = null;
    error.value = t(
      titleTooLong.value ? 'validation.titleTooLong' : 'titles.add.noLink',
    );
    return;
  }
  const url = parsed.data;
  if (url === requested) return;
  requested = url;
  const mine = ++sequence;
  linkPreview.value = null;
  error.value = null;
  resolving.value = true;
  try {
    const media = await titlesApi.resolve(url);
    if (mine === sequence) {
      linkPreview.value = media;
      customTitle.value = media.title;
    }
  } catch (e) {
    if (mine === sequence) {
      error.value = apiErrorMessage(e);
      requested = null;
    }
  } finally {
    if (mine === sequence) resolving.value = false;
  }
}

onMounted(() => {
  if (link.value && !full.value) resolve();
});

// Lien modifié après l'aperçu : l'aperçu ne correspond plus.
watch(link, (value) => {
  const parsed = mediaUrlSchema.safeParse(value ?? '');
  if (requested && (!parsed.success || parsed.data !== requested)) {
    requested = null;
    sequence++;
    linkPreview.value = null;
    resolving.value = false;
  }
  if (freeTitle.value) error.value = null;
  else if (titleTooLong.value) error.value = t('validation.titleTooLong');
});

/** iOS n'a pas de partage vers une PWA : on lit le presse-papiers sur un appui. */
async function pasteFromClipboard() {
  try {
    link.value = await navigator.clipboard.readText();
  } catch {
    // Refusé ou indisponible : collage à la main dans le champ.
    error.value = t('titles.add.clipboardDenied');
    field.value?.focus();
    return;
  }
  await resolve();
}

/**
 * Collage direct dans le champ : aperçu sans appuyer sur un bouton.
 * L'événement paste part avant que le texte soit inséré (et avant le v-model) :
 * un nextTick (microtâche) passerait trop tôt, on attend la tâche suivante.
 */
async function onPaste() {
  await new Promise((done) => setTimeout(done));
  await resolve();
}

async function submit() {
  const media = preview.value;
  if (!media || !canSubmit.value) return;
  adding.value = true;
  error.value = null;
  try {
    await titles.add(
      props.group.id,
      media.source === MediaSourceType.MANUAL
        ? { title: media.title, status: status.value }
        : media.source === MediaSourceType.LINK
          ? { url: media.url!, title: customTitle.value, status: status.value }
          : { url: media.url!, status: status.value },
    );
    emit('added', props.group.name);
  } catch (e) {
    error.value = apiErrorMessage(e);
  } finally {
    adding.value = false;
  }
}
</script>

<template>
  <div>
    <v-card-text v-if="full" class="pt-4" data-test="active-full">
      <v-alert
        type="warning"
        variant="tonal"
        :title="$t('titles.active.fullTitle')"
        :text="$t('titles.active.fullBody', { max: GROUP_MAX_ACTIVE_TITLES })"
      />
    </v-card-text>
    <v-card-text v-else class="pt-4">
      <div class="d-flex justify-end mb-3">
        <ActiveTitlesCounter :count="activeCount" />
      </div>
      <v-btn
        v-if="canReadClipboard && !initialLink"
        color="primary"
        size="x-large"
        rounded="pill"
        block
        class="mb-4"
        :prepend-icon="mdiContentPaste"
        :loading="resolving"
        data-test="paste"
        @click="pasteFromClipboard"
      >
        {{ $t('titles.add.paste') }}
      </v-btn>

      <v-text-field
        ref="field"
        v-model="link"
        :label="$t('titles.add.link')"
        :placeholder="$t('titles.add.placeholder')"
        variant="outlined"
        autocomplete="off"
        hide-details
        clearable
        class="mb-2"
        data-test="link"
        @paste="onPaste"
        @keydown.enter.prevent="resolve"
      >
        <template v-if="link && !preview && !titleTooLong" #append-inner>
          <v-btn
            variant="text"
            size="small"
            :loading="resolving"
            data-test="preview-btn"
            @click="resolve"
          >
            {{ $t('titles.add.preview') }}
          </v-btn>
        </template>
      </v-text-field>

      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        density="compact"
        class="mt-3"
        :text="error"
        data-test="add-error"
      />

      <p
        v-if="!link && !preview"
        class="text-body-small text-medium-emphasis mt-2"
        data-test="add-hint"
      >
        {{ $t('titles.add.hint') }}
      </p>

      <template v-if="preview">
        <div class="d-flex ga-3 mt-4 mb-5" data-test="preview">
          <MediaThumb
            :src="preview.thumbnailUrl"
            :source="preview.source"
            :width="144"
          />
          <div class="d-flex flex-column overflow-hidden">
            <span v-if="!isLink" class="text-title-medium preview-title">{{
              preview.title
            }}</span>
            <span class="text-body-small text-medium-emphasis">{{ meta }}</span>
          </div>
        </div>

        <v-text-field
          v-if="isLink"
          v-model="customTitle"
          :label="$t('titles.add.titleLabel')"
          :placeholder="$t('titles.add.titlePlaceholder')"
          :hint="preview.title ? undefined : $t('titles.add.titleMissing')"
          :persistent-hint="!preview.title"
          :counter="TITLE_MAX_LENGTH"
          :maxlength="TITLE_MAX_LENGTH"
          variant="outlined"
          autocomplete="off"
          class="mb-3"
          data-test="custom-title"
        />

        <p class="text-title-small mb-2">{{ $t('titles.add.yourStatus') }}</p>
        <StatusPicker v-model="status" :label="$t('titles.add.yourStatus')" />
      </template>
    </v-card-text>

    <v-card-actions class="px-4">
      <v-btn variant="text" data-test="add-cancel" @click="emit('cancel')">
        {{ $t('common.cancel') }}
      </v-btn>
      <v-spacer />
      <v-btn
        v-if="!full"
        color="primary"
        variant="flat"
        rounded="pill"
        :disabled="!canSubmit"
        :loading="adding"
        data-test="add-submit"
        @click="submit"
      >
        {{ $t('titles.add.submit') }}
      </v-btn>
    </v-card-actions>
  </div>
</template>

<style scoped>
.preview-title {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
