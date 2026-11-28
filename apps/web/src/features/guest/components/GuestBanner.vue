<script setup lang="ts">
import { mdiShieldStarOutline } from '@mdi/js';
import { GUEST_INACTIVE_DAYS } from '@watchlist/shared';
import { computed, ref } from 'vue';
import { useAuthStore } from '@/features/auth/store';
import { guestBanner } from '../storage';

/**
 * Invité : rappelle, sans forcer, qu'un compte garde ses données. « Plus
 * tard » le cache quelques jours sur cet appareil.
 */
const auth = useAuthStore();
const snoozed = ref(auth.user ? guestBanner.snoozed(auth.user.id) : false);
const visible = computed(() => auth.isGuest && !snoozed.value);

function later() {
  if (auth.user) guestBanner.snooze(auth.user.id);
  snoozed.value = true;
}
</script>

<template>
  <v-card
    v-if="visible"
    class="guest-banner mb-4"
    rounded="xl"
    variant="tonal"
    color="primary"
    data-test="guest-banner"
  >
    <v-card-text class="d-flex ga-3 pb-2">
      <v-icon :icon="mdiShieldStarOutline" class="mt-1" />
      <div>
        <p class="text-title-small mb-1">{{ $t('guest.banner.title') }}</p>
        <p class="text-body-medium mb-0">
          {{ $t('guest.banner.body', { days: GUEST_INACTIVE_DAYS }) }}
        </p>
      </div>
    </v-card-text>
    <v-card-actions class="justify-end pt-0">
      <v-btn class="text-none" @click="later">{{
        $t('guest.banner.later')
      }}</v-btn>
      <v-btn
        :to="{ name: 'claim' }"
        variant="flat"
        color="primary"
        class="text-none"
        rounded="pill"
        data-test="guest-banner-claim"
      >
        {{ $t('guest.banner.claim') }}
      </v-btn>
    </v-card-actions>
  </v-card>
</template>
