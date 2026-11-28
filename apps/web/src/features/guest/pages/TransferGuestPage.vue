<script setup lang="ts">
import {
  GROUP_MAX_ACTIVE_TITLES,
  type GuestTransferPreview,
} from '@watchlist/shared';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import AuthLayout from '@/features/auth/components/AuthLayout.vue';
import { apiErrorMessage } from '@/features/auth/validation';
import { useGroupsStore } from '@/features/groups/store';
import MediaThumb from '@/features/titles/components/MediaThumb.vue';
import { guestApi } from '../api';
import { guestTransfer } from '../storage';

/**
 * Après s'être connecté à un compte existant depuis un compte invité : on
 * choisit les titres de la liste d'invité à garder, puis elle est détruite.
 */
const router = useRouter();
const groups = useGroupsStore();

const ticket = guestTransfer.get();
const preview = ref<GuestTransferPreview | null>(null);
const selected = ref<string[]>([]);
const groupId = ref<string | null>(null);
const loading = ref(true);
const saving = ref<'keep' | 'drop' | null>(null);
const error = ref<string | null>(null);

const count = computed(() => selected.value.length);
const allSelected = computed(
  () =>
    !!preview.value &&
    preview.value.titles.length > 0 &&
    count.value === preview.value.titles.length,
);

/** Titre déjà dans le groupe choisi : il y sera sauté (pas de doublon). */
function alreadyThere(title: GuestTransferPreview['titles'][number]) {
  return groupId.value !== null && title.alreadyIn.includes(groupId.value);
}
// Place en cours dans le groupe choisi (une liste perso créée part de zéro).
const room = computed(() => {
  const target = preview.value?.groups.find((g) => g.id === groupId.value);
  return GROUP_MAX_ACTIVE_TITLES - (target?.activeTitleCount ?? 0);
});
const overBy = computed(() => {
  const added =
    preview.value?.titles.filter(
      (t) => selected.value.includes(t.id) && !alreadyThere(t),
    ).length ?? 0;
  return Math.max(0, added - Math.max(0, room.value));
});

function toggleAll() {
  selected.value = allSelected.value
    ? []
    : (preview.value?.titles.map((t) => t.id) ?? []);
}

async function done(targetGroupId: string | null) {
  guestTransfer.clear();
  await groups.load().catch(() => undefined);
  if (targetGroupId) groups.select(targetGroupId);
  await router.replace('/');
}

async function submit(keep: boolean) {
  if (!ticket) return;
  saving.value = keep ? 'keep' : 'drop';
  error.value = null;
  try {
    await guestApi.transfer({
      ticket,
      groupId: groupId.value,
      titleIds: keep ? selected.value : [],
    });
    await done(keep ? groupId.value : null);
  } catch (e) {
    error.value = apiErrorMessage(e);
  } finally {
    saving.value = null;
  }
}

