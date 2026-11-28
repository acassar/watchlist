import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  AuthErrorCode,
  DEFAULT_LOCALE,
  GroupRole,
  GUEST_DEFAULTS,
  GuestErrorCode,
  toLocale,
  type AuthUser,
  type ClaimGuestRequest,
  type CreateGuestRequest,
  type LoginRequest,
  type RegisterRequest,
  type ResetPasswordRequest,
} from '@watchlist/shared';
import type { User } from '../generated/prisma/client.js';
import { MailQuotaService } from '../mail/mail-quota.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  LINK_PASSWORD_TTL_MS,
  RESET_PASSWORD_TTL_MS,
  VERIFY_EMAIL_TTL_MS,
} from './auth.constants.js';
import { EmailTokenService } from './email-token.service.js';
import { PasswordService } from './password.service.js';
import { RefreshTokenService } from './refresh-token.service.js';

/** Session ouverte : JWT d'accès pour le corps de la réponse, refresh token pour le cookie. */
export interface Session {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

export function toAuthUser(user: User): AuthUser {
  return {
    id: user.id,
    email: user.email,
    guest: isGuest(user),
    displayName: user.displayName,
    emailVerified: user.emailVerifiedAt !== null,
    hasPassword: user.passwordHash !== null,
    locale: toLocale(user.locale),
  };
}

/** Compte invité : pas (encore) d'adresse email. */
export const isGuest = (user: Pick<User, 'email'>) => user.email === null;

function invalidToken() {
  return new UnauthorizedException({
    code: AuthErrorCode.INVALID_TOKEN,
    message: 'Lien invalide ou expiré',
  });
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly emailTokens: EmailTokenService,
    private readonly mail: MailService,
    private readonly mailQuota: MailQuotaService,
    private readonly jwt: JwtService,
  ) {}

  /**
   * Inscription. Adresse d'un compte actif : refus « déjà inscrit » à l'écran,
   * sans email (choix assumé : savoir qui est inscrit n'est pas grave, et un
   * email de prévenance renvoyable en boucle viderait le quota du jour).
   * Sinon la réponse est « vérifiez vos emails », et c'est l'email qui diffère :
   * - adresse inconnue : création du compte + lien de vérification ;
   * - compte sans mot de passe (créé via Google) : lien pour choisir un mot de
   *   passe. Celui tapé à l'inscription est ignoré : sinon un inconnu pourrait
   *   s'inscrire avec l'adresse d'un compte Google et attendre que le vrai
   *   propriétaire clique « oui » dans l'email pour entrer avec son mot de passe à lui ;
   * - compte jamais vérifié : nouveau lien de vérification qui porte le mot de
   *   passe choisi cette fois-ci (appliqué au clic, voir verifyEmail).
   *
   * Quota d'emails du jour épuisé : refus « réessayez demain », sans rien créer.
   */
  async register(dto: RegisterRequest): Promise<void> {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (existing?.passwordHash && existing.emailVerifiedAt) {
      throw new ConflictException({
        code: AuthErrorCode.EMAIL_ALREADY_REGISTERED,
        message: 'Cette adresse a déjà un compte',
      });
    }
    await this.assertMailAvailable();
    const passwordHash = await this.passwords.hash(dto.password);

    if (!existing) {
      const user = await this.prisma.user
        .create({
          data: {
            email: dto.email,
            passwordHash,
            displayName: dto.displayName,
            locale: dto.locale ?? DEFAULT_LOCALE,
          },
        })
        .catch((error: unknown) => {
          // Deux inscriptions simultanées avec la même adresse : la seconde ne fait rien.
          if (isUniqueViolation(error)) return null;
          throw error;
        });
      if (!user) return;
      await this.sendVerification(user, passwordHash);
      return;
    }

    if (existing.passwordHash === null) {
      const token = await this.emailTokens.create(
        existing.id,
        'LINK_PASSWORD',
        LINK_PASSWORD_TTL_MS,
      );
      if (token) await this.mail.sendLinkPassword(existing, token);
      return;
    }

    // Compte jamais vérifié (le compte actif a été refusé plus haut).
    await this.sendVerification(existing, passwordHash);
  }

