import type { PushPayload } from '@watchlist/shared';

/** Abonnement d'un appareil, tel qu'il est stocké. */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * - `sent` : accepté par le service push ;
 * - `gone` : l'abonnement n'existe plus (404, 410), à oublier ;
 * - `failed` : erreur passagère, la notification est perdue.
 */
export type PushResult = 'sent' | 'gone' | 'failed';

export interface PushTransport {
  send(target: PushTarget, payload: PushPayload): Promise<PushResult>;
}

export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');
