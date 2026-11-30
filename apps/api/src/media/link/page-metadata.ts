import { MEDIA_URL_MAX_LENGTH, TITLE_MAX_LENGTH } from '@watchlist/shared';

/** Ce qu'une page dit d'elle-même (balises Open Graph, Twitter, <title>). */
export interface PageMetadata {
  title: string | null;
  siteName: string | null;
  /** Image en https uniquement, adresse absolue. */
  imageUrl: string | null;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  agrave: 'à',
  ccedil: 'ç',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const point =
        code[1] === 'x' || code[1] === 'X'
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
  });
}

function clean(value: string | undefined, max: number): string | null {
  if (!value) return null;
  const text = decodeEntities(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(
    /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    result[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return result;
}

function absoluteHttpsUrl(value: string | null, base: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && url.href.length <= MEDIA_URL_MAX_LENGTH
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/**
 * Lecture volontairement simple (pas de parseur HTML complet) : seules les
 * balises <meta> et <title> du <head> comptent.
 */
export function parsePageMetadata(html: string, pageUrl: string): PageMetadata {
  const headEnd = html.search(/<\/head\s*>|<body[\s>]/i);
  const head = headEnd === -1 ? html : html.slice(0, headEnd);
  // Les scripts et commentaires peuvent contenir de fausses balises.
  const markup = head
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');

  const meta = new Map<string, string>();
  for (const [tag] of markup.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (key && attrs.content !== undefined && !meta.has(key)) {
      meta.set(key, attrs.content);
    }
  }
  const titleTag = markup.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];

  return {
    title: clean(
      meta.get('og:title') ?? meta.get('twitter:title') ?? titleTag,
      TITLE_MAX_LENGTH,
    ),
    siteName: clean(meta.get('og:site_name'), 100),
    imageUrl: absoluteHttpsUrl(
      decodeEntities(
        meta.get('og:image:secure_url') ??
          meta.get('og:image') ??
          meta.get('og:image:url') ??
          meta.get('twitter:image') ??
          '',
      ).trim() || null,
      pageUrl,
    ),
  };
}
