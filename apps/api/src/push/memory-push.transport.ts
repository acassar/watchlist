import type { PushPayload } from '@watchlist/shared';
import type {
  PushResult,
  PushTarget,
  PushTransport,
} from './push-transport.js';

/** Tests : garde les notifications en mémoire. */
export class MemoryPushTransport implements PushTransport {
  readonly sent: { endpoint: string; payload: PushPayload }[] = [];
  /** Abonnements à faire répondre « n'existe plus ». */
  readonly gone = new Set<string>();

  send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    if (this.gone.has(target.endpoint)) return Promise.resolve('gone');
    this.sent.push({ endpoint: target.endpoint, payload });
    return Promise.resolve('sent');
  }

  clear() {
    this.sent.length = 0;
    this.gone.clear();
  }
}
