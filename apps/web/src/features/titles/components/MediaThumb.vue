<script setup lang="ts">
import {
  mdiLinkVariant,
  mdiPlayCircleOutline,
  mdiTextBoxOutline,
} from '@mdi/js';
import { MediaSourceType } from '@watchlist/shared';
import { computed, ref, watch } from 'vue';

/** `width` en pixels, ou une largeur CSS (« 100% » pour les grandes cartes). */
const props = defineProps<{
  src: string | null;
  width: number | string;
  /** Icône sans image : texte pour un titre libre, lien pour un simple lien. */
  source?: MediaSourceType;
}>();
const icon = computed(() =>
  props.source === MediaSourceType.MANUAL
    ? mdiTextBoxOutline
    : props.source === MediaSourceType.LINK
      ? mdiLinkVariant
      : mdiPlayCircleOutline,
);
/** Image d'un site qui ne répond plus : on retombe sur l'icône. */
const broken = ref(false);
watch(
  () => props.src,
  () => (broken.value = false),
);
</script>

<template>
  <!-- Hotlink de l'image (décision D6), sans envoyer l'adresse de la page. -->
  <div
    class="thumb rounded-lg"
    :style="{ width: typeof width === 'number' ? `${width}px` : width }"
  >
    <img
      v-if="src && !broken"
      :src="src"
      alt=""
      loading="lazy"
      referrerpolicy="no-referrer"
      draggable="false"
      class="thumb-img"
      @error="broken = true"
    />
    <v-icon v-else :icon="icon" class="thumb-icon" />
  </div>
</template>

<style scoped>
.thumb {
  position: relative;
  flex-shrink: 0;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: rgb(var(--v-theme-surface-variant));
}
.thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.thumb-icon {
  position: absolute;
  inset: 0;
  margin: auto;
  opacity: 0.6;
}
</style>
