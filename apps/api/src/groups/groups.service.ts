import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import {
  AuthErrorCode,
  GroupErrorCode,
  GroupRole,
  USER_MAX_GROUPS,
  type GroupDetail,
  type GroupSummary,
} from '@watchlist/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { countActiveTitles } from '../titles/active-titles.js';
import { groupNotFound } from './group-member.guard.js';

export type Tx = Prisma.TransactionClient;

/**
 * Verrouille la ligne du groupe jusqu'à la fin de la transaction : toutes les
 * modifications d'appartenance d'un même groupe passent l'une après l'autre
 * (limite de membres, passation de propriété, dernier qui part).
 * Renvoie false si le groupe n'existe plus.
 */
export async function lockGroup(tx: Tx, groupId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM groups WHERE id = ${groupId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Refuse d'ajouter un groupe à un utilisateur déjà à la limite. À appeler
 * dans la transaction qui crée l'appartenance : le verrou consultatif sur
 * l'utilisateur sérialise deux créations ou adhésions simultanées.
 */
export async function assertGroupRoom(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'user-groups:' + userId}))`;
  // La liste perso d'un invité ne compte pas : il peut rejoindre un groupe.
  const count = await tx.groupMember.count({
    where: { userId, group: { personal: false } },
  });
  if (count >= USER_MAX_GROUPS) {
    throw new ConflictException({
      code: GroupErrorCode.TOO_MANY_GROUPS,
      message: 'Un seul groupe par personne pour le moment',
    });
  }
}

/** Créer un groupe, inviter dans sa liste perso : réservé aux vrais comptes. */
export function accountRequired() {
  return new ForbiddenException({
    code: GroupErrorCode.ACCOUNT_REQUIRED,
    message: 'Créez votre compte pour créer un groupe',
  });
}

/**
 * Refuse l'action à un compte invité. À appeler dans la transaction : le
 * verrou du compte empêche qu'il soit supprimé entre-temps.
 */
export async function assertFullAccount(tx: Tx, userId: string) {
  const [user] = await tx.$queryRaw<{ email: string | null }[]>`
    SELECT email FROM users WHERE id = ${userId}::uuid FOR SHARE`;
  if (!user) {
    throw new UnauthorizedException({
      code: AuthErrorCode.UNAUTHENTICATED,
      message: 'Compte introuvable',
    });
  }
  if (user.email === null) throw accountRequired();
}

export function ownerOnly() {
  return new ForbiddenException({
    code: GroupErrorCode.OWNER_ONLY,
    message: 'Réservé au propriétaire du groupe',
  });
}

const memberCount = { _count: { select: { members: true } } } as const;

@Injectable()
export class GroupsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Mes groupes, par ordre alphabétique. */
  async list(userId: string): Promise<GroupSummary[]> {
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId },
      include: { group: { include: memberCount } },
    });
    const summaries = [];
    for (const { group, role } of memberships) {
      summaries.push({
        id: group.id,
        name: group.name,
        role,
        memberCount: group._count.members,
        activeTitleCount: await countActiveTitles(this.prisma, group.id),
        personal: group.personal,
      });
    }
    return summaries.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  /**
   * Crée un groupe dont l'utilisateur est le propriétaire (et, pour
   * l'instant, le seul membre). Pas pour un compte invité.
   */
  async create(userId: string, name: string): Promise<GroupDetail> {
    const group = await this.prisma.$transaction(async (tx) => {
      await assertFullAccount(tx, userId);
      await assertGroupRoom(tx, userId);
      return tx.group.create({
        data: { name, members: { create: { userId, role: GroupRole.OWNER } } },
      });
    });
    return this.detail(group.id, userId);
  }

  async detail(groupId: string, userId: string): Promise<GroupDetail> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      include: {
        members: {
          include: { user: { select: { displayName: true } } },
          orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
        },
      },
    });
    const me = group?.members.find((m) => m.userId === userId);
    if (!group || !me) throw groupNotFound();

    const members = group.members
      .map((m) => ({
        userId: m.userId,
        displayName: m.user.displayName,
        role: m.role,
        joinedAt: m.joinedAt.toISOString(),
      }))
      // Propriétaire d'abord (tri stable : le reste garde l'ordre d'arrivée).
      .sort(
        (a, b) =>
          Number(b.role === GroupRole.OWNER) -
          Number(a.role === GroupRole.OWNER),
      );

    return {
      id: group.id,
      name: group.name,
      role: me.role,
      memberCount: members.length,
      activeTitleCount: await countActiveTitles(this.prisma, group.id),
      personal: group.personal,
      createdAt: group.createdAt.toISOString(),
      members,
    };
  }

  async rename(groupId: string, userId: string, name: string) {
    await this.prisma.group.update({ where: { id: groupId }, data: { name } });
    return this.detail(groupId, userId);
  }

  /**
   * Quitter un groupe. Le dernier membre qui part supprime le groupe ; un
   * propriétaire qui part passe la main au membre arrivé le plus tôt.
   */
  async leave(groupId: string, userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockGroup(tx, groupId))) throw groupNotFound();
      if (!(await this.depart(tx, groupId, userId))) throw groupNotFound();
    });
  }

  /**
   * Départ d'un membre, à appeler sous `lockGroup` (quitter le groupe,
   * supprimer son compte). Renvoie false s'il n'en faisait pas partie.
   */
  async depart(tx: Tx, groupId: string, userId: string): Promise<boolean> {
    const members = await tx.groupMember.findMany({
      where: { groupId },
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
    });
    const me = members.find((m) => m.userId === userId);
    if (!me) return false;

    const others = members.filter((m) => m.userId !== userId);
    if (others.length === 0) {
      // Cascade : membres, invitations, titres et statuts.
      await tx.group.delete({ where: { id: groupId } });
      return true;
    }
    if (me.role === GroupRole.OWNER) {
      await tx.groupMember.update({
        where: { groupId_userId: { groupId, userId: others[0].userId } },
        data: { role: GroupRole.OWNER },
      });
    }
    await this.detachMember(tx, groupId, userId);
    return true;
  }

  /** Le propriétaire retire un membre du groupe. */
  async removeMember(
    groupId: string,
    ownerId: string,
    targetId: string,
  ): Promise<void> {
    if (targetId === ownerId) {
      throw new BadRequestException({
        code: GroupErrorCode.CANNOT_REMOVE_SELF,
        message: 'Pour partir, quittez le groupe',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockGroup(tx, groupId))) throw groupNotFound();
      // Le guard a vérifié le rôle avant le verrou : relu ici, car le
      // propriétaire a pu partir entre-temps (sur un autre appareil) et passer
      // la main justement au membre visé. Sans ça, le groupe resterait sans
      // propriétaire.
      const actor = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: ownerId } },
      });
      if (!actor) throw groupNotFound();
      if (actor.role !== GroupRole.OWNER) throw ownerOnly();
      const target = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: targetId } },
      });
      if (!target) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Ce membre ne fait pas partie du groupe',
        });
      }
      await this.detachMember(tx, groupId, targetId);
    });
  }

  /**
   * Ce qui arrive à un membre qui part (de lui-même ou retiré) :
   * - son appartenance disparaît ;
   * - ses invitations encore actives sont révoquées (il ne fait plus partie du groupe) ;
   * - ses avis sur les titres du groupe sont supprimés (ses contraintes
   *   disparaissent) ; ses titres restent, auteur affiché « ancien membre ».
   */
  private async detachMember(tx: Tx, groupId: string, userId: string) {
    await tx.memberStatus.deleteMany({
      where: { userId, groupTitle: { groupId } },
    });
    await tx.invitation.updateMany({
      where: { groupId, createdById: userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.groupMember.delete({
      where: { groupId_userId: { groupId, userId } },
    });
  }
}
