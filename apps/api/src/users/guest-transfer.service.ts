import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  GROUP_MAX_TITLES,
  GroupRole,
  GUEST_DEFAULTS,
  GuestErrorCode,
  TitleErrorCode,
  toLocale,
  type GuestTransferPreview,
  type GuestTransferRequest,
  type GuestTransferResult,
} from '@watchlist/shared';
import { GuestTransferTicketService } from '../auth/guest-transfer-ticket.service.js';
import { groupNotFound } from '../groups/group-member.guard.js';
import { lockGroup } from '../groups/groups.service.js';
import { queueTitleNotifications } from '../push/push-digest.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  assertActiveWithinLimit,
  countActiveTitles,
} from '../titles/active-titles.js';
import {
  AccountService,
  NotEligible,
  accountNotFound,
} from './account.service.js';

type Tx = Prisma.TransactionClient;

function transferInvalid() {
  return new NotFoundException({
    code: GuestErrorCode.TRANSFER_INVALID,
    message: 'Liste d’invité introuvable ou lien expiré',
  });
}

/**
 * Invité qui s'est connecté à un compte existant : il choisit les titres de
 * sa liste perso à reprendre dans un groupe de ce compte, puis le compte
 * invité est supprimé (comme depuis ses réglages), avec le reste.
 */
