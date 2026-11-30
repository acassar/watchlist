import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import {
  HttpPageFetcher,
  isFetchableUrl,
  isPublicAddress,
  readBody,
} from './page-fetcher.js';

describe('garde-fous de lecture des pages (SSRF)', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fd00::1',
  ])('refuse %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'])(
    'accepte %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    ['https://exemple.fr/a', true],
    ['http://exemple.fr/a', true],
    ['https://exemple.fr:443/a', true],
    ['https://exemple.fr:8443/a', false],
    ['http://localhost/a', false],
    ['http://127.0.0.1/a', false],
    ['http://[::1]/a', false],
    ['http://imprimante.local/a', false],
    ['https://user:mdp@exemple.fr/', false],
    ['ftp://exemple.fr/a', false],
  ])('%s → %s', (url, expected) => {
    expect(isFetchableUrl(new URL(url))).toBe(expected);
  });

  it('ne lit jamais une adresse locale', async () => {
    expect(await new HttpPageFetcher().fetch('http://127.0.0.1/')).toBeNull();
  });
});

describe('lecture du corps', () => {
  let server: http.Server;

  async function bodyFrom(
    handler: (res: ServerResponse) => void,
    timeoutMs = 2000,
  ): Promise<string> {
    server = http.createServer((_req, res) => handler(res));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/`, { signal }, resolve)
        .on('error', reject);
    });
    return (await readBody(response)).toString();
  }

  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  it('page compressée qui ne finit jamais : rend ce qui a été lu au délai', async () => {
    const body = await bodyFrom((res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      const gzip = zlib.createGzip();
      gzip.pipe(res);
      gzip.write('<title>Lent</title>');
      gzip.flush();
    }, 300);
    expect(body).toBe('<title>Lent</title>');
  });

  it('page non compressée qui ne finit jamais : idem', async () => {
    const body = await bodyFrom((res) => {
      res.writeHead(200);
      res.write('<title>Lent</title>');
    }, 300);
    expect(body).toBe('<title>Lent</title>');
  });

  it('bombe de décompression : coupée à 512 Ko', async () => {
    const body = await bodyFrom((res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      res.end(zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024, 'a')));
    });
    expect(body.length).toBe(512 * 1024);
  });
});
