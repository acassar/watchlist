<script setup lang="ts">
import { mdiAccountGroupOutline, mdiSofaOutline } from '@mdi/js';
import { GUEST_INACTIVE_DAYS } from '@watchlist/shared';
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AuthLayout from '@/features/auth/components/AuthLayout.vue';
import { safeRedirect } from '@/features/auth/redirect';
import { useAuthStore } from '@/features/auth/store';
import { apiErrorMessage } from '@/features/auth/validation';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const loading = ref(false);
const error = ref<string | null>(null);

/** Un clic : compte invité, liste perso, et on y va. */
async function continueAsGuest() {
  loading.value = true;
  error.value = null;
  try {
    await auth.continueAsGuest();
    await router.replace(safeRedirect(route.query.redirect));
  } catch (e) {
    error.value = apiErrorMessage(e);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <AuthLayout :title="$t('welcome.title')" :subtitle="$t('welcome.body')">
    <v-btn
      color="primary"
      size="large"
      rounded="pill"
      block
      class="mb-2"
      :prepend-icon="mdiSofaOutline"
      :loading="loading"
      data-test="continue-guest"
      @click="continueAsGuest"
    >
      {{ $t('welcome.guest') }}
    </v-btn>
    <p class="text-body-small text-medium-emphasis text-center mb-5">
      {{ $t('welcome.guestHint', { days: GUEST_INACTIVE_DAYS }) }}
    </p>

    <v-btn
      :to="{ name: 'join', query: route.query }"
      variant="outlined"
      size="large"
      rounded="pill"
      block
      class="mb-4"
      :prepend-icon="mdiAccountGroupOutline"
      data-test="welcome-join"
    >
      {{ $t('welcome.join') }}
    </v-btn>

    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      class="mb-4"
      :text="error"
    />

    <i18n-t
      keypath="welcome.legal"
      tag="p"
      class="text-body-small text-medium-emphasis text-center mb-0"
      scope="global"
    >
      <template #terms>
        <router-link :to="{ name: 'terms' }">{{
          $t('auth.register.legalTerms')
        }}</router-link>
      </template>
      <template #privacy>
        <router-link :to="{ name: 'privacy' }">{{
          $t('auth.register.legalPrivacy')
        }}</router-link>
      </template>
    </i18n-t>

    <template #footer>
      <div class="d-flex justify-center flex-wrap ga-2">
        <v-btn
          :to="{ name: 'login', query: route.query }"
          variant="text"
          rounded="pill"
          class="text-none"
          data-test="welcome-login"
        >
          {{ $t('welcome.login') }}
        </v-btn>
        <v-btn
          :to="{ name: 'register', query: route.query }"
          variant="text"
          rounded="pill"
          class="text-none"
          data-test="welcome-register"
        >
          {{ $t('welcome.register') }}
        </v-btn>
      </div>
    </template>
  </AuthLayout>
</template>
