import request from 'supertest';
import { GROUP_MAX_ACTIVE_TITLES } from '@watchlist/shared';
import {
  createTestApp,
  createUser,
  resetDatabase,
  type TestApp,
} from './helpers.js';
import {
  PAGE_FETCHER,
  type FetchedPage,
  type PageFetcher,
} from '../src/media/link/page-fetcher.js';
import { MediaRefreshService } from '../src/media/media-refresh.service.js';
import { mockYouTube } from './youtube-mock.js';

type User = Awaited<ReturnType<typeof createUser>>;

const RICK = 'dQw4w9WgXcQ';
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 3600 * 1000);
const CAT = 'J---aiyznGQ';

// Nécessite une base Postgres (`pnpm db:up`) et DATABASE_URL.
describe('Ajout de titres par lien YouTube (e2e)', () => {
  let t: TestApp;
  let adrien: User;
  let camille: User;
  let sam: User;
  let groupId: string;
  let youtube: ReturnType<typeof mockYouTube>;
  /** Pages web simulées (adresse → page) ; les autres ne répondent pas. */
  let pages: Record<string, FetchedPage>;

  const http = () => request(t.app.getHttpServer());

  async function createGroup(owner: User, name = 'Nous deux') {
    const res = await http()
      .post('/api/groups')
      .set(owner.auth)
      .send({ name })
      .expect(201);
    return res.body.id as string;
  }

  async function join(user: User, id: string, by: User) {
    const invite = await http()
      .post(`/api/groups/${id}/invitations`)
      .set(by.auth)
      .send({})
      .expect(201);
    await http()
      .post('/api/invitations/accept')
      .set(user.auth)
      .send({ code: invite.body.code })
      .expect(200);
  }

  const resolve = (user: User, url: string) =>
    http().get('/api/media/resolve').query({ url }).set(user.auth);

  const add = (user: User, id: string, body: Record<string, unknown>) =>
    http().post(`/api/groups/${id}/titles`).set(user.auth).send(body);

  const list = (user: User, id: string) =>
    http().get(`/api/groups/${id}/titles`).set(user.auth);

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    youtube = mockYouTube({
      [RICK]: {
        title: 'Never Gonna Give You Up',
        channel: 'Rick Astley',
        duration: 'PT3M33S',
      },
      [CAT]: { title: 'Keyboard Cat', channel: 'Charlie', duration: 'PT54S' },
    });
    pages = {};
    vi.spyOn(t.app.get<PageFetcher>(PAGE_FETCHER), 'fetch').mockImplementation(
      (url) => Promise.resolve(pages[url] ?? null),
    );
    await resetDatabase(t.prisma);
    adrien = await createUser(t, 'Adrien');
    camille = await createUser(t, 'Camille');
    sam = await createUser(t, 'Sam');
    groupId = await createGroup(adrien);
    await join(camille, groupId, adrien);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('aperçu d’un lien', () => {
    it('exige d’être connecté', async () => {
      await http()
        .get('/api/media/resolve')
        .query({ url: `https://youtu.be/${RICK}` })
        .expect(401);
    });

    it('renvoie titre, chaîne, miniature et durée', async () => {
      const res = await resolve(
        adrien,
        `Regarde ça https://youtu.be/${RICK}?si=xyz`,
      ).expect(200);

      expect(res.body).toEqual({
        source: 'YOUTUBE',
        externalId: RICK,
        url: `https://www.youtube.com/watch?v=${RICK}`,
        title: 'Never Gonna Give You Up',
        author: 'Rick Astley',
        thumbnailUrl: `https://i.ytimg.com/vi/${RICK}/mqdefault.jpg`,
        durationSec: 213,
        unavailable: false,
      });
    });

    it('ne redemande pas à YouTube une vidéo déjà connue', async () => {
      await resolve(adrien, `https://youtu.be/${RICK}`).expect(200);
      const calls = youtube.calls.length;

      await resolve(
        camille,
        `https://www.youtube.com/watch?v=${RICK}&t=10`,
      ).expect(200);
      expect(youtube.calls).toHaveLength(calls);
    });

    it('rafraîchit une vidéo connue depuis plus de 28 jours', async () => {
      await resolve(adrien, `https://youtu.be/${RICK}`).expect(200);
      await t.prisma.mediaItem.updateMany({
        data: { fetchedAt: daysAgo(28.5) },
      });
      youtube.videos[RICK].title = 'Never Gonna Give You Up (4K)';

      const res = await resolve(adrien, `https://youtu.be/${RICK}`).expect(200);
      expect(res.body.title).toBe('Never Gonna Give You Up (4K)');
    });

    it('lit le titre et l’image d’une page quelconque, sans rien enregistrer', async () => {
      pages['https://vimeo.com/123'] = {
        url: 'https://vimeo.com/123',
        html: '<head><meta property="og:title" content="Un court &amp; joli"><meta property="og:site_name" content="Vimeo"><meta property="og:image" content="/img.jpg"></head>',
      };
      const res = await resolve(
        adrien,
        'vu ici https://vimeo.com/123?utm_source=x#top',
      ).expect(200);

      expect(res.body).toEqual({
        source: 'LINK',
        externalId: 'https://vimeo.com/123',
        url: 'https://vimeo.com/123',
        title: 'Un court & joli',
        author: 'Vimeo',
        thumbnailUrl: 'https://vimeo.com/img.jpg',
        durationSec: null,
      });
      expect(youtube.calls).toHaveLength(0);
      expect(await t.prisma.mediaItem.count()).toBe(0);
    });

    it('page muette : titre vide à taper, nom du site', async () => {
      const res = await resolve(adrien, 'https://www.example.org/film').expect(
        200,
      );
      expect(res.body).toMatchObject({
        source: 'LINK',
        title: '',
        author: 'example.org',
        thumbnailUrl: null,
      });
    });

    it('refuse un texte sans lien', async () => {
      const res = await resolve(adrien, 'coucou').expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('signale une vidéo introuvable ou privée', async () => {
      const res = await resolve(adrien, 'https://youtu.be/AAAAAAAAAAA').expect(
        404,
      );
      expect(res.body.code).toBe('MEDIA_NOT_FOUND');
    });

    it('signale un YouTube injoignable', async () => {
      youtube.down = true;
      const res = await resolve(adrien, `https://youtu.be/${RICK}`).expect(502);
      expect(res.body.code).toBe('MEDIA_UNAVAILABLE');
    });
  });

  describe('ajout à un groupe', () => {
    it('ajoute le titre avec « Sans moi, ok » par défaut pour celui qui ajoute', async () => {
      const res = await add(adrien, groupId, {
        url: `https://youtu.be/${RICK}`,
      }).expect(201);

      expect(res.body).toMatchObject({
        media: { title: 'Never Gonna Give You Up', durationSec: 213 },
        addedBy: { userId: adrien.id, displayName: 'Adrien' },
        myStatus: 'OK_ALONE',
      });
      expect(typeof res.body.id).toBe('string');
    });

    it('garde l’avis choisi, et les autres membres n’ont pas encore d’avis', async () => {
      await add(adrien, groupId, {
        url: `https://youtu.be/${RICK}`,
        status: 'TOGETHER',
      }).expect(201);

      const mine = await list(adrien, groupId).expect(200);
      expect(mine.body).toHaveLength(1);
      expect(mine.body[0].myStatus).toBe('TOGETHER');

      const theirs = await list(camille, groupId).expect(200);
      expect(theirs.body[0].myStatus).toBe('PENDING');
    });

    it('liste les plus récents d’abord', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` });
      await add(camille, groupId, { url: `https://youtu.be/${CAT}` });

      const res = await list(adrien, groupId).expect(200);
      expect(
        res.body.map((x: { media: { title: string } }) => x.media.title),
      ).toEqual(['Keyboard Cat', 'Never Gonna Give You Up']);
    });

    it('refuse un doublon, même collé sous une autre forme', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      const res = await add(camille, groupId, {
        url: `https://www.youtube.com/shorts/${RICK}`,
      }).expect(409);
      expect(res.body.code).toBe('TITLE_ALREADY_IN_GROUP');
    });

    it('partage les métadonnées entre groupes', async () => {
      const other = await createGroup(sam, 'Coloc');
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await add(sam, other, { url: `https://youtu.be/${RICK}` }).expect(201);

      expect(await t.prisma.mediaItem.count()).toBe(1);
      expect(await t.prisma.groupTitle.count()).toBe(2);
    });

    describe(`${GROUP_MAX_ACTIVE_TITLES} titres en cours au plus`, () => {
      /** Remplit la liste de titres en cours, sans passer par YouTube. */
      async function fill(count: number, watchedTogetherAt: Date | null) {
        for (let i = 0; i < count; i++) {
          const media = await t.prisma.mediaItem.create({
            data: {
              source: 'YOUTUBE',
              externalId: `seed${String(i).padStart(7, '0')}`,
              url: `https://youtu.be/seed${i}`,
              title: `Titre ${i}`,
              fetchedAt: new Date(),
            },
          });
          await t.prisma.groupTitle.create({
            data: { groupId, mediaItemId: media.id, watchedTogetherAt },
          });
        }
      }

      it('refuse un ajout quand la liste en cours est pleine', async () => {
        await fill(GROUP_MAX_ACTIVE_TITLES, null);
        const res = await add(adrien, groupId, {
          url: `https://youtu.be/${RICK}`,
        }).expect(409);
        expect(res.body.code).toBe('TOO_MANY_ACTIVE_TITLES');
        // Refusé avant d'interroger YouTube.
        expect(youtube.calls).toHaveLength(0);
      });

      it('ne compte pas les titres vus ensemble', async () => {
        await fill(GROUP_MAX_ACTIVE_TITLES - 1, null);
        await add(adrien, groupId, { url: `https://youtu.be/${CAT}` }).expect(
          201,
        );
        const cat = await t.prisma.groupTitle.findFirstOrThrow({
          where: { mediaItem: { externalId: CAT } },
        });
        await http()
          .put(`/api/groups/${groupId}/titles/${cat.id}/watched-together`)
          .set(adrien.auth)
          .expect(200);
        await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
          201,
        );

        // Liste pleine : annuler le « vu ensemble » la ferait déborder.
        const res = await http()
          .delete(`/api/groups/${groupId}/titles/${cat.id}/watched-together`)
          .set(adrien.auth)
          .expect(409);
        expect(res.body.code).toBe('TOO_MANY_ACTIVE_TITLES');
      });

      it('ne compte pas les titres que tout le monde a écartés', async () => {
        await fill(GROUP_MAX_ACTIVE_TITLES, null);
        const first = await t.prisma.groupTitle.findFirstOrThrow({
          where: { groupId },
        });
        await t.prisma.memberStatus.createMany({
          data: [adrien, camille].map((u) => ({
            groupTitleId: first.id,
            userId: u.id,
            status: 'NOT_INTERESTED' as const,
          })),
        });
        await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
          201,
        );
      });

      it('donne le compteur avec les groupes', async () => {
        await fill(3, null);
        const res = await http()
          .get('/api/groups')
          .set(adrien.auth)
          .expect(200);
        expect(res.body[0].activeTitleCount).toBe(3);
        const detail = await http()
          .get(`/api/groups/${groupId}`)
          .set(adrien.auth)
          .expect(200);
        expect(detail.body.activeTitleCount).toBe(3);
      });
    });

    it('est réservé aux membres du groupe', async () => {
      await add(sam, groupId, { url: `https://youtu.be/${RICK}` }).expect(404);
      await list(sam, groupId).expect(404);
      expect(youtube.calls).toHaveLength(0);
    });

    it('refuse un avis inconnu', async () => {
      const res = await add(adrien, groupId, {
        url: `https://youtu.be/${RICK}`,
        status: 'PENDING',
      }).expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('n’ajoute rien si la vidéo est introuvable', async () => {
      await add(adrien, groupId, {
        url: 'https://youtu.be/AAAAAAAAAAA',
      }).expect(404);
      expect(await t.prisma.groupTitle.count()).toBe(0);
    });

    it('les titres disparaissent avec le groupe, pas les métadonnées', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` });
      await http()
        .post(`/api/groups/${groupId}/leave`)
        .set(camille.auth)
        .expect(204);
      await http()
        .post(`/api/groups/${groupId}/leave`)
        .set(adrien.auth)
        .expect(204);

      expect(await t.prisma.groupTitle.count()).toBe(0);
      expect(await t.prisma.memberStatus.count()).toBe(0);
      expect(await t.prisma.mediaItem.count()).toBe(1);
    });
  });

  describe('titres libres et liens quelconques', () => {
    it('ajoute un titre libre, sans lien', async () => {
      const res = await add(adrien, groupId, {
        title: '  Le Seigneur des   anneaux ',
        status: 'TOGETHER',
      }).expect(201);

      expect(res.body.media).toMatchObject({
        source: 'MANUAL',
        url: null,
        title: 'Le Seigneur des anneaux',
        thumbnailUrl: null,
        author: null,
      });
      expect(res.body.myStatus).toBe('TOGETHER');
      const theirs = await list(camille, groupId).expect(200);
      expect(theirs.body[0].media.title).toBe('Le Seigneur des anneaux');
    });

    it('refuse un titre libre en double, quelle que soit la casse', async () => {
      await add(adrien, groupId, { title: 'Dune' }).expect(201);
      const res = await add(camille, groupId, { title: 'dune' }).expect(409);
      expect(res.body.code).toBe('TITLE_ALREADY_IN_GROUP');
    });

    it('compare le titre tel quel : % et _ ne sont pas des jokers', async () => {
      await add(adrien, groupId, { title: 'Dune' }).expect(201);
      await add(adrien, groupId, { title: 'D_ne' }).expect(201);
      await add(adrien, groupId, { title: '%' }).expect(201);
    });

    it('refuse une demande sans lien ni titre, ou un titre trop long', async () => {
      await add(adrien, groupId, {}).expect(400);
      await add(adrien, groupId, { title: '   ' }).expect(400);
      await add(adrien, groupId, { title: 'x'.repeat(201) }).expect(400);
    });

    it('ajoute un lien avec le titre corrigé, chaque groupe a le sien', async () => {
      pages['https://vimeo.com/456'] = {
        url: 'https://vimeo.com/456',
        html: '<title>Vimeo - Un court</title>',
      };
      const res = await add(adrien, groupId, {
        url: 'https://vimeo.com/456',
        title: 'Un court',
      }).expect(201);
      expect(res.body.media).toMatchObject({
        source: 'LINK',
        url: 'https://vimeo.com/456',
        title: 'Un court',
        author: 'vimeo.com',
      });

      // Même lien, autre forme : doublon.
      const again = await add(camille, groupId, {
        url: 'https://vimeo.com/456#t=10',
      }).expect(409);
      expect(again.body.code).toBe('TITLE_ALREADY_IN_GROUP');

      // Dans un autre groupe, titre de la page (pas celui d’Adrien).
      const other = await createGroup(sam, 'Coloc');
      const theirs = await add(sam, other, {
        url: 'https://vimeo.com/456',
      }).expect(201);
      expect(theirs.body.media.title).toBe('Vimeo - Un court');
    });

    it('lien vers une page muette sans titre saisi : le nom du site', async () => {
      const res = await add(adrien, groupId, {
        url: 'https://example.org/x',
      }).expect(201);
      expect(res.body.media.title).toBe('example.org');
    });

    it('compte dans les 50 titres en cours', async () => {
      await t.prisma.$transaction(
        Array.from({ length: GROUP_MAX_ACTIVE_TITLES }, (_, i) =>
          t.prisma.groupTitle.create({
            data: {
              group: { connect: { id: groupId } },
              addedBy: { connect: { id: adrien.id } },
              mediaItem: {
                create: {
                  source: 'MANUAL',
                  externalId: `m${i}`,
                  title: `Titre ${i}`,
                  fetchedAt: new Date(),
                },
              },
            },
          }),
        ),
      );
      const res = await add(adrien, groupId, { title: 'Un de trop' }).expect(
        409,
      );
      expect(res.body.code).toBe('TOO_MANY_ACTIVE_TITLES');
    });

    it('efface leurs données quand le groupe disparaît, sans toucher à YouTube', async () => {
      await add(adrien, groupId, { title: 'Dune' }).expect(201);
      await add(adrien, groupId, { url: 'https://example.org/x' }).expect(201);
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await t.prisma.group.delete({ where: { id: groupId } });

      const report = await t.app.get(MediaRefreshService).refreshStale();
      expect(report.deleted).toBe(2);
      const left = await t.prisma.mediaItem.findMany();
      expect(left.map((i) => i.source)).toEqual(['YOUTUBE']);
    });

    it('ne rafraîchit jamais un titre libre ou un lien', async () => {
      await add(adrien, groupId, { title: 'Dune' }).expect(201);
      await add(adrien, groupId, { url: 'https://example.org/x' }).expect(201);
      await t.prisma.mediaItem.updateMany({
        data: { fetchedAt: daysAgo(40) },
      });
      expect(await t.app.get(MediaRefreshService).refreshStale()).toEqual({
        refreshed: 0,
        gone: 0,
        failed: 0,
        deleted: 0,
      });
      expect(await t.prisma.mediaItem.count()).toBe(2);
    });
  });

  describe('conservation des données YouTube (30 jours au plus)', () => {
    const refresh = () => t.app.get(MediaRefreshService).refreshStale();
    const ageAll = (days: number) =>
      t.prisma.mediaItem.updateMany({ data: { fetchedAt: daysAgo(days) } });

    it('rafraîchit les titres des listes et supprime les autres', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await resolve(adrien, `https://youtu.be/${CAT}`).expect(200);
      await ageAll(29.5);
      youtube.videos[RICK].duration = 'PT3M34S';

      expect(await refresh()).toEqual({
        refreshed: 1,
        gone: 0,
        failed: 0,
        deleted: 1,
      });
      const items = await t.prisma.mediaItem.findMany();
      expect(items).toHaveLength(1);
      expect(items[0].externalId).toBe(RICK);
      expect(items[0].durationSec).toBe(214);
      expect(Date.now() - items[0].fetchedAt.getTime()).toBeLessThan(60_000);
    });

    it('ne touche pas aux données récentes', async () => {
      await resolve(adrien, `https://youtu.be/${CAT}`).expect(200);
      await ageAll(28.5);

      expect(await refresh()).toEqual({
        refreshed: 0,
        gone: 0,
        failed: 0,
        deleted: 0,
      });
      expect(youtube.calls).toHaveLength(2);
    });

    it('vidéo supprimée : le titre reste dans la liste, sans ses données YouTube', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await ageAll(29.5);
      const video = youtube.videos[RICK];
      delete youtube.videos[RICK];

      expect((await refresh()).gone).toBe(1);
      const [title] = (await list(adrien, groupId).expect(200)).body;
      expect(title.media).toMatchObject({
        externalId: RICK,
        title: '',
        author: null,
        thumbnailUrl: null,
        durationSec: null,
        unavailable: true,
      });
      // Toujours absente : un nouvel aperçu redemande et répond « introuvable ».
      const calls = youtube.calls.length;
      await resolve(adrien, `https://youtu.be/${RICK}`).expect(404);
      expect(youtube.calls.length).toBeGreaterThan(calls);
      expect(
        (await list(adrien, groupId).expect(200)).body[0].media.unavailable,
      ).toBe(true);

      // La vidéo revient : le passage suivant la restaure.
      youtube.videos[RICK] = video;
      await ageAll(29.5);
      expect((await refresh()).refreshed).toBe(1);
      const [back] = (await list(adrien, groupId).expect(200)).body;
      expect(back.media.title).toBe('Never Gonna Give You Up');
      expect(back.media.unavailable).toBe(false);
    });

    it('vidéo revenue : un aperçu la restaure sans attendre le rafraîchissement', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await ageAll(29.5);
      const video = youtube.videos[RICK];
      delete youtube.videos[RICK];
      expect((await refresh()).gone).toBe(1);

      youtube.videos[RICK] = video;
      await resolve(adrien, `https://youtu.be/${RICK}`).expect(200);
      const [back] = (await list(adrien, groupId).expect(200)).body;
      expect(back.media).toMatchObject({
        title: 'Never Gonna Give You Up',
        unavailable: false,
      });
    });

    it('YouTube injoignable : rien n’est perdu, nouvel essai plus tard', async () => {
      await add(adrien, groupId, { url: `https://youtu.be/${RICK}` }).expect(
        201,
      );
      await ageAll(29.5);
      youtube.down = true;

      expect((await refresh()).failed).toBe(1);
      const item = await t.prisma.mediaItem.findFirstOrThrow();
      expect(item.durationSec).toBe(213);
    });
  });
});
