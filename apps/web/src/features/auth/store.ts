import type {
  AuthProviders,
  AuthResponse,
  AuthUser,
  Locale,
  LoginRequest,
} from '@watchlist/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { ApiRequestError, setAuthHooks } from '@/api/http';
import { applyLocale, currentLocale } from '@/features/locale/locale';
import { forgetPushDevice } from '@/features/push/push';
import { authApi } from './api';

/** Verrou partagé entre onglets : un seul refresh à la fois, sinon la rotation croirait à un vol. */
const REFRESH_LOCK = 'canapact-refresh';

/**
 * Session côté front. Le JWT d'accès (15 min) reste en mémoire, jamais en
 * localStorage ; au rechargement, la session est retrouvée grâce au cookie de
 * refresh httpOnly.
 */
export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const accessToken = ref<string | null>(null);
  /** `unknown` tant que la session n'a pas été restaurée au démarrage. */
  const status = ref<'unknown' | 'authenticated' | 'anonymous'>('unknown');
  const isAuthenticated = computed(() => status.value === 'authenticated');
  /** Compte invité : sans adresse, ses données ne tiennent qu'à cet appareil. */
  const isGuest = computed(() => user.value?.guest ?? false);

  /** Moyens de connexion activés côté serveur (bouton Google). */
  const providers = ref<AuthProviders | null>(null);
  let providersPromise: Promise<AuthProviders> | null = null;

  let initPromise: Promise<void> | null = null;
  let refreshPromise: Promise<boolean> | null = null;

  function applySession(session: AuthResponse) {
    accessToken.value = session.accessToken;
    user.value = session.user;
    status.value = 'authenticated';
    // La langue du compte (celle des emails) l'emporte sur celle de l'appareil.
    if (session.user.locale !== currentLocale.value) {
      applyLocale(session.user.locale);
    }
  }

  function clearSession() {
    accessToken.value = null;
    user.value = null;
    status.value = 'anonymous';
  }

  async function doRefresh(): Promise<boolean> {
    try {
      applySession(await authApi.refresh());
      return true;
    } catch (error) {
      // Erreur réseau : on garde l'état actuel plutôt que de déconnecter à tort.
      if (error instanceof ApiRequestError && error.status === 401) {
        clearSession();
      } else if (status.value === 'unknown') {
        clearSession();
      }
      return false;
    }
  }

  /** Un seul refresh en vol par onglet, et sérialisé entre onglets quand le navigateur le permet. */
  function refresh(): Promise<boolean> {
    refreshPromise ??= (
      typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks.request(REFRESH_LOCK, doRefresh)
        : doRefresh()
    ).finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  }

  /** Restaure la session au démarrage (une seule fois). */
  function init(): Promise<void> {
    initPromise ??= refresh().then(() => undefined);
    return initPromise;
  }

  /** Charge une fois les moyens de connexion ; en cas d'erreur, Google reste masqué. */
  function loadProviders(): Promise<AuthProviders> {
    providersPromise ??= authApi
      .providers()
      .catch(() => ({ google: false }))
      .then((value) => (providers.value = value));
    return providersPromise;
  }

  async function login(credentials: LoginRequest) {
    applySession(await authApi.login(credentials));
  }

  /** Compte invité en un clic (prénom facultatif), session ouverte. */
  async function continueAsGuest(displayName?: string) {
    applySession(
      await authApi.createGuest({
        locale: currentLocale.value,
        ...(displayName ? { displayName } : {}),
      }),
    );
  }

  async function updateDisplayName(displayName: string) {
    user.value = await authApi.updateDisplayName(displayName);
  }

  async function logout() {
    try {
      // Avant de fermer la session : le désabonnement passe par l'API.
      await forgetPushDevice();
      await authApi.logout();
    } finally {
      clearSession();
    }
  }

  /**
   * Change la langue de l'interface, et celle du compte (emails) si l'on est
   * connecté. L'interface bascule tout de suite ; en cas d'échec réseau, elle
   * reste dans la nouvelle langue et l'erreur remonte à l'appelant.
   */
  async function changeLocale(locale: Locale) {
    applyLocale(locale);
    if (status.value !== 'authenticated') return;
    user.value = await authApi.updateLocale(locale);
  }

  /** Relit le profil (ex. adresse changée depuis un lien reçu par email). */
  async function reloadUser() {
    if (status.value !== 'authenticated') return;
    user.value = await authApi.me();
  }

  setAuthHooks({ getAccessToken: () => accessToken.value, refresh });

  return {
    user,
    accessToken,
    status,
    isAuthenticated,
    isGuest,
    continueAsGuest,
    updateDisplayName,
    init,
    refresh,
    reloadUser,
    providers,
    loadProviders,
    login,
    logout,
    applySession,
    clearSession,
    changeLocale,
  };
});
