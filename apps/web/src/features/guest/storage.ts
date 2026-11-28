import { GUEST_DEFAULTS } from '@watchlist/shared';

/** Bandeau « créez votre compte » : « Plus tard » le cache quelques jours. */
const SNOOZE_KEY = 'canapact.guestBannerSnooze';
export const GUEST_BANNER_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;

export const guestBanner = {
  snoozed(userId: string, now = Date.now()): boolean {
    try {
      const raw = localStorage.getItem(SNOOZE_KEY);
      if (!raw) return false;
      const { user, at } = JSON.parse(raw) as { user?: unknown; at?: unknown };
      return (
        user === userId &&
        typeof at === 'number' &&
        now - at < GUEST_BANNER_SNOOZE_MS
      );
    } catch {
      return false;
    }
  },
  snooze(userId: string, now = Date.now()) {
    try {
      localStorage.setItem(
        SNOOZE_KEY,
        JSON.stringify({ user: userId, at: now }),
      );
    } catch {
      // Stockage indisponible : le bandeau reviendra, tant pis.
    }
  },
};

/** Prénom par défaut d'un compte invité (« Invité », « Guest ») : pas encore choisi. */
export function isDefaultGuestName(name: string): boolean {
  return Object.values(GUEST_DEFAULTS).some((d) => d.displayName === name);
}
