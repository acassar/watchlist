<script setup lang="ts">
import {
  mdiAccount,
  mdiAccountCircleOutline,
  mdiAccountGroup,
  mdiAccountMultiplePlusOutline,
  mdiCogOutline,
  mdiGestureSwipe,
  mdiHelpCircleOutline,
  mdiInformationOutline,
  mdiLogout,
  mdiPlus,
  mdiShieldStarOutline,
} from '@mdi/js';
import { GUEST_INACTIVE_DAYS } from '@watchlist/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/features/auth/store';
import GroupSwitcher from '@/features/groups/components/GroupSwitcher.vue';
import { pendingInvite, pendingShare } from '@/features/groups/storage';
import { useGroupsStore } from '@/features/groups/store';
import { guestTransfer } from '@/features/guest/storage';
import { usePlaylistsStore } from '@/features/playlists/store';
import { syncPush } from '@/features/push/push';
import AddTitleSheet from '@/features/titles/components/AddTitleSheet.vue';
import { useTitlesStore } from '@/features/titles/store';
import { swipeTutorial } from '@/features/titles/tutorial';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const groups = useGroupsStore();
const titles = useTitlesStore();
const playlists = usePlaylistsStore();
const bare = computed(() => route.meta.layout === 'auth');
const adding = ref(false);
const addedTo = ref<string | null>(null);
const addedSnackbar = computed({
  get: () => addedTo.value !== null,
  set: (open: boolean) => {
    if (!open) addedTo.value = null;
  },
});
// Le « + » n'a de sens que sur les listes, une fois un groupe choisi.
const canAdd = computed(
  () =>
    !!groups.activeGroup &&
    ['alone', 'together', 'pending'].includes(String(route.name)),
);

// Mes groupes se chargent dès qu'on est connecté, et repartent de zéro au changement de compte.
watch(
  () => auth.user?.id,
  (userId) => {
    groups.reset();
    titles.reset();
    playlists.reset();
    if (userId) groups.load().catch(() => undefined);
    if (userId) syncPush(userId).catch(() => undefined);
  },
  { immediate: true },
);

// Playlists YouTube des membres : synchro à l'ouverture et au retour sur
// l'app (l'API ne la refait que toutes les 4 h).
watch(
  () => groups.activeGroup?.id,
  (id) => {
    if (id) playlists.autoSync(id);
  },
  { immediate: true },
);

// Pas de temps réel (décision D8) : retour sur l'app = listes rechargées.
function onVisible() {
  if (document.visibilityState !== 'visible' || !auth.user) return;
  titles.refresh();
  if (groups.activeGroup) playlists.autoSync(groups.activeGroup.id);
}
onMounted(() => document.addEventListener('visibilitychange', onVisible));
onBeforeUnmount(() =>
  document.removeEventListener('visibilitychange', onVisible),
);

async function replayTutorial() {
  await router.push({ name: 'pending' });
  swipeTutorial.show();
}

/** Invité : se déconnecter, c'est perdre l'accès à sa liste. On prévient. */
const guestLogoutOpen = ref(false);

function askLogout() {
  if (auth.isGuest) guestLogoutOpen.value = true;
  else void logout();
}

async function logout() {
  const wasGuest = auth.isGuest;
  guestLogoutOpen.value = false;
  await auth.logout().catch(() => undefined);
  // Appareil partagé : une invitation ou un partage laissés de côté ne doivent
  // pas suivre le compte suivant.
  pendingInvite.clear();
  pendingShare.clear();
  guestTransfer.clear();
  await router.replace({ name: wasGuest ? 'welcome' : 'login' });
}
</script>

