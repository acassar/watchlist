import {
  BadGatewayException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TitleErrorCode, type MediaInfo } from '@watchlist/shared';
import type { MediaItem } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MediaNotFoundError,
  MediaUnavailableError,
  type MediaSource,
} from './media-source.js';
import { MediaSourceRegistry } from './media-source.registry.js';

const DAY_MS = 24 * 3600 * 1000;

/**
 * Les règles de l'API YouTube interdisent de garder ses données plus de
 * 30 jours sans les rafraîchir. Deux seuils, avec de la marge :
 * - au-delà de 28 jours, un aperçu ou un ajout redemande au service ;
 * - au-delà de 29 jours, MediaRefreshService rafraîchit les titres encore
 *   dans une liste et supprime les autres. Le jour d'écart évite de supprimer
 *   une entrée qu'un ajout vient de lire dans le cache.
 */
export const MEDIA_CACHE_MAX_AGE_MS = 28 * DAY_MS;
export const MEDIA_STORAGE_MAX_AGE_MS = 29 * DAY_MS;

function notFound(): NotFoundException {
  return new NotFoundException({
    code: TitleErrorCode.MEDIA_NOT_FOUND,
    message: 'Titre introuvable ou privé',
  });
}

export function toMediaInfo(item: MediaItem): MediaInfo {
  return {
    source: item.source,
    externalId: item.externalId,
    url: item.url,
    title: item.title,
    thumbnailUrl: item.thumbnailUrl,
    author: item.author,
    durationSec: item.durationSec,
    unavailable: item.unavailable,
  };
}

/** Résultat de la lecture d'un lien, avant l'ajout à un groupe. */
export type ResolvedMedia =
  /** Service partagé (YouTube) : entrée du cache, commune à tous les groupes. */
  | { shared: true; item: MediaItem }
  /** Simple lien : métadonnées lues, l'entrée sera créée avec le titre du groupe. */
  | { shared: false; info: MediaInfo };

/**
 * Résout une URL en titre, avec le cache partagé `media_items` : une vidéo
 * ajoutée par plusieurs groupes (ou prévisualisée puis ajoutée) n'est
 * demandée qu'une fois au service.
 */
@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: MediaSourceRegistry,
  ) {}

  /** Aperçu d'un lien, sans rien enregistrer pour un simple lien. */
  async preview(url: string): Promise<MediaInfo> {
    const resolved = await this.resolve(url);
    return resolved.shared ? toMediaInfo(resolved.item) : resolved.info;
  }

  async resolve(url: string): Promise<ResolvedMedia> {
    const source = this.registry.find(url);
    if (!source.shared) {
      return { shared: false, info: await this.fetchInfo(source, url) };
    }
    const externalId = source.extractId(url)!;
    const cached = await this.prisma.mediaItem.findUnique({
      where: { source_externalId: { source: source.type, externalId } },
    });
    // Vidéo marquée indisponible : on redemande toujours (oEmbed, sans quota),
    // pour qu'une vidéo revenue puisse être ajoutée tout de suite.
    if (
      cached &&
      !cached.unavailable &&
      Date.now() - cached.fetchedAt.getTime() < MEDIA_CACHE_MAX_AGE_MS
    ) {
      return { shared: true, item: cached };
    }

    const info = await this.fetchInfo(source, url);
    const data = {
      url: info.url,
      title: info.title,
      thumbnailUrl: info.thumbnailUrl,
      author: info.author,
      durationSec: info.durationSec,
      unavailable: false,
      fetchedAt: new Date(),
    };
    // Upsert natif (INSERT … ON CONFLICT) : deux ajouts simultanés de la même vidéo ne se gênent pas.
    const item = await this.prisma.mediaItem.upsert({
      where: { source_externalId: { source: info.source, externalId } },
      create: { source: info.source, externalId, ...data },
      update: data,
    });
    return { shared: true, item };
  }

  private async fetchInfo(
    source: MediaSource,
    url: string,
  ): Promise<MediaInfo> {
    try {
      return await source.resolve(url);
    } catch (error) {
      if (error instanceof MediaNotFoundError) {
        throw notFound();
      }
      if (error instanceof MediaUnavailableError) {
        throw new BadGatewayException({
          code: TitleErrorCode.MEDIA_UNAVAILABLE,
          message: 'Le service ne répond pas, réessayez plus tard',
        });
      }
      throw error;
    }
  }
}
