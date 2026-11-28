import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';
import { createVuetify } from 'vuetify';
import App from '@/App.vue';
import { i18n } from '@/plugins/i18n';
import { createAppRouter } from '@/router';
import { fakeUser, fetchByUrl } from '@/test/setup';
import { guestBanner, GUEST_BANNER_SNOOZE_MS } from './storage';

const guestUser = {
  ...fakeUser,
  id: 'guest-1',
  email: null,
  guest: true,
  displayName: 'Invité',
  emailVerified: false,
  hasPassword: false,
};
const guestSession = [200, { accessToken: 'jwt', user: guestUser }] as const;
const anonymous = [401, { code: 'UNAUTHENTICATED' }] as const;
const myList = {
  id: 'p1',
  name: 'Ma liste',
  role: 'OWNER',
  memberCount: 1,
  activeTitleCount: 0,
  personal: true,
};
const nousDeux = {
  id: 'g1',
  name: 'Nous deux',
  role: 'MEMBER',
  memberCount: 2,
  activeTitleCount: 0,
  personal: false,
};
const emptyTitles: unknown[] = [];

async function settle() {
  await flushPromises();
  await new Promise((r) => setTimeout(r, 0));
  await flushPromises();
}

async function mountAt(path: string) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const wrapper = mount(App, {
    global: { plugins: [pinia, router, i18n, createVuetify()] },
    attachTo: document.body,
  });
  await settle();
  return { wrapper, router };
}

function sentTo(fetchMock: ReturnType<typeof fetchByUrl>, url: string) {
  const call = fetchMock.mock.calls
    .filter(([u]) => u === url)
    .at(-1) as unknown as [string, RequestInit] | undefined;
  return call ? JSON.parse(call[1].body as string) : undefined;
}

