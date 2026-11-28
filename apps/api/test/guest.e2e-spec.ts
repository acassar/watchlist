import request from 'supertest';
import { RetentionService } from '../src/users/retention.service.js';
import {
  createTestApp,
  createUser,
  lastTokenSentTo,
  mockGoogle,
  refreshCookieFrom,
  resetDatabase,
  type FakeGoogleUser,
  type TestApp,
} from './helpers.js';

const DAY_MS = 86_400_000;

// Nécessite une base Postgres (`pnpm db:up`) et DATABASE_URL.
describe('Mode invité (e2e)', () => {
  let t: TestApp;
  let google: ReturnType<typeof mockGoogle>;
  const http = () => request(t.app.getHttpServer());

  /** Compte invité : son en-tête d'auth, son cookie de session et son id. */
  async function guest(body: Record<string, string> = {}) {
    const res = await http().post('/api/auth/guest').send(body).expect(200);
    return {
      id: res.body.user.id as string,
      user: res.body.user as Record<string, unknown>,
      auth: { authorization: `Bearer ${res.body.accessToken as string}` },
      cookie: refreshCookieFrom(res.headers)!.value,
    };
  }

  async function invitationCode(owner: { auth: Record<string, string> }) {
    const group = await http()
      .post('/api/groups')
      .set(owner.auth)
      .send({ name: 'Nous deux' })
      .expect(201);
    const invitation = await http()
      .post(`/api/groups/${group.body.id}/invitations`)
      .set(owner.auth)
      .send({})
      .expect(201);
    return {
      groupId: group.body.id as string,
      code: invitation.body.code as string,
    };
  }

  beforeAll(async () => {
    t = await createTestApp();
    google = mockGoogle(t.app);
  });

  beforeEach(async () => {
    await resetDatabase(t.prisma);
    t.mail.clear();
    google.next = null;
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('création', () => {
    it('ouvre une session sans adresse, avec une liste perso', async () => {
      const g = await guest();
      expect(g.user).toMatchObject({
        email: null,
        guest: true,
        displayName: 'Invité',
        hasPassword: false,
        emailVerified: false,
      });
      const groups = await http().get('/api/groups').set(g.auth).expect(200);
      expect(groups.body).toEqual([
        expect.objectContaining({
          name: 'Ma liste',
          personal: true,
          role: 'OWNER',
          memberCount: 1,
        }),
      ]);
      // La session tient au rechargement, comme un compte normal.
      const refreshed = await http()
        .post('/api/auth/refresh')
        .set('Cookie', `canapact_rt=${g.cookie}`)
        .expect(200);
      expect(refreshed.body.user.id).toBe(g.id);
    });

    it('prend le prénom et la langue donnés', async () => {
      const g = await guest({ displayName: 'Camille', locale: 'en' });
      expect(g.user).toMatchObject({ displayName: 'Camille', locale: 'en' });
      const groups = await http().get('/api/groups').set(g.auth).expect(200);
      expect(groups.body[0].name).toBe('My list');
    });

    it('ajoute des titres dans sa liste perso', async () => {
      const g = await guest();
      const [list] = (await http().get('/api/groups').set(g.auth)).body as {
        id: string;
      }[];
      await http().get(`/api/groups/${list.id}/titles`).set(g.auth).expect(200);
    });
  });

  describe('restrictions', () => {
    it('ne crée pas de groupe', async () => {
      const g = await guest();
      const res = await http()
        .post('/api/groups')
        .set(g.auth)
        .send({ name: 'Coloc' })
        .expect(403);
      expect(res.body.code).toBe('ACCOUNT_REQUIRED');
    });

    it('n’invite personne dans sa liste perso', async () => {
      const g = await guest();
      const [list] = (await http().get('/api/groups').set(g.auth)).body as {
        id: string;
      }[];
      const res = await http()
        .post(`/api/groups/${list.id}/invitations`)
        .set(g.auth)
        .send({})
        .expect(403);
      expect(res.body.code).toBe('ACCOUNT_REQUIRED');
      const after = await t.prisma.group.findUniqueOrThrow({
        where: { id: list.id },
      });
      expect(after.personal).toBe(true);
    });

    it('rejoint un groupe : la liste perso ne compte pas dans la limite', async () => {
      const owner = await createUser(t, 'Adrien');
      const { groupId, code } = await invitationCode(owner);
      const g = await guest({ displayName: 'Camille' });

      await http()
        .post('/api/invitations/accept')
        .set(g.auth)
        .send({ code })
        .expect(200);
      const groups = await http().get('/api/groups').set(g.auth).expect(200);
      expect(groups.body.map((x: { id: string }) => x.id)).toContain(groupId);
      expect(groups.body).toHaveLength(2);

      // Un second groupe partagé, non : la limite reste d'un groupe.
      const other = await createUser(t, 'Lou');
      const second = await invitationCode(other);
      const res = await http()
        .post('/api/invitations/accept')
        .set(g.auth)
        .send({ code: second.code })
        .expect(409);
      expect(res.body.code).toBe('TOO_MANY_GROUPS');
    });

    it('change le prénom vu par les autres', async () => {
      const g = await guest();
      const res = await http()
        .patch('/api/me/display-name')
        .set(g.auth)
        .send({ displayName: '  Camille ' })
        .expect(200);
      expect(res.body.displayName).toBe('Camille');
    });

    it('n’a ni mot de passe ni adresse à changer', async () => {
      const g = await guest();
      const res = await http()
        .post('/api/auth/password/change')
        .set(g.auth)
        .send({ currentPassword: 'x', newPassword: 'nouveau-mdp' })
        .expect(400);
      expect(res.body.code).toBe('NO_PASSWORD');
    });
  });

  describe('création du compte par email', () => {
    const email = 'camille@exemple.fr';
    const password = 'plaid-et-the';

    function claim(g: { auth: Record<string, string> }, to = email) {
      return http()
        .post('/api/auth/guest/claim')
        .set(g.auth)
        .send({ email: to, password, displayName: 'Camille' });
    }

    it('garde les données : même compte, groupes intacts', async () => {
      const owner = await createUser(t, 'Adrien');
      const { groupId, code } = await invitationCode(owner);
      const g = await guest();
      await http()
        .post('/api/invitations/accept')
        .set(g.auth)
        .send({ code })
        .expect(200);

      await claim(g).expect(202);
      // Rien ne change avant le clic, sauf le prénom.
      const before = await http().get('/api/me').set(g.auth).expect(200);
      expect(before.body).toMatchObject({
        guest: true,
        email: null,
        displayName: 'Camille',
      });

      const token = lastTokenSentTo(t.mail, email);
      const verified = await http()
        .post('/api/auth/verify-email')
        .send({ token })
        .expect(200);
      expect(verified.body.user).toMatchObject({
        id: g.id,
        email,
        guest: false,
        emailVerified: true,
        hasPassword: true,
      });

      const groups = await http().get('/api/groups').set(g.auth).expect(200);
      expect(groups.body).toHaveLength(2);
      expect(groups.body.map((x: { id: string }) => x.id)).toContain(groupId);

      // Connexion par mot de passe, et l'ancienne session reste valable.
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password })
        .expect(200);
      expect(login.body.user.id).toBe(g.id);
      await http()
        .post('/api/auth/refresh')
        .set('Cookie', `canapact_rt=${g.cookie}`)
        .expect(200);

      // Lien à usage unique.
      await http().post('/api/auth/verify-email').send({ token }).expect(401);
    });

    it('refuse une adresse qui a déjà un compte, sans email', async () => {
      await createUser(t, 'Camille');
      const g = await guest();
      const res = await claim(g).expect(409);
      expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
      expect(t.mail.to(email)).toHaveLength(0);
    });

    it('refuse au clic si l’adresse a été prise entre-temps', async () => {
      const g = await guest();
      await claim(g).expect(202);
      const token = lastTokenSentTo(t.mail, email);
      await t.prisma.user.create({
        data: {
          email,
          displayName: 'Autre',
          emailVerifiedAt: new Date(),
        },
      });
      const res = await http()
        .post('/api/auth/verify-email')
        .send({ token })
        .expect(409);
      expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
      const me = await http().get('/api/me').set(g.auth).expect(200);
      expect(me.body.guest).toBe(true);
    });

    it('prend la place d’une inscription jamais confirmée', async () => {
      await http()
        .post('/api/auth/register')
        .send({ email, password: 'autre-mdp-123', displayName: 'Inconnu' })
        .expect(202);
      const g = await guest();
      await claim(g).expect(202);
      const token = lastTokenSentTo(t.mail, email);
      await http().post('/api/auth/verify-email').send({ token }).expect(200);
      const users = await t.prisma.user.findMany({ where: { email } });
      expect(users.map((u) => u.id)).toEqual([g.id]);
    });

    it('réservé aux invités', async () => {
      const user = await createUser(t, 'Adrien');
      const res = await claim(user, 'autre@exemple.fr').expect(409);
      expect(res.body.code).toBe('NOT_A_GUEST');
    });

    it('devenu un vrai compte, invite dans sa liste perso qui devient un groupe', async () => {
      const g = await guest();
      await claim(g).expect(202);
      await http()
        .post('/api/auth/verify-email')
        .send({ token: lastTokenSentTo(t.mail, email) })
        .expect(200);
      const [list] = (await http().get('/api/groups').set(g.auth)).body as {
        id: string;
      }[];
      await http()
        .post(`/api/groups/${list.id}/invitations`)
        .set(g.auth)
        .send({})
        .expect(201);
      const after = await http()
        .get(`/api/groups/${list.id}`)
        .set(g.auth)
        .expect(200);
      expect(after.body.personal).toBe(false);
    });

    it('déjà dans un groupe, ne transforme pas sa liste perso en second groupe', async () => {
      const owner = await createUser(t, 'Adrien');
      const { code } = await invitationCode(owner);
      const g = await guest();
      await http()
        .post('/api/invitations/accept')
        .set(g.auth)
        .send({ code })
        .expect(200);
      await claim(g).expect(202);
      await http()
        .post('/api/auth/verify-email')
        .send({ token: lastTokenSentTo(t.mail, email) })
        .expect(200);
      const list = await t.prisma.group.findFirstOrThrow({
        where: { personal: true },
      });
      const res = await http()
        .post(`/api/groups/${list.id}/invitations`)
        .set(g.auth)
        .send({})
        .expect(409);
      expect(res.body.code).toBe('TOO_MANY_GROUPS');
    });
  });

  describe('création du compte avec Google', () => {
    const googleUser: FakeGoogleUser = {
      sub: 'google-sub-guest',
      email: 'camille@exemple.fr',
      email_verified: true,
      name: 'Camille Google',
    };

    async function claimWithGoogle(cookie: string | null, user = googleUser) {
      google.next = user;
      const start = http()
        .get('/api/auth/google')
        .query({ claim: '1', next: '/alone' });
      if (cookie) start.set('Cookie', `canapact_rt=${cookie}`);
      const res = await start.expect(302);
      const location = new URL(res.headers.location as string);
      const stateCookie = (
        (res.headers['set-cookie'] as unknown as string[]) ?? []
      ).find((c) => c.startsWith('canapact_oauth='))!;
      return http()
        .get('/api/auth/google/callback')
        .query({
          code: 'code-google',
          state: location.searchParams.get('state'),
        })
        .set('Cookie', stateCookie.split(';')[0])
        .expect(302);
    }

    it('transforme le compte invité, prénom Google si aucun choisi', async () => {
      const g = await guest();
      const res = await claimWithGoogle(g.cookie);
      expect(res.headers.location).toBe('http://canapact.test/alone');
      const user = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      expect(user).toMatchObject({
        email: 'camille@exemple.fr',
        googleId: 'google-sub-guest',
        displayName: 'Camille Google',
      });
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(await t.prisma.user.count()).toBe(1);
    });

    it('garde le prénom choisi en invité', async () => {
      const g = await guest({ displayName: 'Cam' });
      await claimWithGoogle(g.cookie);
      const user = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      expect(user.displayName).toBe('Cam');
    });

    it('refuse un compte Google qui a déjà un compte Canapact', async () => {
      await t.prisma.user.create({
        data: {
          email: 'camille@exemple.fr',
          displayName: 'Camille',
          emailVerifiedAt: new Date(),
        },
      });
      const g = await guest();
      const res = await claimWithGoogle(g.cookie);
      expect(res.headers.location).toBe(
        'http://canapact.test/save?error=google_guest_conflict',
      );
      const me = await t.prisma.user.findUniqueOrThrow({ where: { id: g.id } });
      expect(me.email).toBeNull();
    });

    it('sans session invitée, simple connexion Google', async () => {
      const res = await claimWithGoogle(null);
      expect(res.headers.location).toBe('http://canapact.test/alone');
      const users = await t.prisma.user.findMany();
      expect(users).toHaveLength(1);
      expect(users[0].googleId).toBe('google-sub-guest');
    });
  });

  describe('suppression', () => {
    it('se supprime sans adresse ni mot de passe', async () => {
      const g = await guest();
      await http().post('/api/me/delete').set(g.auth).send({}).expect(204);
      expect(await t.prisma.user.count()).toBe(0);
      expect(await t.prisma.group.count()).toBe(0);
    });

    it('exporte ses données', async () => {
      const g = await guest();
      const res = await http().get('/api/me/export').set(g.auth).expect(200);
      expect(res.body.account).toMatchObject({ email: null, guest: true });
      expect(res.body.groups[0]).toMatchObject({ personal: true });
    });

    it(`purge les invités sans visite depuis 30 jours, pas les autres`, async () => {
      const now = new Date();
      const old = await guest();
      const recent = await guest();
      const verified = await createUser(t, 'Adrien');
      await t.prisma.user.update({
        where: { id: old.id },
        data: {
          lastActiveAt: new Date(now.getTime() - 31 * DAY_MS),
          createdAt: new Date(now.getTime() - 40 * DAY_MS),
        },
      });
      // Créé il y a plus de 7 jours sans adresse confirmée : ce n'est pas
      // une inscription abandonnée pour autant.
      await t.prisma.user.update({
        where: { id: recent.id },
        data: {
          lastActiveAt: new Date(now.getTime() - 29 * DAY_MS),
          createdAt: new Date(now.getTime() - 40 * DAY_MS),
        },
      });
      await t.prisma.user.update({
        where: { id: verified.id },
        data: { lastActiveAt: new Date(now.getTime() - 60 * DAY_MS) },
      });

      const report = await t.app.get(RetentionService).purge(now);
      expect(report).toMatchObject({ guestAccounts: 1, unverifiedAccounts: 0 });
      const left = (await t.prisma.user.findMany()).map((u) => u.id).sort();
      expect(left).toEqual([recent.id, verified.id].sort());
      // Sa liste perso part avec lui.
      expect(await t.prisma.group.count({ where: { personal: true } })).toBe(1);
    });
  });
});