@Injectable()
export class GuestTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: GuestTransferTicketService,
    private readonly accounts: AccountService,
  ) {}

  async preview(userId: string, ticket: string): Promise<GuestTransferPreview> {
    const guestId = await this.guestOf(userId, ticket);
    const titles = await this.prisma.groupTitle.findMany({
      where: this.guestTitlesWhere(guestId),
      include: { mediaItem: true },
      orderBy: { addedAt: 'desc' },
    });
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId },
      include: { group: true },
    });
    const present = await this.prisma.groupTitle.findMany({
      where: {
        groupId: { in: memberships.map((m) => m.groupId) },
        mediaItemId: { in: titles.map((t) => t.mediaItemId) },
      },
      select: { groupId: true, mediaItemId: true },
    });
    const groups = [];
    for (const { group } of memberships) {
      groups.push({
        id: group.id,
        name: group.name,
        activeTitleCount: await countActiveTitles(this.prisma, group.id),
      });
    }
    return {
      titles: titles.map((t) => ({
        id: t.id,
        title: t.mediaItem.title,
        author: t.mediaItem.author,
        thumbnailUrl: t.mediaItem.thumbnailUrl,
        unavailable: t.mediaItem.unavailable,
        alreadyIn: present
          .filter((p) => p.mediaItemId === t.mediaItemId)
          .map((p) => p.groupId),
      })),
      groups: groups.sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    };
  }

  /**
   * Reprend les titres choisis (sans doublon), avec l'avis que l'invité leur
   * avait donné, puis supprime le compte invité : tout ou rien, dans une
   * seule transaction. Pas assez de place dans le groupe : refus, et la liste
   * d'invité reste là pour en choisir moins. `groupId` nul : le compte n'a
   * aucun groupe, une liste perso lui est créée (seulement s'il y a des
   * titres à reprendre).
   */
  async transfer(
    userId: string,
    dto: GuestTransferRequest,
  ): Promise<GuestTransferResult> {
    await this.guestOf(userId, dto.ticket);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const guestId = await this.guestOf(userId, dto.ticket, tx);
        const result = { imported: 0, skipped: 0 };
        if (dto.titleIds.length > 0) {
          const groupId = await this.targetGroup(tx, userId, dto.groupId);
          Object.assign(
            result,
            await this.copyTitles(tx, guestId, userId, groupId, dto.titleIds),
          );
        }
        // Le reste disparaît avec le compte invité (relu sous verrou : il a
        // pu devenir un vrai compte entre-temps, dans un autre onglet).
        await this.accounts.eraseIn(
          tx,
          guestId,
          async (t) =>
            (await t.user.count({ where: { id: guestId, email: null } })) > 0,
        );
        return result;
      });
    } catch (error) {
      if (error instanceof NotEligible) throw transferInvalid();
      throw error;
    }
  }

  private async copyTitles(
    tx: Tx,
    guestId: string,
    userId: string,
    groupId: string,
    titleIds: string[],
  ): Promise<GuestTransferResult> {
    const chosen = await tx.groupTitle.findMany({
      where: { ...this.guestTitlesWhere(guestId), id: { in: titleIds } },
      include: { statuses: { where: { userId: guestId } } },
      // Les plus anciens d'abord : ordre d'ajout gardé.
      orderBy: { addedAt: 'asc' },
    });
    const existing = new Set(
      (
        await tx.groupTitle.findMany({
          where: { groupId },
          select: { mediaItemId: true },
        })
      ).map((t) => t.mediaItemId),
    );
    let imported = 0;
    let lastTitleId: string | null = null;
    for (const title of chosen) {
      if (existing.has(title.mediaItemId)) continue;
      const status = title.statuses[0];
      const created = await tx.groupTitle.create({
        data: {
          groupId,
          mediaItemId: title.mediaItemId,
          addedById: userId,
          statuses: status
            ? {
                create: {
                  userId,
                  status: status.status,
                  watchedAloneAt: status.watchedAloneAt,
                },
              }
            : undefined,
        },
      });
      existing.add(title.mediaItemId);
      lastTitleId = created.id;
      imported++;
    }
    if (lastTitleId) {
      // Pour les autres membres, ce sont des ajouts comme les autres.
      await queueTitleNotifications(tx, {
        groupId,
        authorId: userId,
        count: imported,
        lastTitleId,
      });
    }
    // Mêmes limites qu'un ajout : sinon tout est annulé.
    await assertActiveWithinLimit(tx, groupId);
    if (
      (await tx.groupTitle.count({ where: { groupId } })) > GROUP_MAX_TITLES
    ) {
      throw new ConflictException({
        code: TitleErrorCode.TOO_MANY_TITLES,
        message: 'Cette liste est pleine',
      });
    }
    return { imported, skipped: titleIds.length - imported };
  }

  /** Groupe du compte où verser les titres, verrouillé. */
  private async targetGroup(
    tx: Tx,
    userId: string,
    groupId: string | null,
  ): Promise<string> {
    if (groupId === null) {
      // Réservé au compte sans aucun groupe : sinon il choisit l'un d'eux.
      if ((await tx.groupMember.count({ where: { userId } })) > 0) {
        throw new BadRequestException({
          code: GuestErrorCode.TRANSFER_GROUP_REQUIRED,
          message: 'Choisissez le groupe où verser les titres',
        });
      }
      return this.personalListFor(tx, userId);
    }
    if (!(await lockGroup(tx, groupId))) throw groupNotFound();
    const member = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
    });
    if (!member) throw groupNotFound();
    return groupId;
  }

  /**
   * L'invité du ticket, s'il existe encore et n'est pas ce compte-ci. Dans la
   * transaction, un verrou par invité sérialise deux transferts simultanés
   * du même ticket : le second ne trouve plus l'invité.
   */
  private async guestOf(
    userId: string,
    ticket: string,
    tx?: Tx,
  ): Promise<string> {
    const guestId = await this.tickets.verify(ticket);
    if (!guestId || guestId === userId) throw transferInvalid();
    if (tx) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'guest-transfer:' + guestId}))`;
    }
    const guest = await (tx ?? this.prisma).user.findUnique({
      where: { id: guestId },
      select: { email: true },
    });
    if (!guest || guest.email !== null) throw transferInvalid();
    return guestId;
  }

  /** Titres en cours des listes perso de l'invité. */
  private guestTitlesWhere(guestId: string) {
    return {
      watchedTogetherAt: null,
      group: { personal: true, members: { some: { userId: guestId } } },
    };
  }

  /** Compte sans groupe : on lui crée sa liste perso. */
  private async personalListFor(tx: Tx, userId: string): Promise<string> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    if (!user) throw accountNotFound();
    const group = await tx.group.create({
      data: {
        name: GUEST_DEFAULTS[toLocale(user.locale)].listName,
        personal: true,
        members: { create: { userId, role: GroupRole.OWNER } },
      },
    });
    return group.id;
  }
}
