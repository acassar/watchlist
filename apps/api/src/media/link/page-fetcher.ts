import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import zlib from 'node:zlib';

/** Page HTML lue, après redirections. */
export interface FetchedPage {
  /** Adresse finale (après redirections). */
  url: string;
  html: string;
}

/**
 * Lit une page web pour en tirer un titre. Injecté (jeton PAGE_FETCHER) pour
 * que les tests le remplacent sans réseau.
 */
export interface PageFetcher {
  /** Null si la page ne répond pas, n'est pas du HTML ou est interdite. */
  fetch(url: string): Promise<FetchedPage | null>;
}

export const PAGE_FETCHER = Symbol('PAGE_FETCHER');

const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 4;
/** Le <head> d'une page suffit : on n'en lit jamais plus. */
const MAX_BYTES = 512 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (compatible; CanapactBot/1.0; +https://canapact.fr)';

/**
 * Adresses qu'un lien collé ne doit jamais atteindre depuis le serveur :
 * réseau local, boucle locale, métadonnées du cloud (169.254.169.254)… Sans
 * ce filtre, coller « http://localhost:5432 » ferait sonder le serveur
 * lui-même (SSRF).
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  // ::, ::1 et adresses IPv4 compatibles. Les adresses IPv4 mappées
  // (::ffff:127.0.0.1) sont comparées par BlockList aux règles IPv4.
  ['::', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  // 6to4 et Teredo embarquent une adresse IPv4 quelconque.
  ['2002::', 16],
  ['2001::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

class BlockedAddressError extends Error {
  readonly code = 'EBLOCKED';
}

/**
 * Résolution DNS qui refuse les adresses privées. Elle sert à la connexion
 * elle-même : un nom qui change d'adresse entre la vérification et la
 * connexion (DNS rebinding) ne passe donc pas.
 */
function safeLookup(
  hostname: string,
  options: { family?: number | string; all?: boolean },
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    const list = addresses.filter(
      (a) => !options.family || Number(options.family) === a.family,
    );
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) {
      return callback(new BlockedAddressError(`${hostname} bloqué`), '');
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

/** http(s) sur le port standard uniquement, et jamais une IP privée écrite en clair. */
export function isFetchableUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80')) {
    return false;
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isPublicAddress(host);
  return host.includes('.') && !host.endsWith('.local');
}

function charsetOf(contentType: string | undefined, head: Buffer): string {
  const fromHeader = contentType?.match(/charset=["']?([\w-]+)/i)?.[1];
  if (fromHeader) return fromHeader;
  const sniff = head.subarray(0, 2048).toString('latin1');
  return (
    sniff.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8'
  ).toLowerCase();
}

function decode(body: Buffer, contentType: string | undefined): string {
  try {
    return new TextDecoder(charsetOf(contentType, body)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

/**
 * Corps décompressé, coupé à MAX_BYTES (le début de la page suffit). Se termine
 * toujours : fin normale, page tronquée, mal compressée ou coupée par le délai
 * (la réponse est alors détruite sans que le décompresseur le sache : on
 * écoute donc aussi la réponse elle-même).
 */
export function readBody(response: IncomingMessage): Promise<Buffer> {
  const encoding = String(response.headers['content-encoding'] ?? '')
    .trim()
    .toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? zlib.createGunzip()
      : encoding === 'deflate'
        ? zlib.createInflate()
        : encoding === 'br'
          ? zlib.createBrotliDecompress()
          : null;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    // Page tronquée ou mal compressée : on garde ce qui a été lu.
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      response.destroy();
      decoder?.destroy();
      if (error && !chunks.length) reject(error);
      else resolve(Buffer.concat(chunks).subarray(0, MAX_BYTES));
    };
    const stream = decoder ? response.pipe(decoder) : response;
    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= MAX_BYTES) finish();
    });
    stream.on('end', () => finish());
    stream.on('error', finish);
    if (decoder) response.on('error', finish);
    response.on('close', () => {
      if (!response.complete) finish(new Error('Réponse interrompue'));
    });
  });
}

/** Lecture réelle, avec les garde-fous ci-dessus. */
export class HttpPageFetcher implements PageFetcher {
  async fetch(url: string): Promise<FetchedPage | null> {
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    let current = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isFetchableUrl(current)) return null;
      const response = await this.request(current, deadline);
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.destroy();
        current = new URL(location, current);
        continue;
      }
      const type = response.headers['content-type'];
      if (
        status < 200 ||
        status >= 300 ||
        !/^\s*(text\/html|application\/xhtml\+xml)/i.test(type ?? '')
      ) {
        response.destroy();
        return null;
      }
      const body = await readBody(response);
      return { url: current.href, html: decode(body, type) };
    }
    return null;
  }

  private request(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
    const client = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const request = client.get(
        url,
        {
          lookup: safeLookup as never,
          signal,
          headers: {
            'user-agent': USER_AGENT,
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
            'accept-language': 'fr,en;q=0.8',
            'accept-encoding': 'gzip, deflate, br',
          },
        },
        resolve,
      );
      request.on('error', reject);
    });
  }
}
