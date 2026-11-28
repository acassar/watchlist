import { z } from 'zod';
import { localeSchema, type Locale } from './locale.js';

/**
 * Contrats de l'authentification par email, partagés par le front (validation
 * des formulaires) et l'API (validation des requêtes).
 *
 * Les messages d'erreur sont des clés i18n (`validation.*`) : le front les
 * traduit, l'API les renvoie telles quelles dans `issues`.
 */

export const PASSWORD_MIN_LENGTH = 8;
/** Borne haute : un mot de passe énorme coûterait cher à hacher (DoS). */
export const PASSWORD_MAX_LENGTH = 128;
export const DISPLAY_NAME_MAX_LENGTH = 50;

/** Email normalisé : espaces retirés et minuscules, pour une unicité fiable en base. */
export const emailSchema = z
  .string({ error: 'validation.required' })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .email({ error: 'validation.email' })
      .max(254, { error: 'validation.email' }),
  );

/** Mot de passe à la création ou au changement. */
export const newPasswordSchema = z
  .string({ error: 'validation.required' })
  .min(PASSWORD_MIN_LENGTH, { error: 'validation.passwordTooShort' })
  .max(PASSWORD_MAX_LENGTH, { error: 'validation.passwordTooLong' });

export const displayNameSchema = z
  .string({ error: 'validation.required' })
  .trim()
  .min(1, { error: 'validation.required' })
  .max(DISPLAY_NAME_MAX_LENGTH, { error: 'validation.displayNameTooLong' });

/** Jeton reçu par email (vérification, réinitialisation, ajout de mot de passe). */
export const emailTokenSchema = z
  .string({ error: 'validation.required' })
  .min(1, { error: 'validation.required' })
  .max(200, { error: 'validation.invalidToken' });

