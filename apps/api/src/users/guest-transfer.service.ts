import { Injectable, NotFoundException } from '@nestjs/common';
import {
  GROUP_MAX_ACTIVE_TITLES,
  GroupRole,
  GUEST_DEFAULTS,
  GuestErrorCode,
  toLocale,
  type GuestTransferPreview,
  type GuestTransferRequest,
  type GuestTransferResult,
} from '@watchlist/shared';
import { GuestTransferTicketService } from '../auth/guest-transfer-ticket.service.js';
import { groupNotFound } from '../groups/group-member.guard.js';
import { lockGroup } from '../groups/groups.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { countActiveTitles } from '../titles/active-titles.js';
import { AccountService, accountNotFound } from './account.service.js';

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
      })),
      groups: groups.sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    };
  }

  /**
   * Reprend les titres choisis (dans la limite de place du groupe, sans
   * doublon), avec l'avis que l'invité leur avait donné, puis supprime le
   * compte invité. `groupId` nul : le compte n'a aucun groupe, une liste
   * perso lui est créée (seulement s'il y a des titres à reprendre).
   */
  async transfer(
    userId: string,
    dto: GuestTransferRequest,
  ): Promise<GuestTransferResult> {
    const guestId = await this.guestOf(userId, dto.ticket);
    let imported = 0;
    let skipped = 0;

    if (dto.titleIds.length > 0) {
      const groupId = dto.groupId ?? (await this.personalListFor(userId));
      const result = await this.prisma.$transaction(async (tx) => {
        if (!(await lockGroup(tx, groupId))) throw groupNotFound();
        const member = await tx.groupMember.findUnique({
          where: { groupId_userId: { groupId, userId } },
        });
        if (!member) throw groupNotFound();

        const chosen = await tx.groupTitle.findMany({
          where: {
            ...this.guestTitlesWhere(guestId),
            id: { in: dto.titleIds },
          },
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
        let room =
          GROUP_MAX_ACTIVE_TITLES - (await countActiveTitles(tx, groupId));
        let added = 0;
        for (const title of chosen) {
          if (existing.has(title.mediaItemId) || room <= 0) continue;
          const status = title.statuses[0];
          await tx.groupTitle.create({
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
          room--;
          added++;
        }
        return { added, skipped: dto.titleIds.length - added };
      });
      imported = result.added;
      skipped = result.skipped;
    }

    // Le reste disparaît avec le compte invité (relu sous verrou : il a pu
    // devenir un vrai compte entre-temps, dans un autre onglet).
    await this.accounts.erase(
      guestId,
      async (tx) =>
        (await tx.user.count({ where: { id: guestId, email: null } })) > 0,
    );
    return { imported, skipped };
  }

  /** L'invité du ticket, s'il existe encore et n'est pas ce compte-ci. */
  private async guestOf(userId: string, ticket: string): Promise<string> {
    const guestId = await this.tickets.verify(ticket);
    if (!guestId || guestId === userId) throw transferInvalid();
    const guest = await this.prisma.user.findUnique({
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
  private async personalListFor(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    if (!user) throw accountNotFound();
    const group = await this.prisma.group.create({
      data: {
        name: GUEST_DEFAULTS[toLocale(user.locale)].listName,
        personal: true,
        members: { create: { userId, role: GroupRole.OWNER } },
      },
    });
    return group.id;
  }
}
