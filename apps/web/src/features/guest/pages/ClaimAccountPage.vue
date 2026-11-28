<script setup lang="ts">
import {
  claimGuestRequestSchema,
  displayNameSchema,
  emailSchema,
  isGoogleErrorCode,
  newPasswordSchema,
} from '@watchlist/shared';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { authApi } from '@/features/auth/api';
import AuthLayout from '@/features/auth/components/AuthLayout.vue';
import GoogleButton from '@/features/auth/components/GoogleButton.vue';
import PasswordField from '@/features/auth/components/PasswordField.vue';
import { useAuthStore } from '@/features/auth/store';
import { apiErrorMessage, zodRule } from '@/features/auth/validation';
import { guestTransfer, isDefaultGuestName } from '../storage';

// Créer son compte garde toute la liste : plus rien à transférer (un ticket
// pris en passant par la connexion renverrait sinon vers /transfer).
guestTransfer.clear();

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const { t } = useI18n();

const current = auth.user?.displayName ?? '';
const displayName = ref(isDefaultGuestName(current) ? '' : current);
const email = ref('');
const password = ref('');
const loading = ref(false);
const error = ref<string | null>(null);

/** Retour de Google qui n'a pas abouti (`/save?error=google_…`). */
const googleError = computed(() =>
  isGoogleErrorCode(route.query.error)
    ? t(`auth.google.errors.${route.query.error}`)
    : null,
);

async function submit(event: Promise<{ valid: boolean }>) {
  if (!(await event).valid) return;
  loading.value = true;
  error.value = null;
  try {
    const body = claimGuestRequestSchema.parse({
      displayName: displayName.value,
      email: email.value,
      password: password.value,
    });
    await authApi.claimGuest(body);
    // Le prénom change tout de suite ; l'adresse, au clic dans l'email.
    await auth.reloadUser().catch(() => undefined);
    await router.push({
      name: 'check-email',
      query: { claim: '1' },
      state: { email: body.email },
    });
  } catch (e) {
    error.value = apiErrorMessage(e, {
      googleAvailable: !!auth.providers?.google,
    });
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <AuthLayout :title="$t('claim.title')" :subtitle="$t('claim.subtitle')">
    <v-alert
      v-if="googleError"
      type="warning"
      variant="tonal"
      class="mb-4"
      :text="googleError"
      data-test="google-error"
    />
    <GoogleButton next="/" claim />

    <v-form validate-on="submit lazy" @submit.prevent="submit">
      <v-text-field
        v-model="displayName"
        :label="$t('auth.displayName')"
        :hint="$t('auth.displayNameHint')"
        :rules="[zodRule(displayNameSchema)]"
        autocomplete="nickname"
        variant="outlined"
        class="mb-2"
      />
      <v-text-field
        v-model="email"
        :label="$t('auth.email')"
        :rules="[zodRule(emailSchema)]"
        type="email"
        inputmode="email"
        autocomplete="email"
        autocapitalize="off"
        spellcheck="false"
        variant="outlined"
        class="mb-2"
      />
      <PasswordField
        v-model="password"
        :label="$t('auth.password')"
        :hint="$t('auth.passwordHint')"
        :rules="[zodRule(newPasswordSchema)]"
        autocomplete="new-password"
        class="mb-4"
      />

      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        class="mb-4"
        :text="error"
        data-test="claim-error"
      />

      <v-btn
        type="submit"
        color="primary"
        size="large"
        rounded="pill"
        block
        :loading="loading"
        data-test="claim-submit"
      >
        {{ $t('claim.submit') }}
      </v-btn>
    </v-form>

    <template #footer>
      <router-link to="/" class="text-body-medium">
        {{ $t('claim.later') }}
      </router-link>
    </template>
  </AuthLayout>
</template>
