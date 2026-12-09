import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PUSH_MAX_SUBSCRIPTIONS_PER_USER,
  PushErrorCode,
  toLocale,
  type PushConfig,
  type PushSubscriptionRequest,
} from '@watchlist/shared';
import type { Env } from '../config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { digestPayload } from './push-messages.js';
import { PUSH_TRANSPORT, type PushTransport } from './push-transport.js';

const RUN_INTERVAL_MS = 30_000;
/** Notifications préparées par passage (le suivant prend la suite). */
const BATCH_SIZE = 100;

/**
 * Services push des navigateurs (Chrome/Android, Firefox, Safari, Edge).
 * Le serveur envoie une requête à l'adresse donnée par l'appareil : hors de
 * cette liste, ce serait une porte vers n'importe quel serveur.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

export function isAllowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

interface ClaimedDigest {
  group_id: string;
  user_id: string;
  pending_count: number;
  author_id: string | null;
  several_authors: boolean;
  last_title_id: string | null;
}

export interface PushReport {
  digests: number;
  sent: number;
  gone: number;
  failed: number;
}

/**
 * Notifications push : abonnements des appareils et envoi des « nouveaux
 * titres » arrivés à échéance (voir queueTitleNotifications).
 */
@Injectable()
export class PushService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PushService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private readonly publicKey: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {
    this.publicKey = config.get('VAPID_PUBLIC_KEY') ?? null;
  }

  onApplicationBootstrap(): void {
    if (!this.publicKey || !this.config.get('PUSH_WORKER_ENABLED')) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.sendDue()
        .then((report) => {
          if (report.failed || report.gone) {
            this.logger.log(`Notifications : ${JSON.stringify(report)}`);
          }
        })
        .catch((error: unknown) =>
          this.logger.error(`Envoi des notifications : ${String(error)}`),
        )
        .finally(() => (this.running = null));
    }, RUN_INTERVAL_MS).unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  getConfig(): PushConfig {
    return { publicKey: this.publicKey };
  }

  /**
   * Abonne cet appareil. Un appareil déjà abonné par un autre compte (changement
   * de compte sur le même navigateur) passe au compte connecté.
   */
  async subscribe(
    userId: string,
    body: PushSubscriptionRequest,
  ): Promise<void> {
    this.assertEnabled();
    if (!isAllowedEndpoint(body.endpoint)) {
      throw new BadRequestException({
        code: PushErrorCode.PUSH_ENDPOINT_NOT_ALLOWED,
        message: "Ce service de notifications n'est pas reconnu",
      });
    }
    const data = {
      userId,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.pushSubscription.upsert({
        where: { endpoint: body.endpoint },
        create: { ...data, endpoint: body.endpoint },
        // updatedAt change même sans autre différence : appareil vu à l'instant.
        update: { ...data, updatedAt: new Date() },
      });
      const extra = await tx.pushSubscription.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        skip: PUSH_MAX_SUBSCRIPTIONS_PER_USER,
        select: { id: true },
      });
      if (extra.length) {
        await tx.pushSubscription.deleteMany({
          where: { id: { in: extra.map((s) => s.id) } },
        });
      }
    });
  }

  /** Désabonne cet appareil (réglage coupé, déconnexion). */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.prisma.pushSubscription.deleteMany({
      where: { userId, endpoint },
    });
  }

  /**
   * Envoie les notifications arrivées à échéance. Chaque ligne est d'abord
   * remise à zéro (et `lastSentAt` posé) dans une transaction : deux passages
   * simultanés ne prennent jamais la même. Les valeurs annoncées sont celles
   * lues sous verrou (FOR UPDATE suit un ajout validé entre-temps), pas une
   * seconde lecture de la table qui pourrait dater d'avant cet ajout et le
   * faire disparaître de la notification.
   */
  async sendDue(now = new Date()): Promise<PushReport> {
    const report: PushReport = { digests: 0, sent: 0, gone: 0, failed: 0 };
    for (;;) {
      const claimed = await this.prisma.$queryRaw<ClaimedDigest[]>`
        WITH due AS (
          SELECT group_id, user_id, pending_count, author_id,
            several_authors, last_title_id
          FROM push_digests
          WHERE due_at <= ${now}
          ORDER BY due_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE push_digests d SET
          pending_count = 0, author_id = NULL, several_authors = false,
          last_title_id = NULL, due_at = NULL, last_sent_at = ${now}
        FROM due
        WHERE d.group_id = due.group_id AND d.user_id = due.user_id
        RETURNING due.group_id, due.user_id, due.pending_count, due.author_id,
          due.several_authors, due.last_title_id`;
      for (const digest of claimed) await this.deliver(digest, report);
      report.digests += claimed.length;
      if (claimed.length < BATCH_SIZE) return report;
    }
  }

  private async deliver(d: ClaimedDigest, report: PushReport): Promise<void> {
    if (d.pending_count <= 0) return;
    const [user, group, author, title] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: d.user_id },
        select: { locale: true, pushSubscriptions: true },
      }),
      this.prisma.group.findUnique({
        where: { id: d.group_id },
        select: { name: true },
      }),
      d.author_id && !d.several_authors
        ? this.prisma.groupMember.findUnique({
            where: {
              groupId_userId: { groupId: d.group_id, userId: d.author_id },
            },
            select: { user: { select: { displayName: true } } },
          })
        : null,
      d.pending_count === 1 && d.last_title_id
        ? this.prisma.groupTitle.findUnique({
            where: { id: d.last_title_id },
            select: { mediaItem: { select: { title: true } } },
          })
        : null,
    ]);
    if (!user || !group || user.pushSubscriptions.length === 0) return;

    const payload = digestPayload(toLocale(user.locale), {
      groupId: d.group_id,
      groupName: group.name,
      count: d.pending_count,
      // Auteur parti du groupe entre-temps : on ne le nomme plus.
      authorName: author?.user.displayName ?? null,
      // Vide pour une vidéo devenue indisponible.
      title: title?.mediaItem.title || null,
    });
    for (const sub of user.pushSubscriptions) {
      const result = await this.transport.send(sub, payload);
      report[
        result === 'sent' ? 'sent' : result === 'gone' ? 'gone' : 'failed'
      ]++;
      if (result === 'gone') {
        await this.prisma.pushSubscription.deleteMany({
          where: { id: sub.id },
        });
      }
    }
  }

  private assertEnabled() {
    if (!this.publicKey) {
      throw new ServiceUnavailableException({
        code: PushErrorCode.PUSH_DISABLED,
        message: 'Les notifications ne sont pas activées sur ce serveur',
      });
    }
  }
}
