import request from 'supertest';
import { queueTitleNotifications } from '../src/push/push-digest.js';
import { MemoryPushTransport } from '../src/push/memory-push.transport.js';
import { PUSH_TRANSPORT } from '../src/push/push-transport.js';
import { PushService } from '../src/push/push.service.js';
import {
  createTestApp,
  createUser,
  resetDatabase,
  type TestApp,
} from './helpers.js';

type User = Awaited<ReturnType<typeof createUser>>;

const MIN = 60_000;
const at = (base: Date, minutes: number) =>
  new Date(base.getTime() + minutes * MIN);

/** Abonnement tel que le donne un navigateur (Chrome : FCM). */
const subscription = (name: string) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
});

// Nécessite une base Postgres (`pnpm db:up`) et DATABASE_URL.
describe('Notifications push (e2e)', () => {
  let t: TestApp;
  let push: PushService;
  let outbox: MemoryPushTransport;
  let adrien: User;
  let camille: User;
  let sam: User;
  let groupId: string;

  const http = () => request(t.app.getHttpServer());

  const subscribe = (user: User, name: string) =>
    http()
      .post('/api/push/subscriptions')
      .set(user.auth)
      .send(subscription(name));

  const addTitle = async (user: User, title: string) => {
    const res = await http()
      .post(`/api/groups/${groupId}/titles`)
      .set(user.auth)
      .send({ title })
      .expect(201);
    return res.body.id as string;
  };

  /** Ajout à une date choisie (le minuteur se règle sur l'heure de l'ajout). */
  const queueAt = (author: User | null, now: Date, count = 1) =>
    t.prisma.$transaction(async (tx) => {
      const title = await tx.groupTitle.findFirstOrThrow({
        where: { groupId },
        select: { id: true },
      });
      await queueTitleNotifications(
        tx,
        { groupId, authorId: author?.id ?? null, count, lastTitleId: title.id },
        now,
      );
    });

  const digestOf = (user: User) =>
    t.prisma.pushDigest.findUnique({
      where: { groupId_userId: { groupId, userId: user.id } },
    });

  async function join(user: User, by: User) {
    const invite = await http()
      .post(`/api/groups/${groupId}/invitations`)
      .set(by.auth)
      .send({})
      .expect(201);
    await http()
      .post('/api/invitations/accept')
      .set(user.auth)
      .send({ code: invite.body.code })
      .expect(200);
  }

  beforeAll(async () => {
    t = await createTestApp();
    push = t.app.get(PushService);
    outbox = t.app.get<MemoryPushTransport>(PUSH_TRANSPORT);
  });

  beforeEach(async () => {
    await resetDatabase(t.prisma);
    outbox.clear();
    adrien = await createUser(t, 'Adrien');
    camille = await createUser(t, 'Camille');
    sam = await createUser(t, 'Sam');
    const res = await http()
      .post('/api/groups')
      .set(adrien.auth)
      .send({ name: 'Nous trois' })
      .expect(201);
    groupId = res.body.id as string;
    await join(camille, adrien);
    await join(sam, adrien);
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('abonnement', () => {
    it('donne la clé publique sans connexion', async () => {
      const res = await http().get('/api/push/config').expect(200);
      expect(res.body).toEqual({ publicKey: 'e2e-vapid-public-key' });
    });

    it('exige d’être connecté', async () => {
      await http()
        .post('/api/push/subscriptions')
        .send(subscription('x'))
        .expect(401);
    });

    it('refuse une adresse hors des services push connus', async () => {
      for (const endpoint of [
        'https://exemple.fr/push',
        'http://fcm.googleapis.com/fcm/send/x',
        'https://fcm.googleapis.com:8443/fcm/send/x',
        'https://fcm.googleapis.com.exemple.fr/x',
        'https://169.254.169.254/latest',
      ]) {
        const res = await http()
          .post('/api/push/subscriptions')
          .set(adrien.auth)
          .send({ ...subscription('x'), endpoint })
          .expect(400);
        expect(res.body.code).toBe('PUSH_ENDPOINT_NOT_ALLOWED');
      }
      expect(await t.prisma.pushSubscription.count()).toBe(0);
    });

    it('accepte Firefox, Safari et Edge', async () => {
      for (const endpoint of [
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://web.push.apple.com/QAbc',
        'https://wns2-par02p.notify.windows.com/w/?token=abc',
      ]) {
        await http()
          .post('/api/push/subscriptions')
          .set(adrien.auth)
          .send({ ...subscription('x'), endpoint })
          .expect(204);
      }
      expect(await t.prisma.pushSubscription.count()).toBe(3);
    });

    it('fait passer l’appareil au compte qui s’y connecte', async () => {
      await subscribe(adrien, 'tel').expect(204);
      await subscribe(camille, 'tel').expect(204);
      const subs = await t.prisma.pushSubscription.findMany();
      expect(subs).toHaveLength(1);
      expect(subs[0].userId).toBe(camille.id);
    });

    it('oublie l’appareil désabonné, seulement pour son compte', async () => {
      await subscribe(adrien, 'tel').expect(204);
      await http()
        .delete('/api/push/subscriptions')
        .set(camille.auth)
        .send({ endpoint: subscription('tel').endpoint })
        .expect(204);
      expect(await t.prisma.pushSubscription.count()).toBe(1);
      await http()
        .delete('/api/push/subscriptions')
        .set(adrien.auth)
        .send({ endpoint: subscription('tel').endpoint })
        .expect(204);
      expect(await t.prisma.pushSubscription.count()).toBe(0);
    });

    it('garde au plus 10 appareils par compte', async () => {
      for (let i = 0; i < 12; i++) await subscribe(adrien, `n${i}`);
      const subs = await t.prisma.pushSubscription.findMany({
        where: { userId: adrien.id },
      });
      expect(subs).toHaveLength(10);
      expect(subs.map((s) => s.endpoint)).not.toContain(
        subscription('n0').endpoint,
      );
    });

    it('figure dans l’export des données', async () => {
      await subscribe(adrien, 'tel').expect(204);
      const res = await http()
        .get('/api/me/export')
        .set(adrien.auth)
        .expect(200);
      expect(res.body.pushSubscriptions).toEqual([
        {
          endpoint: subscription('tel').endpoint,
          createdAt: expect.any(String),
        },
      ]);
    });
  });

  describe('nouveaux titres', () => {
    it('prévient les autres membres 5 minutes après l’ajout, pas l’auteur', async () => {
      await subscribe(adrien, 'adrien').expect(204);
      await subscribe(camille, 'camille').expect(204);
      const before = new Date();
      await addTitle(adrien, 'Le Grand Bleu');
      const after = new Date();

      // Sam n'a aucun appareil abonné : rien n'est noté pour lui.
      expect(await digestOf(sam)).toBeNull();
      expect(await digestOf(adrien)).toBeNull();

      expect((await push.sendDue(at(before, 4))).digests).toBe(0);
      expect(outbox.sent).toHaveLength(0);

      await push.sendDue(at(after, 5));
      expect(outbox.sent).toEqual([
        {
          endpoint: subscription('camille').endpoint,
          payload: {
            title: 'Nous trois',
            body: 'Adrien a ajouté « Le Grand Bleu ». Votre avis ?',
            tag: `titles-${groupId}`,
            url: '/pending',
          },
        },
      ]);

      // Une seule fois.
      await push.sendDue(at(after, 30));
      expect(outbox.sent).toHaveLength(1);
    });

    it('relance le délai de 5 minutes à chaque ajout', async () => {
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      const t0 = new Date();
      await queueAt(adrien, t0);
      await queueAt(adrien, at(t0, 3));

      await push.sendDue(at(t0, 6));
      expect(outbox.sent).toHaveLength(0);

      await push.sendDue(at(t0, 8));
      expect(outbox.sent).toHaveLength(1);
      expect(outbox.sent[0].payload.body).toBe(
        'Adrien a ajouté 3 titres. Votre avis ?',
      );
    });

    it('n’envoie plus rien pendant 1 heure, puis regroupe les ajouts', async () => {
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      const t0 = at(new Date(), 5);
      await push.sendDue(t0);
      expect(outbox.sent).toHaveLength(1);

      await queueAt(adrien, at(t0, 10));
      await queueAt(sam, at(t0, 20), 2);
      await push.sendDue(at(t0, 30));
      await push.sendDue(at(t0, 59));
      expect(outbox.sent).toHaveLength(1);

      await push.sendDue(at(t0, 60));
      expect(outbox.sent).toHaveLength(2);
      expect(outbox.sent[1].payload.body).toBe(
        '3 nouveaux titres attendent votre avis.',
      );
    });

    it('un ajout juste avant la fin de la pause attend encore 5 minutes', async () => {
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      const t0 = at(new Date(), 5);
      await push.sendDue(t0);

      await queueAt(adrien, at(t0, 58));
      await push.sendDue(at(t0, 62));
      expect(outbox.sent).toHaveLength(1);
      await push.sendDue(at(t0, 63));
      expect(outbox.sent).toHaveLength(2);
    });

    it('écrit dans la langue du membre', async () => {
      await t.prisma.user.update({
        where: { id: camille.id },
        data: { locale: 'en' },
      });
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      await push.sendDue(at(new Date(), 5));
      expect(outbox.sent[0].payload.body).toBe(
        'Adrien added “Le Grand Bleu”. What do you think?',
      );
    });

    it('envoie à tous les appareils et oublie ceux qui n’existent plus', async () => {
      await subscribe(camille, 'tel').expect(204);
      await subscribe(camille, 'ordi').expect(204);
      outbox.gone.add(subscription('ordi').endpoint);
      await addTitle(adrien, 'Le Grand Bleu');

      const report = await push.sendDue(at(new Date(), 5));
      expect(report).toMatchObject({ digests: 1, sent: 1, gone: 1 });
      expect(
        (await t.prisma.pushSubscription.findMany()).map((s) => s.endpoint),
      ).toEqual([subscription('tel').endpoint]);
    });

    it('survit à un redémarrage : l’échéance est en base', async () => {
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      const digest = await digestOf(camille);
      expect(digest).toMatchObject({ pendingCount: 1, authorId: adrien.id });
      expect(digest!.dueAt!.getTime()).toBeGreaterThan(Date.now() + 4 * MIN);
    });

    it('ne prévient plus un membre parti du groupe', async () => {
      await subscribe(camille, 'camille').expect(204);
      await addTitle(adrien, 'Le Grand Bleu');
      await http()
        .post(`/api/groups/${groupId}/leave`)
        .set(camille.auth)
        .expect((r) => expect(r.status).toBeLessThan(300));
      await push.sendDue(at(new Date(), 5));
      expect(outbox.sent).toHaveLength(0);
    });
  });
});