onMounted(async () => {
  if (!ticket) {
    await router.replace('/');
    return;
  }
  try {
    const result = await guestApi.previewTransfer(ticket);
    // Liste d'invité vide : rien à choisir, on la supprime sans rien demander.
    if (result.titles.length === 0) {
      await guestApi.transfer({ ticket, groupId: null, titleIds: [] });
      await done(null);
      return;
    }
    preview.value = result;
    selected.value = result.titles.map((t) => t.id);
    groupId.value =
      result.groups.find((g) => g.id === groups.activeGroup?.id)?.id ??
      result.groups[0]?.id ??
      null;
  } catch (e) {
    // Ticket expiré ou invité déjà supprimé : on n'y reviendra plus.
    guestTransfer.clear();
    error.value = apiErrorMessage(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <AuthLayout
    :title="$t('guestTransfer.title')"
    :subtitle="$t('guestTransfer.subtitle')"
  >
    <div v-if="loading" class="text-center py-4">
      <v-progress-circular indeterminate color="primary" />
    </div>

    <template v-else-if="preview">
      <v-alert
        type="warning"
        variant="tonal"
        class="mb-4"
        :text="$t('guestTransfer.warning')"
        data-test="transfer-warning"
      />

      <v-select
        v-if="preview.groups.length > 1"
        v-model="groupId"
        :items="preview.groups"
        item-title="name"
        item-value="id"
        :label="$t('guestTransfer.group')"
        variant="outlined"
        class="mb-2"
        data-test="transfer-group"
      />
      <p
        v-else-if="preview.groups.length === 1"
        class="text-body-medium text-medium-emphasis mb-3"
      >
        {{ $t('guestTransfer.into', { name: preview.groups[0]!.name }) }}
      </p>
      <p v-else class="text-body-medium text-medium-emphasis mb-3">
        {{ $t('guestTransfer.newList') }}
      </p>

      <div class="d-flex align-center mb-1">
        <span class="text-title-small flex-grow-1">
          {{
            $t('guestTransfer.selected', {
              count,
              total: preview.titles.length,
            })
          }}
        </span>
        <v-btn variant="text" size="small" class="text-none" @click="toggleAll">
          {{ allSelected ? $t('guestTransfer.none') : $t('guestTransfer.all') }}
        </v-btn>
      </div>
      <v-list
        bg-color="transparent"
        class="titles pa-0 mb-4"
        density="compact"
        data-test="transfer-titles"
      >
        <v-list-item
          v-for="title in preview.titles"
          :key="title.id"
          class="px-0"
          @click="
            selected = selected.includes(title.id)
              ? selected.filter((id) => id !== title.id)
              : [...selected, title.id]
          "
        >
          <template #prepend>
            <v-checkbox-btn
              :model-value="selected.includes(title.id)"
              :aria-label="title.title"
              class="mr-1"
              tabindex="-1"
            />
            <MediaThumb :src="title.thumbnailUrl" :width="64" class="mr-3" />
          </template>
          <v-list-item-title class="text-wrap">
            {{ title.unavailable ? $t('titles.unavailable') : title.title }}
          </v-list-item-title>
          <v-list-item-subtitle v-if="alreadyThere(title)">
            {{ $t('guestTransfer.alreadyThere') }}
          </v-list-item-subtitle>
          <v-list-item-subtitle v-else-if="title.author">
            {{ title.author }}
          </v-list-item-subtitle>
        </v-list-item>
      </v-list>

      <v-alert
        v-if="overBy > 0"
        type="info"
        variant="tonal"
        class="mb-4"
        :text="
          $t('guestTransfer.tooMany', {
            room: Math.max(0, room),
            max: GROUP_MAX_ACTIVE_TITLES,
            n: overBy,
          })
        "
        data-test="transfer-too-many"
      />
      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        class="mb-4"
        :text="error"
      />

      <v-btn
        color="primary"
        size="large"
        rounded="pill"
        block
        class="mb-2"
        :disabled="count === 0 || overBy > 0 || saving === 'drop'"
        :loading="saving === 'keep'"
        data-test="transfer-keep"
        @click="submit(true)"
      >
        {{ $t('guestTransfer.keep', count) }}
      </v-btn>
      <v-btn
        variant="text"
        color="error"
        rounded="pill"
        block
        :disabled="saving === 'keep'"
        :loading="saving === 'drop'"
        data-test="transfer-drop"
        @click="submit(false)"
      >
        {{ $t('guestTransfer.drop') }}
      </v-btn>
    </template>

    <template v-else>
      <v-alert
        type="info"
        variant="tonal"
        class="mb-4"
        :text="error ?? ''"
        data-test="transfer-error"
      />
      <v-btn color="primary" rounded="pill" block to="/">
        {{ $t('groups.join.back') }}
      </v-btn>
    </template>
  </AuthLayout>
</template>

<style scoped>
.titles {
  max-height: 50vh;
  overflow-y: auto;
}
</style>
