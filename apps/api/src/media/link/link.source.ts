import { Logger } from '@nestjs/common';
import { MediaSourceType, type MediaInfo } from '@watchlist/shared';
import type { MediaSource } from '../media-source.js';
import { isFetchableUrl, type PageFetcher } from './page-fetcher.js';
import { parsePageMetadata } from './page-metadata.js';

/** Un aperçu suivi d'un ajout ne relit pas la page. */
const MEMO_TTL_MS = 10 * 60 * 1000;
const MEMO_MAX = 200;

/** Paramètres de pistage retirés : deux partages du même lien sont le même titre. */
const TRACKING_PARAM =
  /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_eid|igsh|igshid)$/i;

/** Lien enregistré : sans ancre ni paramètres de pistage. */
export function normalizeLink(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.hash = '';
  for (const key of Array.from(url.searchParams.keys())) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

/** Nom du site affiché sous le titre, faute d'og:site_name. */
export function siteLabel(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

/**
 * N'importe quel lien http(s) qu'aucune autre source ne reconnaît (à
 * enregistrer en dernier). Le serveur lit la page pour proposer un titre et
 * une image (balises Open Graph) ; la personne peut corriger le titre. Si la
 * page ne répond pas, le titre reste vide et la personne le tape.
 *
 * Les métadonnées ne sont pas partagées entre groupes (`shared: false`) :
 * chaque ajout a sa propre entrée, avec le titre choisi par son groupe.
 */
export class LinkSource implements MediaSource {
  readonly type = MediaSourceType.LINK;
  readonly shared = false;
  private readonly logger = new Logger(LinkSource.name);
  private readonly memo = new Map<string, { at: number; info: MediaInfo }>();

  constructor(
    private readonly pages: PageFetcher,
    /** Image du site affichée (hotlink) ou non. */
    private readonly showImages = true,
  ) {}

  canHandle(url: string): boolean {
    return this.extractId(url) !== null;
  }

  extractId(url: string): string | null {
    return normalizeLink(url);
  }

  async resolve(url: string): Promise<MediaInfo> {
    const link = normalizeLink(url);
    if (!link) throw new Error('Lien non reconnu');
    const memo = this.memo.get(link);
    if (memo && Date.now() - memo.at < MEMO_TTL_MS) return memo.info;

    let title: string | null = null;
    let siteName: string | null = null;
    let imageUrl: string | null = null;
    if (isFetchableUrl(new URL(link))) {
      try {
        const page = await this.pages.fetch(link);
        if (page) {
          ({ title, siteName, imageUrl } = parsePageMetadata(
            page.html,
            page.url,
          ));
        }
      } catch (error) {
        // Page injoignable : pas d'aperçu, la personne tape le titre.
        this.logger.debug(
          `Page illisible (${siteLabel(link)}) : ${String(error)}`,
        );
      }
    }

    const info: MediaInfo = {
      source: this.type,
      externalId: link,
      url: link,
      title: title ?? '',
      author: siteName ?? siteLabel(link),
      thumbnailUrl: this.showImages ? imageUrl : null,
      durationSec: null,
    };
    this.memo.delete(link);
    this.memo.set(link, { at: Date.now(), info });
    if (this.memo.size > MEMO_MAX) {
      this.memo.delete(this.memo.keys().next().value!);
    }
    return info;
  }
}