function el(selector: string) {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Introuvable : ${selector}`);
  return found;
}

describe('mode invité (écrans)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('accueil : « Continuer en invité » ouvre la liste perso, avec le rappel', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [anonymous],
      '/api/auth/guest': [guestSession],
      '/api/groups': [[200, [myList]]],
      '/api/groups/p1/titles': [[200, emptyTitles]],
      '/api/groups/p1/playlists/sync': [[200, {}]],
    });
    vi.stubGlobal('fetch', fetchMock);
    const { router } = await mountAt('/');
    expect(router.currentRoute.value.name).toBe('welcome');

    el('[data-test="continue-guest"]').click();
    await settle();

    expect(sentTo(fetchMock, '/api/auth/guest')).toEqual({ locale: 'fr' });
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('alone'),
    );
    await settle();
    expect(el('[data-test="guest-banner"]').textContent).toContain('30 jours');
    // Seulement la liste perso : « Rejoindre un groupe » en haut à droite.
    expect(el('[data-test="guest-join"]').textContent).toContain(
      'Rejoindre un groupe',
    );
    expect(document.querySelector('[data-test="group-switcher"]')).toBeNull();
  });

  it('« Plus tard » cache le rappel quelques jours', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [guestSession],
        '/api/groups': [[200, [myList]]],
        '/api/groups/p1/titles': [[200, emptyTitles]],
        '/api/groups/p1/playlists/sync': [[200, {}]],
      }),
    );
    await mountAt('/alone');
    const later = [
      ...el('[data-test="guest-banner"]').querySelectorAll('button'),
    ].find((b) => b.textContent?.includes('Plus tard'))!;
    later.click();
    await settle();
    expect(document.querySelector('[data-test="guest-banner"]')).toBeNull();
    expect(guestBanner.snoozed('guest-1')).toBe(true);
    expect(
      guestBanner.snoozed('guest-1', Date.now() + GUEST_BANNER_SNOOZE_MS + 1),
    ).toBe(false);
  });

  it('lien d’invitation sans compte : rejoint en invité avec son prénom', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [anonymous],
      '/api/auth/guest': [
        [
          200,
          { accessToken: 'jwt', user: { ...guestUser, displayName: 'Lou' } },
        ],
      ],
      '/api/invitations/accept': [[200, nousDeux]],
      '/api/groups': [[200, [myList, nousDeux]]],
      '/api/groups/g1/titles': [[200, emptyTitles]],
      '/api/groups/g1/playlists/sync': [[200, {}]],
      '/api/groups/p1/titles': [[200, emptyTitles]],
      '/api/groups/p1/playlists/sync': [[200, {}]],
    });
    vi.stubGlobal('fetch', fetchMock);
    const { router, wrapper } = await mountAt('/join#token=secret');

    await wrapper.find('[data-test="join-as-guest"] input').setValue('Lou');
    await wrapper.find('[data-test="join-as-guest"]').trigger('submit');
    await settle();
    await settle();

    expect(sentTo(fetchMock, '/api/auth/guest')).toEqual({
      locale: 'fr',
      displayName: 'Lou',
    });
    expect(sentTo(fetchMock, '/api/invitations/accept')).toEqual({
      token: 'secret',
    });
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('alone'),
    );
    await settle();
    expect(el('[data-test="group-switcher"]').textContent).toContain(
      'Nous deux',
    );
  });

  it('invité : « Rejoindre un groupe » propose aussi de créer son compte', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [guestSession],
        '/api/groups': [[200, [myList]]],
      }),
    );
    const { wrapper } = await mountAt('/join');
    expect(wrapper.text()).toContain("Code d'invitation");
    expect(el('[data-test="join-claim"]').textContent).toContain(
      'Créer mon compte',
    );
  });

  it('invité qui veut s’inscrire : crée son compte en gardant ses données', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [guestSession],
      '/api/groups': [[200, [myList]]],
      '/api/auth/guest/claim': [[202]],
      '/api/me': [[200, { ...guestUser, displayName: 'Camille' }]],
    });
    vi.stubGlobal('fetch', fetchMock);
    const { router, wrapper } = await mountAt('/register');
    expect(router.currentRoute.value.name).toBe('claim');
    expect(wrapper.text()).toContain('rien ne se perd');

    const inputs = wrapper.findAll('form input');
    await inputs[0].setValue('Camille');
    await inputs[1].setValue('camille@exemple.fr');
    await inputs[2].setValue('plaid-et-the');
    await wrapper.find('form').trigger('submit');
    await settle();
    await settle();

    expect(sentTo(fetchMock, '/api/auth/guest/claim')).toEqual({
      displayName: 'Camille',
      email: 'camille@exemple.fr',
      password: 'plaid-et-the',
    });
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('check-email'),
    );
    await settle();
    expect(el('[data-test="claim-back"]').textContent).toContain(
      'Retour à ma liste',
    );
  });

  it('invité : se déconnecter demande confirmation', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [guestSession],
        '/api/groups': [[200, [myList]]],
        '/api/groups/p1/titles': [[200, emptyTitles]],
        '/api/groups/p1/playlists/sync': [[200, {}]],
        '/api/auth/logout': [[204]],
      }),
    );
    const { router } = await mountAt('/alone');
    el('[aria-label="Mon compte"]').click();
    await settle();
    el('[data-test="logout"]').click();
    await settle();
    expect(el('[data-test="guest-logout"]').textContent).toContain(
      "impossible d'y revenir",
    );
    expect(router.currentRoute.value.name).toBe('alone');
  });

  it('invité : créer un groupe renvoie vers la création de compte', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [guestSession],
        '/api/groups': [[200, [myList]]],
      }),
    );
    await mountAt('/groups/new');
    expect(el('[data-test="create-guest"]').textContent).toContain(
      'demande un compte',
    );
  });

  it('invité : se supprime sans retaper d’adresse', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [guestSession],
      '/api/groups': [[200, [myList]]],
      '/api/me/delete': [[204]],
    });
    vi.stubGlobal('fetch', fetchMock);
    const { router } = await mountAt('/settings');
    expect(el('[data-test="settings-guest"]').textContent).toContain(
      'Vous êtes en invité',
    );
    el('[data-test="delete-account"]').click();
    await settle();
    expect(document.querySelector('[data-test="confirm-email"]')).toBeNull();
    el('[data-test="confirm-delete"]').click();
    await settle();
    expect(sentTo(fetchMock, '/api/me/delete')).toEqual({});
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('welcome'),
    );
  });
});
