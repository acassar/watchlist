import { Logger } from '@nestjs/common';
import type { PushPayload } from '@watchlist/shared';
import { sendNotification, WebPushError } from 'web-push';
import type {
  PushResult,
  PushTarget,
  PushTransport,
} from './push-transport.js';

export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/** Une journée : au-delà, une notification « nouveaux titres » n'a plus de sens. */
const TTL_SECONDS = 24 * 3600;
const TIMEOUT_MS = 10_000;

/** Envoi réel, signé VAPID, contenu chiffré pour l'appareil (RFC 8291). */
export class WebPushTransport implements PushTransport {
  private readonly logger = new Logger(WebPushTransport.name);

  constructor(private readonly vapid: VapidDetails) {}

  async send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    try {
      await sendNotification(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        JSON.stringify(payload),
        {
          vapidDetails: this.vapid,
          TTL: TTL_SECONDS,
          urgency: 'normal',
          timeout: TIMEOUT_MS,
        },
      );
      return 'sent';
    } catch (error) {
      if (
        error instanceof WebPushError &&
        (error.statusCode === 404 || error.statusCode === 410)
      ) {
        return 'gone';
      }
      const status = error instanceof WebPushError ? error.statusCode : '-';
      this.logger.warn(
        `Notification refusée par ${new URL(target.endpoint).host} (${status}) : ${String(error)}`,
      );
      return 'failed';
    }
  }
}
