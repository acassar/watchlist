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
    // Le nom commence à une limite : sinon un long mot sans « = » ferait
    // repartir l'expression de chacune de ses lettres (temps quadratique).
    /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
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

/** `text` sans les blocs `open`…`close` ; un bloc jamais fermé coupe la suite. */
function stripBlocks(text: string, open: string, close: string): string {
  const lower = text.toLowerCase();
  let result = '';
  let from = 0;
  for (;;) {
    const start = lower.indexOf(open, from);
    if (start === -1) return result + text.slice(from);
    result += text.slice(from, start);
    const end = lower.indexOf(close, start + open.length);
    if (end === -1) return result;
    from = end + close.length;
  }
}

/** Balises `<meta …>` dans l'ordre. */
function* metaTags(markup: string, lower: string): Generator<string> {
  let from = 0;
  for (;;) {
    const start = lower.indexOf('<meta', from);
    if (start === -1) return;
    const end = lower.indexOf('>', start);
    if (end === -1) return;
    from = end + 1;
    // <meta suivi d'une lettre : une autre balise (<metadata>…).
    if (/[\w-]/.test(lower[start + 5] ?? '')) continue;
    yield markup.slice(start, from);
  }
}

function titleText(markup: string, lower: string): string | undefined {
  const start = lower.indexOf('<title');
  if (start === -1) return undefined;
  const open = lower.indexOf('>', start);
  if (open === -1) return undefined;
  const end = lower.indexOf('</title', open);
  return end === -1 ? undefined : markup.slice(open + 1, end);
}

/**
 * Lecture volontairement simple (pas de parseur HTML complet) : seules les
 * balises <meta> et <title> du <head> comptent. Tout est fait en un passage
 * (indexOf), sans expression régulière qui pourrait repartir de chaque
 * position : une page piégée (des milliers de « <!-- » jamais fermés)
 * bloquerait sinon le serveur pendant des dizaines de secondes.
 */
export function parsePageMetadata(html: string, pageUrl: string): PageMetadata {
  const headEnd = html.search(/<\/head\s*>|<body[\s>]/i);
  const head = headEnd === -1 ? html : html.slice(0, headEnd);
  // Les scripts et commentaires peuvent contenir de fausses balises.
  const markup = stripBlocks(
    stripBlocks(head, '<!--', '-->'),
    '<script',
    '</script',
  );
  const lower = markup.toLowerCase();

  const meta = new Map<string, string>();
  for (const tag of metaTags(markup, lower)) {
    const attrs = attributes(tag);
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (key && attrs.content !== undefined && !meta.has(key)) {
      meta.set(key, attrs.content);
    }
  }
  const titleTag = titleText(markup, lower);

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