  /** Renvoie le lien de vérification si le compte existe et n'est pas encore vérifié. */
  async resendVerification(email: string): Promise<void> {
    await this.assertMailAvailable();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.emailVerifiedAt) return;
    await this.sendVerification(user);
  }

  /**
   * Compte invité, créé en un clic : pas d'adresse, une liste perso pour
   * ajouter des vidéos tout de suite, et une session comme après une
   * connexion. Il pourra devenir un vrai compte (claimGuest, ou Google).
   */
  async createGuest(
    dto: CreateGuestRequest,
    userAgent?: string,
  ): Promise<Session> {
    const locale = dto.locale ?? DEFAULT_LOCALE;
    const defaults = GUEST_DEFAULTS[locale];
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: null,
          displayName: dto.displayName ?? defaults.displayName,
          locale,
        },
      });
      await tx.group.create({
        data: {
          name: defaults.listName,
          personal: true,
          members: { create: { userId: created.id, role: GroupRole.OWNER } },
        },
      });
      return created;
    });
    return this.openSession(user, userAgent);
  }

  /**
   * Un invité crée son compte avec une adresse et un mot de passe. Rien ne
   * change sur le compte avant le clic sur le lien envoyé à cette adresse
   * (voir verifyEmail) : sinon on pourrait prendre l'adresse de quelqu'un
   * d'autre. Seul le prénom est appliqué tout de suite.
   *
   * Adresse déjà prise par un compte actif : refus à l'écran. Les deux
   * comptes ne sont pas fusionnés.
   */
  async claimGuest(userId: string, dto: ClaimGuestRequest): Promise<void> {
    const user = await this.assertGuest(userId);
    const holder = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (holder && holdsEmail(holder)) {
      throw new ConflictException({
        code: AuthErrorCode.EMAIL_ALREADY_REGISTERED,
        message: 'Cette adresse a déjà un compte',
      });
    }
    await this.assertMailAvailable();
    const passwordHash = await this.passwords.hash(dto.password);
    const named = await this.prisma.user.update({
      where: { id: user.id },
      data: { displayName: dto.displayName },
    });
    const token = await this.emailTokens.create(
      user.id,
      'VERIFY_EMAIL',
      VERIFY_EMAIL_TTL_MS,
      passwordHash,
      { email: dto.email },
    );
    if (!token) {
      throw new HttpException(
        {
          code: AuthErrorCode.TOO_MANY_REQUESTS,
          message: 'Un lien vient de partir, patientez une minute',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.mail.sendVerifyEmail({ ...named, email: dto.email }, token);
  }

  /** Le compte invité de cette session, sinon une erreur. */
  async assertGuest(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException({
        code: AuthErrorCode.UNAUTHENTICATED,
        message: 'Compte introuvable',
      });
    }
    if (!isGuest(user)) {
      throw new ConflictException({
        code: GuestErrorCode.NOT_A_GUEST,
        message: 'Ce compte a déjà une adresse',
      });
    }
    return user;
  }

  /**
   * Clic sur le lien de vérification : active le compte et ouvre une session.
   * Lien qui porte une adresse : un invité qui crée son compte (claimGuest).
   */
  async verifyEmail(rawToken: string, userAgent?: string): Promise<Session> {
    const pending = await this.emailTokens.find(rawToken, 'VERIFY_EMAIL');
    if (pending?.email) {
      return this.confirmGuestClaim(pending.id, pending.userId, userAgent);
    }
    const token = await this.emailTokens.consume(rawToken, 'VERIFY_EMAIL');
    if (!token) throw invalidToken();

    const user = await this.prisma.user.update({
      where: { id: token.userId },
      data: {
        emailVerifiedAt: new Date(),
        // Le mot de passe retenu est celui de l'inscription qui a produit ce lien.
        ...(token.passwordHash ? { passwordHash: token.passwordHash } : {}),
      },
    });
    return this.openSession(user, userAgent);
  }

  async login(dto: LoginRequest, userAgent?: string): Promise<Session> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    const valid = await this.passwords.verify(
      user?.passwordHash ?? null,
      dto.password,
    );
    if (!user || !valid) {
      throw new UnauthorizedException({
        code: AuthErrorCode.INVALID_CREDENTIALS,
        message: 'Email ou mot de passe incorrect',
      });
    }
    if (!user.emailVerifiedAt) {
      // Révélé seulement à qui connaît le bon mot de passe.
      throw new ForbiddenException({
        code: AuthErrorCode.EMAIL_NOT_VERIFIED,
        message: 'Adresse email pas encore confirmée',
      });
    }
    return this.openSession(user, userAgent);
  }

  /** Échange un refresh token contre un nouveau couple (rotation). */
  async refresh(rawToken: string, userAgent?: string): Promise<Session> {
    const result = await this.refreshTokens.rotate(rawToken, userAgent);
    if (!result.ok) {
      throw new UnauthorizedException({
        code: AuthErrorCode.UNAUTHENTICATED,
        message: 'Session expirée',
      });
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: result.userId },
    });
    return {
      accessToken: await this.signAccessToken(user.id, result.authTime),
      refreshToken: result.token,
      user: toAuthUser(user),
    };
  }

  logout(rawToken: string): Promise<void> {
    return this.refreshTokens.revoke(rawToken);
  }

  async forgotPassword(email: string): Promise<void> {
    await this.assertMailAvailable();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) return;
    const token = await this.emailTokens.create(
      user.id,
      'RESET_PASSWORD',
      RESET_PASSWORD_TTL_MS,
    );
    if (token) await this.mail.sendResetPassword(user, token);
  }

  /**
   * Nouveau mot de passe via le lien reçu par email. Le clic prouve l'accès à la
   * boîte mail : l'adresse est considérée vérifiée. Toutes les sessions sont fermées.
   */
  async resetPassword(dto: ResetPasswordRequest): Promise<void> {
    const passwordHash = await this.passwords.hash(dto.password);
    const token = await this.emailTokens.consume(dto.token, 'RESET_PASSWORD');
    if (!token) throw invalidToken();

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: token.userId },
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      },
    });
    // Un changement d'adresse demandé avec l'ancien mot de passe tombe aussi.
    await this.emailTokens.invalidate(user.id, 'CHANGE_EMAIL');
    await this.refreshTokens.revokeAllForUser(user.id);
  }

  /**
   * Ajout d'un mot de passe à un compte qui n'en avait pas (Google), via le lien
   * reçu par email. Le mot de passe est choisi ici, par la personne qui a ouvert
   * la boîte mail, jamais repris de l'inscription qui a déclenché l'envoi.
   */
  async confirmLinkPassword(
    dto: ResetPasswordRequest,
    userAgent?: string,
  ): Promise<Session> {
    const passwordHash = await this.passwords.hash(dto.password);
    const token = await this.emailTokens.consume(dto.token, 'LINK_PASSWORD');
    if (!token) throw invalidToken();

    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: token.userId },
    });
    const user = await this.prisma.user.update({
      where: { id: current.id },
      data: {
        passwordHash,
        emailVerifiedAt: current.emailVerifiedAt ?? new Date(),
      },
    });
    return this.openSession(user, userAgent);
  }

  /**
   * L'invité a ouvert le lien reçu à sa nouvelle adresse : elle devient celle
   * du compte, avec le mot de passe choisi. Ses groupes, titres et avis
   * restent tels quels. Un compte jamais confirmé qui occupait l'adresse est
   * supprimé (le clic prouve l'accès à la boîte) ; un compte actif, non.
   */
  private async confirmGuestClaim(
    tokenId: string,
    userId: string,
    userAgent?: string,
  ): Promise<Session> {
    const user = await this.prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'user-email:' + userId}))`;
        const now = new Date();
        const { count } = await tx.emailToken.updateMany({
          where: { id: tokenId, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        });
        if (count === 0) throw invalidToken();
        const token = await tx.emailToken.findUniqueOrThrow({
          where: { id: tokenId },
        });
        await tx.emailToken.updateMany({
          where: { userId, type: 'VERIFY_EMAIL', usedAt: null },
          data: { usedAt: now },
        });
        const guest = await tx.user.findUnique({ where: { id: userId } });
        // Déjà devenu un vrai compte (autre lien, Google) : ce lien ne sert plus.
        if (!guest || !isGuest(guest) || !token.email) throw invalidToken();

        const holder = await tx.user.findUnique({
          where: { email: token.email },
        });
        if (holder) {
          if (holdsEmail(holder)) throw emailTaken();
          await tx.user.delete({ where: { id: holder.id } });
        }
        return tx.user.update({
          where: { id: userId },
          data: {
            email: token.email,
            passwordHash: token.passwordHash,
            emailVerifiedAt: now,
            inactivityWarnedAt: null,
          },
        });
      })
      .catch((error: unknown) => {
        // Inscription ou autre compte vers la même adresse au même instant.
        if (isUniqueViolation(error)) throw emailTaken();
        throw error;
      });
    return this.openSession(user, userAgent);
  }

  /**
   * Refuse les demandes qui envoient un email quand le quota du jour est
   * épuisé, pour que la personne le sache au lieu d'attendre un email qui
   * ne viendra pas. Vérifié avant de regarder le compte : même réponse pour
   * tout le monde.
   */
  private async assertMailAvailable(): Promise<void> {
    if (await this.mailQuota.isExhausted()) {
      throw new ServiceUnavailableException({
        code: AuthErrorCode.MAIL_QUOTA_EXCEEDED,
        message: "Trop d'emails envoyés aujourd'hui, réessayez demain",
      });
    }
  }

  private async sendVerification(user: User, passwordHash?: string) {
    const token = await this.emailTokens.create(
      user.id,
      'VERIFY_EMAIL',
      VERIFY_EMAIL_TTL_MS,
      passwordHash,
    );
    if (token) await this.mail.sendVerifyEmail(user, token);
  }

  /** Ouvre une session (JWT + refresh token) pour un utilisateur déjà authentifié. */
  async openSession(user: User, userAgent?: string): Promise<Session> {
    return {
      accessToken: await this.signAccessToken(user.id, new Date()),
      refreshToken: await this.refreshTokens.issue(user.id, userAgent),
      user: toAuthUser(user),
    };
  }

  /**
   * `auth_time` (claim standard OpenID) : heure de la connexion, conservée au
   * fil des rafraîchissements. Les actions sensibles exigent une connexion
   * récente quand aucun mot de passe ne peut être redemandé.
   */
  private signAccessToken(userId: string, authTime: Date) {
    return this.jwt.signAsync({
      sub: userId,
      auth_time: Math.floor(authTime.getTime() / 1000),
    });
  }
}

/**
 * Compte qui « tient » son adresse : vérifié, ou créé par Google. Un compte
 * jamais confirmé ne la tient pas (voir CredentialsService).
 */
export const holdsEmail = (user: Pick<User, 'emailVerifiedAt' | 'googleId'>) =>
  user.emailVerifiedAt !== null || user.googleId !== null;

function emailTaken() {
  return new ConflictException({
    code: AuthErrorCode.EMAIL_ALREADY_REGISTERED,
    message: 'Cette adresse a déjà un compte',
  });
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}
