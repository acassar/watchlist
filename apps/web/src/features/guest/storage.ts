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

const TRANSFER_KEY = 'canapact.guestTransfer';
const TRANSFER_TTL_MS = 25 * 60 * 1000; // un peu moins que le ticket (30 min)

/**
 * Ticket de transfert d'une liste d'invité, pris avant de se connecter à un
 * compte existant (y compris par Google, qui quitte la page). Une fois
 * connecté, l'écran « Garder quels titres ? » s'en sert.
 */
export const guestTransfer = {
  get(now = Date.now()): string | null {
    try {
      const raw = localStorage.getItem(TRANSFER_KEY);
      if (!raw) return null;
      const { ticket, at } = JSON.parse(raw) as {
        ticket?: unknown;
        at?: unknown;
      };
      if (
        typeof ticket === 'string' &&
        typeof at === 'number' &&
        now - at < TRANSFER_TTL_MS
      ) {
        return ticket;
      }
      localStorage.removeItem(TRANSFER_KEY);
    } catch {
      // Stockage indisponible ou valeur illisible.
    }
    return null;
  },
  set(ticket: string, now = Date.now()) {
    try {
      localStorage.setItem(TRANSFER_KEY, JSON.stringify({ ticket, at: now }));
    } catch {
      // Tant pis : la liste d'invité ne pourra pas être reprise.
    }
  },
  clear() {
    try {
      localStorage.removeItem(TRANSFER_KEY);
    } catch {
      // Rien à faire.
    }
  },
};
