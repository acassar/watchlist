import { decodeEntities, parsePageMetadata } from './page-metadata.js';

describe('parsePageMetadata', () => {
  const page = 'https://exemple.fr/films/dune';

  it('préfère Open Graph au <title>', () => {
    const html = `<html><head>
      <title>Dune | Exemple</title>
      <meta content="Dune : deuxième partie" property="og:title" />
      <meta property='og:site_name' content='Exemple'>
      <meta property="og:image" content="/affiches/dune.jpg">
    </head><body><meta property="og:title" content="piège"></body></html>`;
    expect(parsePageMetadata(html, page)).toEqual({
      title: 'Dune : deuxième partie',
      siteName: 'Exemple',
      imageUrl: 'https://exemple.fr/affiches/dune.jpg',
    });
  });

  it('se rabat sur twitter:title puis <title>, entités décodées', () => {
    expect(
      parsePageMetadata(
        '<title>\n  Tom &amp; Jerry &#8211; &#x1F431;\n</title>',
        page,
      ).title,
    ).toBe('Tom & Jerry – 🐱');
    expect(
      parsePageMetadata(
        '<meta name="twitter:title" content="Oui"><title>Non</title>',
        page,
      ).title,
    ).toBe('Oui');
  });

  it('ignore les balises dans les scripts et commentaires', () => {
    const html =
      '<!-- <meta property="og:title" content="non"> --><script>"<title>non</title>"</script><title>oui</title>';
    expect(parsePageMetadata(html, page).title).toBe('oui');
  });

  it('refuse une image qui n’est pas en https', () => {
    expect(
      parsePageMetadata(
        '<meta property="og:image" content="http://cdn.exemple.fr/a.jpg">',
        page,
      ).imageUrl,
    ).toBeNull();
    expect(
      parsePageMetadata(
        '<meta property="og:image" content="javascript:alert(1)">',
        page,
      ).imageUrl,
    ).toBeNull();
  });

  it('coupe un titre trop long et renvoie null sans rien', () => {
    const long = parsePageMetadata(`<title>${'a'.repeat(300)}</title>`, page);
    expect(long.title).toHaveLength(200);
    expect(long.title!.endsWith('…')).toBe(true);
    expect(parsePageMetadata('<p>rien</p>', page)).toEqual({
      title: null,
      siteName: null,
      imageUrl: null,
    });
  });

  it('laisse une entité inconnue telle quelle', () => {
    expect(decodeEntities('a &inconnu; b &#0;')).toBe('a &inconnu; b &#0;');
  });
});

describe('parsePageMetadata face à une page piégée', () => {
  const page = 'https://exemple.fr/';
  const size = 512 * 1024;

  it.each([
    ['commentaires jamais fermés', '<!--'],
    ['scripts jamais fermés', '<script'],
    ['<meta sans >', '<meta'],
    ['<title> sans fin', '<title>'],
  ])('%s : lu en un passage', (_name, unit) => {
    const started = Date.now();
    parsePageMetadata(unit.repeat(size / unit.length), page);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('attribut géant sans « = » : lu en un passage', () => {
    const started = Date.now();
    parsePageMetadata(`<meta ${'a'.repeat(size)}><title>ok</title>`, page);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('un commentaire jamais fermé masque la suite', () => {
    expect(
      parsePageMetadata(
        '<title>oui</title><!-- <meta property="og:title" content="non">',
        page,
      ).title,
    ).toBe('oui');
  });
});
