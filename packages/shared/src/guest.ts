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
  /** Ticket de transfert expiré, ou compte invité déjà supprimé. */
  TRANSFER_INVALID: 'TRANSFER_INVALID',
  /** Transfert sans groupe alors que le compte en a au moins un. */
  TRANSFER_GROUP_REQUIRED: 'TRANSFER_GROUP_REQUIRED',
} as const;
export type GuestErrorCode =
  (typeof GuestErrorCode)[keyof typeof GuestErrorCode];

/**
 * Transfert de la liste d'un invité vers un compte existant. L'invité demande
 * un ticket (court, signé) avant de se connecter ; une fois connecté au
 * compte, il choisit les titres à garder. Le compte invité est ensuite
 * supprimé, avec ce qui n'a pas été repris.
 */
export const GUEST_TRANSFER_TTL_MINUTES = 30;

export interface GuestTransferTicket {
  ticket: string;
}

const ticketSchema = z
  .string({ error: 'validation.required' })
  .min(1, { error: 'validation.required' })
  .max(2000, { error: 'validation.invalidToken' });

export const guestTransferPreviewRequestSchema = z.object({
  ticket: ticketSchema,
});
export type GuestTransferPreviewRequest = z.infer<
  typeof guestTransferPreviewRequestSchema
>;

/** Ce qu'on propose de reprendre, et où. */
export interface GuestTransferPreview {
  /** Titres en cours de la liste perso de l'invité. */
  titles: {
    id: string;
    title: string;
    author: string | null;
    thumbnailUrl: string | null;
    unavailable: boolean;
    /** Groupes du compte qui ont déjà ce titre (il y sera sauté). */
    alreadyIn: string[];
  }[];
  /** Groupes du compte où les verser (vide : une liste perso sera créée). */
  groups: {
    id: string;
    name: string;
    activeTitleCount: number;
  }[];
}

export const guestTransferRequestSchema = z.object({
  ticket: ticketSchema,
  /** Groupe du compte ; null quand le compte n'a aucun groupe. */
  groupId: z.uuid({ error: 'validation.invalid' }).nullable(),
  /** Titres à reprendre (vide : ne rien garder). */
  titleIds: z
    .array(z.uuid({ error: 'validation.invalid' }))
    .max(200, { error: 'validation.invalid' }),
});
export type GuestTransferRequest = z.infer<typeof guestTransferRequestSchema>;

export interface GuestTransferResult {
  /** Titres ajoutés au groupe choisi. */
  imported: number;
  /** Déjà dans le groupe. */
  skipped: number;
}