<template>
  <v-app>
    <v-main v-if="bare">
      <router-view />
    </v-main>

    <template v-else>
      <v-app-bar density="comfortable" flat>
        <v-app-bar-title class="font-display text-primary brand">{{
          $t('app.title')
        }}</v-app-bar-title>
        <template v-if="auth.user" #append>
          <!--
            Invité avec sa seule liste perso : « Rejoindre un groupe » à la
            place du sélecteur (rejoindre, ou créer son compte pour en créer un).
          -->
          <v-btn
            v-if="auth.isGuest && groups.onlyPersonal"
            :to="{ name: 'join' }"
            variant="outlined"
            rounded="pill"
            class="join-pill text-none"
            :prepend-icon="mdiAccountMultiplePlusOutline"
            data-test="guest-join"
          >
            {{ $t('guest.join') }}
          </v-btn>
          <GroupSwitcher v-else />
          <v-menu>
            <template #activator="{ props }">
              <v-btn
                v-bind="props"
                :icon="mdiAccountCircleOutline"
                :aria-label="$t('account.menu')"
              />
            </template>
            <v-list density="compact">
              <v-list-item
                :title="auth.user.displayName"
                :subtitle="auth.user.email ?? $t('guest.label')"
              />
              <v-divider />
              <v-list-item
                v-if="auth.isGuest"
                :to="{ name: 'claim' }"
                :prepend-icon="mdiShieldStarOutline"
                :title="$t('guest.createAccount')"
                base-color="primary"
                data-test="menu-claim"
              />
              <v-list-item
                :to="{ name: 'settings' }"
                :prepend-icon="mdiCogOutline"
                :title="$t('account.settings')"
                data-test="open-settings"
              />
              <v-list-item
                :to="{ name: 'about' }"
                :prepend-icon="mdiInformationOutline"
                :title="$t('account.about')"
                data-test="open-about"
              />
              <v-list-item
                :prepend-icon="mdiGestureSwipe"
                :title="$t('tutorial.replay')"
                data-test="replay-tutorial"
                @click="replayTutorial"
              />
              <v-list-item
                :prepend-icon="mdiLogout"
                :title="$t('account.logout')"
                data-test="logout"
                @click="askLogout"
              />
            </v-list>
          </v-menu>
        </template>
      </v-app-bar>

      <v-main>
        <router-view />
      </v-main>

      <template v-if="canAdd">
        <v-btn
          class="add-fab"
          color="primary"
          size="large"
          :icon="mdiPlus"
          :aria-label="$t('titles.addButton')"
          data-test="add-fab"
          @click="adding = true"
        />
        <AddTitleSheet v-model="adding" @added="(name) => (addedTo = name)" />
      </template>
      <v-dialog v-model="guestLogoutOpen" max-width="420">
        <v-card rounded="xl" data-test="guest-logout">
          <v-card-title class="font-display text-title-large text-wrap">
            {{ $t('guest.logout.title') }}
          </v-card-title>
          <v-card-text>
            {{ $t('guest.logout.body', { days: GUEST_INACTIVE_DAYS }) }}
          </v-card-text>
          <v-card-actions class="flex-wrap justify-end">
            <v-btn variant="text" color="error" @click="logout">
              {{ $t('guest.logout.confirm') }}
            </v-btn>
            <v-btn
              variant="flat"
              color="primary"
              rounded="pill"
              :to="{ name: 'claim' }"
              @click="guestLogoutOpen = false"
            >
              {{ $t('guest.createAccount') }}
            </v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
      <v-snackbar
        v-model="addedSnackbar"
        :timeout="3000"
        location="top"
        data-test="added"
      >
        {{ $t('titles.added', { name: addedTo ?? '' }) }}
      </v-snackbar>

      <!-- Mobile d'abord : les trois vues principales en barre du bas. -->
      <v-bottom-navigation grow>
        <v-btn to="/alone" :prepend-icon="mdiAccount">{{
          $t('nav.alone')
        }}</v-btn>
        <v-btn to="/together" :prepend-icon="mdiAccountGroup">{{
          $t('nav.together')
        }}</v-btn>
        <v-btn to="/pending" data-test="tab-pending">
          <v-badge
            :model-value="titles.pendingCount > 0"
            :content="titles.pendingCount"
            color="primary"
            data-test="pending-badge"
          >
            <v-icon :icon="mdiHelpCircleOutline" />
          </v-badge>
          <span>{{ $t('nav.pending') }}</span>
        </v-btn>
      </v-bottom-navigation>
    </template>
  </v-app>
</template>

<style scoped>
.brand {
  font-weight: 600;
}
.join-pill {
  min-height: 44px;
  border-color: rgba(var(--v-theme-on-surface), 0.16);
  background: rgb(var(--v-theme-surface));
}
/* Au-dessus de la barre d'onglets (56 px), à portée de pouce. */
.add-fab {
  position: fixed;
  right: 16px;
  bottom: calc(56px + 16px + env(safe-area-inset-bottom));
  z-index: 1005;
}
</style>
