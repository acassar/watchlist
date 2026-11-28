-- Comptes invités : sans adresse email jusqu'à ce qu'ils deviennent de vrais comptes.
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;

-- Liste perso d'un compte invité (hors limite de groupes par personne).
ALTER TABLE "groups" ADD COLUMN "personal" BOOLEAN NOT NULL DEFAULT false;
