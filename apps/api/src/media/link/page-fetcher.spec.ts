import {
  HttpPageFetcher,
  isFetchableUrl,
  isPublicAddress,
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
