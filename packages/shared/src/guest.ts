import { z } from 'zod';
import { displayNameSchema, emailSchema, newPasswordSchema } from './auth.js';
import { localeSchema } from './locale.js';

/**
 * Mode invité : un compte créé en un clic, sans adresse email. Il garde ses
 * données tant qu'il revient sur cet appareil ; il peut ensuite devenir un vrai
 * compte (email + mot de passe, ou Google) sans rien perdre.
 *
 * - Il a d'office une liste perso (groupe d'une seule personne, `personal`).
 * - Il peut rejoindre un groupe, pas en créer.
 * - Sans visite pendant GUEST_INACTIVE_DAYS jours, il est supprimé (aucune
 *   adresse pour le prévenir : c'est annoncé dans l'app).
 */
export const GUEST_INACTIVE_DAYS = 30;

/** Création d'un compte invité. Sans prénom : « Invité » / « Guest ». */
export const createGuestRequestSchema = z.object({
  displayName: displayNameSchema.optional(),
  locale: localeSchema.optional(),
});
export type CreateGuestRequest = z.infer<typeof createGuestRequestSchema>;

/**
 * Invité qui crée son compte avec une adresse : un lien de confirmation part
 * à cette adresse, et le compte ne change qu'au clic.
 */
export const claimGuestRequestSchema = z.object({
  email: emailSchema,
  password: newPasswordSchema,
  displayName: displayNameSchema,
});
export type ClaimGuestRequest = z.infer<typeof claimGuestRequestSchema>;

/** Prénom affiché aux autres membres (invité qui rejoint un groupe, réglages). */
export const updateDisplayNameRequestSchema = z.object({
  displayName: displayNameSchema,
});
export type UpdateDisplayNameRequest = z.infer<
  typeof updateDisplayNameRequestSchema
>;

/** Nom donné au compte invité et à sa liste perso, selon la langue. */
export const GUEST_DEFAULTS = {
  fr: { displayName: 'Invité', listName: 'Ma liste' },
  en: { displayName: 'Guest', listName: 'My list' },
} as const;

export const GuestErrorCode = {
  /** Action qui demande un vrai compte (créer un groupe…). */
  ACCOUNT_REQUIRED: 'ACCOUNT_REQUIRED',
  /** Réservé à un compte invité (création de compte sur un compte déjà complet). */
  NOT_A_GUEST: 'NOT_A_GUEST',
} as const;
export type GuestErrorCode =
  (typeof GuestErrorCode)[keyof typeof GuestErrorCode];
