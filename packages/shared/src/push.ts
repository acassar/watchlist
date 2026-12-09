import { z } from 'zod';

/**
 * Notifications push (Web Push, clés VAPID). Un membre est prévenu des titres
 * ajoutés par les autres : PUSH_DEBOUNCE_MINUTES après le dernier ajout (un
 * nouvel ajout relance le délai), puis plus rien pendant PUSH_COOLDOWN_MINUTES
 * (les ajouts de cette pause partent ensemble dans la notification suivante).
 */
export const PUSH_DEBOUNCE_MINUTES = 5;
export const PUSH_COOLDOWN_MINUTES = 60;

/** Appareils abonnés au plus par compte : au-delà, le plus ancien est oublié. */
export const PUSH_MAX_SUBSCRIPTIONS_PER_USER = 10;

export const PushErrorCode = {
  /** Clés VAPID absentes côté serveur : la fonction est désactivée. */
  PUSH_DISABLED: 'PUSH_DISABLED',
  /** Adresse d'abonnement hors des services push des navigateurs connus. */
  PUSH_ENDPOINT_NOT_ALLOWED: 'PUSH_ENDPOINT_NOT_ALLOWED',
} as const;
export type PushErrorCode = (typeof PushErrorCode)[keyof typeof PushErrorCode];

/** Réponse de GET /api/push/config. Clé nulle : notifications désactivées. */
export interface PushConfig {
  publicKey: string | null;
}

const base64Url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/);

/** Corps de POST /api/push/subscriptions (PushSubscription.toJSON() du navigateur). */
export const pushSubscriptionRequestSchema = z.object({
  endpoint: z.url().max(1024),
  keys: z.object({
    // Clé publique P-256 non compressée (65 octets) et secret de 16 octets.
    p256dh: base64Url.min(80).max(100),
    auth: base64Url.min(16).max(32),
  }),
});
export type PushSubscriptionRequest = z.infer<
  typeof pushSubscriptionRequestSchema
>;

/** Corps de DELETE /api/push/subscriptions. */
export const pushUnsubscribeRequestSchema = z.object({
  endpoint: z.url().max(1024),
});
export type PushUnsubscribeRequest = z.infer<
  typeof pushUnsubscribeRequestSchema
>;

/** Contenu chiffré envoyé au service worker (public/push-sw.js). */
export interface PushPayload {
  title: string;
  body: string;
  /** Même tag : la notification remplace la précédente du même groupe. */
  tag: string;
  /** Page ouverte au toucher. */
  url: string;
}
