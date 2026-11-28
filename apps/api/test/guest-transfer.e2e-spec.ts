import request from 'supertest';
import {
  createTestApp,
  createUser,
  resetDatabase,
  type TestApp,
} from './helpers.js';

// Nécessite une base Postgres (`pnpm db:up`) et DATABASE_URL.
describe('Transfert d’une liste d’invité vers un compte existant (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  async function guestWithTitles(videos: string[]) {
    const res = await http().post('/api/auth/guest').send({}).expect(200);
    const guest = {
      id: res.body.user.id as string,
      auth: { authorization: `Bearer ${res.body.accessToken as string}` },
    };
    const list = await t.prisma.group.findFirstOrThrow({
      where: { personal: true, members: { some: { userId: guest.id } } },
    });
    const titleIds: Record<string, string> = {};
    for (const videoId of videos) {
      const media = await t.prisma.mediaItem.upsert({
        where: {
          source_externalId: { source: 'YOUTUBE', externalId: videoId },
        },
        create: {
          source: 'YOUTUBE',
          externalId: videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title: `Vidéo ${videoId}`,
          fetchedAt: new Date(),
        },
        update: {},
      });
      const title = await t.prisma.groupTitle.create({
        data: { groupId: list.id, mediaItemId: media.id, addedById: guest.id },
      });
      titleIds[videoId] = title.id;
    }
    return { ...guest, listId: list.id, titleIds };
  }

  async function ticketOf(guest: { auth: Record<string, string> }) {
    const res = await http()
      .post('/api/auth/guest/transfer-ticket')
      .set(guest.auth)
      .expect(200);
    return res.body.ticket as string;
  }

  async function groupOf(user: { auth: Record<string, string> }) {
    const res = await http()
      .post('/api/groups')
      .set(user.auth)
      .send({ name: 'Nous deux' })
      .expect(201);
    return res.body.id as string;
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase(t.prisma);
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('propose les titres en cours de la liste perso et les groupes du compte', async () => {
    const guest = await guestWithTitles(['aaa', 'bbb']);
    await t.prisma.groupTitle.update({
      where: { id: guest.titleIds.bbb },
      data: { watchedTogetherAt: new Date() },
    });
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);

    const res = await http()
      .post('/api/me/guest-transfer/preview')
      .set(adrien.auth)
      .send({ ticket })
      .expect(200);
    expect(res.body.titles).toEqual([
      expect.objectContaining({ id: guest.titleIds.aaa, title: 'Vidéo aaa' }),
    ]);
    expect(res.body.groups).toEqual([
      { id: groupId, name: 'Nous deux', activeTitleCount: 0 },
    ]);
  });

  it('reprend les titres choisis avec leur avis, puis supprime l’invité', async () => {
    const guest = await guestWithTitles(['aaa', 'bbb', 'ccc']);
    await http()
      .put(`/api/groups/${guest.listId}/titles/${guest.titleIds.aaa}/status`)
      .set(guest.auth)
      .send({ status: 'TOGETHER' })
      .expect(200);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);

    const res = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({
        ticket,
        groupId,
        titleIds: [guest.titleIds.aaa, guest.titleIds.ccc],
      })
      .expect(200);
    expect(res.body).toEqual({ imported: 2, skipped: 0 });

    const titles = await t.prisma.groupTitle.findMany({
      where: { groupId },
      include: { mediaItem: true, statuses: true },
      orderBy: { addedAt: 'asc' },
    });
    expect(titles.map((x) => x.mediaItem.externalId).sort()).toEqual([
      'aaa',
      'ccc',
    ]);
    expect(titles.every((x) => x.addedById === adrien.id)).toBe(true);
    const aaa = titles.find((x) => x.mediaItem.externalId === 'aaa')!;
    const status = await t.prisma.memberStatus.findMany({
      where: { groupTitleId: aaa.id },
    });
    expect(status).toEqual([
      expect.objectContaining({ userId: adrien.id, status: 'TOGETHER' }),
    ]);
    // Sans avis donné en invité : pas d'avis repris.
    const ccc = titles.find((x) => x.mediaItem.externalId === 'ccc')!;
    expect(ccc.statuses).toEqual([]);

    expect(await t.prisma.user.findUnique({ where: { id: guest.id } })).toBe(
      null,
    );
    expect(
      await t.prisma.group.findUnique({ where: { id: guest.listId } }),
    ).toBeNull();

    // Ticket à usage unique : l'invité n'existe plus.
    const again = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId, titleIds: [] })
      .expect(404);
    expect(again.body.code).toBe('TRANSFER_INVALID');
  });

  it('ne garde rien : supprime seulement l’invité', async () => {
    const guest = await guestWithTitles(['aaa']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId: null, titleIds: [] })
      .expect(200);
    expect(await t.prisma.user.count()).toBe(1);
    expect(await t.prisma.group.count()).toBe(0);
  });

  it('compte sans groupe : crée sa liste perso', async () => {
    const guest = await guestWithTitles(['aaa']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const res = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId: null, titleIds: [guest.titleIds.aaa] })
      .expect(200);
    expect(res.body.imported).toBe(1);
    const groups = await http().get('/api/groups').set(adrien.auth).expect(200);
    expect(groups.body).toEqual([
      expect.objectContaining({
        name: 'Ma liste',
        personal: true,
        activeTitleCount: 1,
      }),
    ]);
  });

  it('saute les doublons', async () => {
    const guest = await guestWithTitles(['aaa', 'bbb']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);
    const media = await t.prisma.mediaItem.findFirstOrThrow({
      where: { externalId: 'aaa' },
    });
    await t.prisma.groupTitle.create({
      data: { groupId, mediaItemId: media.id, addedById: adrien.id },
    });
    const res = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({
        ticket,
        groupId,
        titleIds: [guest.titleIds.aaa, guest.titleIds.bbb],
      })
      .expect(200);
    expect(res.body).toEqual({ imported: 1, skipped: 1 });
  });

  it('signale les titres déjà présents dans un groupe du compte', async () => {
    const guest = await guestWithTitles(['aaa', 'bbb']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);
    const media = await t.prisma.mediaItem.findFirstOrThrow({
      where: { externalId: 'aaa' },
    });
    await t.prisma.groupTitle.create({
      data: { groupId, mediaItemId: media.id, addedById: adrien.id },
    });
    const res = await http()
      .post('/api/me/guest-transfer/preview')
      .set(adrien.auth)
      .send({ ticket })
      .expect(200);
    const byId = Object.fromEntries(
      res.body.titles.map((x: { id: string; alreadyIn: string[] }) => [
        x.id,
        x.alreadyIn,
      ]),
    );
    expect(byId[guest.titleIds.aaa]).toEqual([groupId]);
    expect(byId[guest.titleIds.bbb]).toEqual([]);
  });

  it('refuse au-delà de 50 titres en cours, sans rien ajouter ni supprimer l’invité', async () => {
    const guest = await guestWithTitles(['aaa', 'bbb']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);
    for (let i = 0; i < 49; i++) {
      const media = await t.prisma.mediaItem.create({
        data: {
          source: 'YOUTUBE',
          externalId: `plein${i}`,
          url: `https://www.youtube.com/watch?v=plein${i}`,
          title: `Plein ${i}`,
          fetchedAt: new Date(),
        },
      });
      await t.prisma.groupTitle.create({
        data: { groupId, mediaItemId: media.id, addedById: adrien.id },
      });
    }
    const res = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({
        ticket,
        groupId,
        titleIds: [guest.titleIds.aaa, guest.titleIds.bbb],
      })
      .expect(409);
    expect(res.body.code).toBe('TOO_MANY_ACTIVE_TITLES');
    expect(await t.prisma.groupTitle.count({ where: { groupId } })).toBe(49);
    expect(await t.prisma.user.count({ where: { id: guest.id } })).toBe(1);

    // Un seul titre passe.
    await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId, titleIds: [guest.titleIds.aaa] })
      .expect(200);
    expect(await t.prisma.groupTitle.count({ where: { groupId } })).toBe(50);
    expect(await t.prisma.user.count({ where: { id: guest.id } })).toBe(0);
  });

  it('sans groupe choisi alors que le compte en a un : refus', async () => {
    const guest = await guestWithTitles(['aaa']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    await groupOf(adrien);
    const res = await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId: null, titleIds: [guest.titleIds.aaa] })
      .expect(400);
    expect(res.body.code).toBe('TRANSFER_GROUP_REQUIRED');
    expect(await t.prisma.group.count({ where: { personal: true } })).toBe(1);
    expect(await t.prisma.user.count({ where: { id: guest.id } })).toBe(1);
  });

  it('deux transferts simultanés du même ticket : un seul passe', async () => {
    const guest = await guestWithTitles(['aaa']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const groupId = await groupOf(adrien);
    const send = () =>
      http()
        .post('/api/me/guest-transfer')
        .set(adrien.auth)
        .send({ ticket, groupId, titleIds: [guest.titleIds.aaa] });
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 404,
    ]);
    expect(await t.prisma.groupTitle.count({ where: { groupId } })).toBe(1);
  });

  it('refuse un groupe dont le compte n’est pas membre, sans supprimer l’invité', async () => {
    const guest = await guestWithTitles(['aaa']);
    const ticket = await ticketOf(guest);
    const adrien = await createUser(t, 'Adrien');
    const lou = await createUser(t, 'Lou');
    const other = await groupOf(lou);
    await http()
      .post('/api/me/guest-transfer')
      .set(adrien.auth)
      .send({ ticket, groupId: other, titleIds: [guest.titleIds.aaa] })
      .expect(404);
    expect(await t.prisma.user.count({ where: { id: guest.id } })).toBe(1);
  });

  it('refuse un ticket falsifié, et un jeton d’accès n’en est pas un', async () => {
    const guest = await guestWithTitles(['aaa']);
    const adrien = await createUser(t, 'Adrien');
    const accessToken = guest.auth.authorization.replace('Bearer ', '');
    const res = await http()
      .post('/api/me/guest-transfer/preview')
      .set(adrien.auth)
      .send({ ticket: accessToken })
      .expect(404);
    expect(res.body.code).toBe('TRANSFER_INVALID');
    // Et le ticket ne vaut pas comme jeton d'accès.
    const ticket = await ticketOf(guest);
    await http()
      .get('/api/me')
      .set({ authorization: `Bearer ${ticket}` })
      .expect(401);
  });

  it('ticket réservé aux invités', async () => {
    const adrien = await createUser(t, 'Adrien');
    const res = await http()
      .post('/api/auth/guest/transfer-ticket')
      .set(adrien.auth)
      .expect(409);
    expect(res.body.code).toBe('NOT_A_GUEST');
  });
});
