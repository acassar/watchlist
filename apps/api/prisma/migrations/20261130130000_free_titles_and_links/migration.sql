-- Titres libres (MANUAL, sans lien) et simples liens (LINK).
ALTER TYPE "media_source" ADD VALUE 'LINK';

ALTER TABLE "media_items" ALTER COLUMN "url" DROP NOT NULL;
