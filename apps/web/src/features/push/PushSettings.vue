<script setup lang="ts">
import {
  PUSH_COOLDOWN_MINUTES,
  PUSH_DEBOUNCE_MINUTES,
} from '@watchlist/shared';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '@/features/auth/store';
import { apiErrorMessage } from '@/features/auth/validation';
import {
  currentSubscription,
  disablePush,
  enablePush,
  needsIosInstall,
  pushConfig,
  pushSupported,
} from './push';

/**
 * Réglage « Notifications » : propre à cet appareil (chaque navigateur
 * s'abonne de son côté). Masqué quand le serveur n'a pas de clés VAPID.
 */
const { t } = useI18n();
const auth = useAuthStore();

const supported = pushSupported();
const iosInstall = needsIosInstall();
const available = ref(false);
const enabled = ref(false);
const busy = ref(false);
const denied = ref(false);
const error = ref<string | null>(null);

const hint = computed(() =>
  t('push.hint', {
    minutes: PUSH_DEBOUNCE_MINUTES,
    hours: PUSH_COOLDOWN_MINUTES / 60,
  }),
);

onMounted(async () => {
  if (!supported && !iosInstall) return;
  try {
    available.value = (await pushConfig()).publicKey !== null;
    if (!available.value || !supported) return;
    denied.value = Notification.permission === 'denied';
    enabled.value =
      Notification.permission === 'granted' &&
      (await currentSubscription()) !== null;
  } catch {
    available.value = false;
  }
});

async function toggle(on: boolean | null) {
  const userId = auth.user?.id;
  if (!userId) return;
  busy.value = true;
  error.value = null;
  try {
    if (on) {
      const result = await enablePush(userId);
      enabled.value = result === 'enabled';
      denied.value = result === 'denied';
      if (result === 'unavailable') error.value = t('push.unavailable');
    } else {
      await disablePush();
      enabled.value = false;
    }
  } catch (e) {
    error.value = apiErrorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section v-if="available" data-test="push-settings">
    <h2 class="text-title-small text-medium-emphasis mb-2">
      {{ $t('push.title') }}
    </h2>
    <p class="text-body-medium text-medium-emphasis mb-1">{{ hint }}</p>
    <p
      v-if="iosInstall"
      class="text-body-medium mt-2"
      data-test="push-ios-install"
    >
      {{ $t('push.iosInstall') }}
    </p>
    <template v-else>
      <v-switch
        :model-value="enabled"
        :label="$t('push.toggle')"
        :loading="busy"
        :disabled="busy || (denied && !enabled)"
        color="primary"
        inset
        hide-details
        data-test="push-toggle"
        @update:model-value="toggle"
      />
      <p
        v-if="denied && !enabled"
        class="text-body-small text-medium-emphasis"
        data-test="push-denied"
      >
        {{ $t('push.denied') }}
      </p>
      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        class="mt-2"
        :text="error"
      />
    </template>
  </section>
</template>