export const registerRequestSchema = z.object({
  email: emailSchema,
  password: newPasswordSchema,
  displayName: displayNameSchema,
  /** Langue de l'écran d'inscription : celle des emails envoyés ensuite. */
  locale: localeSchema.optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  // À la connexion on ne revalide pas les règles de création : seulement la borne haute.
  password: z
    .string({ error: 'validation.required' })
    .min(1, { error: 'validation.required' })
    .max(PASSWORD_MAX_LENGTH, { error: 'validation.passwordTooLong' }),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const emailOnlyRequestSchema = z.object({ email: emailSchema });
export type EmailOnlyRequest = z.infer<typeof emailOnlyRequestSchema>;

export const tokenRequestSchema = z.object({ token: emailTokenSchema });
export type TokenRequest = z.infer<typeof tokenRequestSchema>;

export const resetPasswordRequestSchema = z.object({
  token: emailTokenSchema,
  password: newPasswordSchema,
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;

/** Mot de passe actuel retapé (réglages) : seulement la borne haute. */
const currentPasswordSchema = z
  .string({ error: 'validation.required' })
  .min(1, { error: 'validation.required' })
  .max(PASSWORD_MAX_LENGTH, { error: 'validation.passwordTooLong' });

/** Réglages : changer de mot de passe en connaissant l'actuel. */
export const changePasswordRequestSchema = z.object({
  currentPassword: currentPasswordSchema,
  newPassword: newPasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

/** Réglages : demander à changer d'adresse (lien envoyé à la nouvelle). */
export const changeEmailRequestSchema = z.object({
  newEmail: emailSchema,
  password: currentPasswordSchema,
});
export type ChangeEmailRequest = z.infer<typeof changeEmailRequestSchema>;

/** Changements d'adresse confirmés autorisés sur EMAIL_CHANGE_WINDOW_DAYS. */
export const EMAIL_CHANGE_MAX = 2;
export const EMAIL_CHANGE_WINDOW_DAYS = 30;

/** Utilisateur tel que le voit le front. */
export interface AuthUser {
  id: string;
  /** Null pour un compte invité (voir guest.ts). */
  email: string | null;
  /** Compte invité : sans adresse, supprimé après 30 jours sans visite. */
  guest: boolean;
  displayName: string;
  emailVerified: boolean;
  /** Faux pour un compte créé avec Google sans mot de passe. */
  hasPassword: boolean;
  /** Langue choisie (interface et emails). */
  locale: Locale;
}

/** Réponse des routes qui ouvrent une session (connexion, refresh, vérification). */
export interface AuthResponse {
  /** JWT court (15 min), gardé en mémoire par le front, jamais en localStorage. */
  accessToken: string;
  user: AuthUser;
}

/** Codes d'erreur stables, pour que le front affiche le bon message. */
export const AuthErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  INVALID_TOKEN: 'INVALID_TOKEN',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  /** Inscription avec l'adresse d'un compte actif : se connecter à la place. */
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  /** Quota d'emails du jour atteint : réessayer demain (ou passer par Google). */
  MAIL_QUOTA_EXCEEDED: 'MAIL_QUOTA_EXCEEDED',
  /** Changement d'adresse demandé vers l'adresse actuelle. */
  SAME_EMAIL: 'SAME_EMAIL',
  /** Déjà EMAIL_CHANGE_MAX changements d'adresse sur la période. */
  EMAIL_CHANGE_LIMIT: 'EMAIL_CHANGE_LIMIT',
  /** Compte sans mot de passe (Google) : action réservée aux comptes email. */
  NO_PASSWORD: 'NO_PASSWORD',
  /** Ancienne adresse reprise entre-temps par un autre compte actif. */
  EMAIL_TAKEN: 'EMAIL_TAKEN',
} as const;
export type AuthErrorCode = (typeof AuthErrorCode)[keyof typeof AuthErrorCode];

/** Corps des réponses d'erreur de l'API. */
export interface ApiError {
  statusCode: number;
  code: string;
  message: string;
  issues?: { path: string; message: string }[];
}

/** Moyens de connexion activés sur ce serveur (le bouton Google n'apparaît que s'il est configuré). */
export interface AuthProviders {
  google: boolean;
}

/**
 * Échecs de la connexion Google. L'API redirige vers `/login?error=<code>` :
 * le front affiche le message correspondant.
 */
export const GoogleErrorCode = {
  /** L'utilisateur a annulé sur l'écran de Google. */
  CANCELLED: 'google_cancelled',
  /** Google ne garantit pas que l'adresse appartient à ce compte Google. */
  EMAIL_NOT_VERIFIED: 'google_email_not_verified',
  /** Le compte Canapact de cette adresse est déjà lié à un autre compte Google. */
  ACCOUNT_CONFLICT: 'google_account_conflict',
  /**
   * Invité qui crée son compte avec Google : ce compte Google (ou son adresse)
   * a déjà un compte Canapact. La liste d'invité ne peut pas y être fusionnée.
   */
  GUEST_CONFLICT: 'google_guest_conflict',
  /** Tout le reste : lien expiré, état invalide, Google injoignable… */
  FAILED: 'google_failed',
} as const;
export type GoogleErrorCode =
  (typeof GoogleErrorCode)[keyof typeof GoogleErrorCode];

export function isGoogleErrorCode(value: unknown): value is GoogleErrorCode {
  return (
    typeof value === 'string' &&
    (Object.values(GoogleErrorCode) as string[]).includes(value)
  );
}

/**
 * Chemin interne vers lequel revenir après connexion. Refuse tout ce qui
 * pourrait sortir du site (`//autre.site`, `/\\autre.site`, URL absolue) :
 * pas de redirection ouverte.
 */
export function safeRedirectPath(value: unknown): string {
  return typeof value === 'string' &&
    value.length <= 2000 &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.startsWith('/\\') &&
    // Caractères de contrôle (dont tab / retour ligne que les navigateurs ignorent).
    !hasControlCharacter(value)
    ? value
    : '/';
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
