import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';
import { createVuetify } from 'vuetify';
import App from '@/App.vue';
import { i18n } from '@/plugins/i18n';
import { createAppRouter } from '@/router';
import { fakeUser, fetchByUrl } from '@/test/setup';
import { rick, titleOf } from '@/test/titles';

const session = [200, { accessToken: 'jwt', user: fakeUser }] as const;
const nousDeux = {
  id: 'g1',
  name: 'Nous deux',
  role: 'OWNER',
  memberCount: 2,
  activeTitleCount: 0,
  personal: false,
};
const LINK = 'https://youtu.be/dQw4w9WgXcQ?si=partage';
const resolveUrl = (url: string) =>
  `/api/media/resolve?${new URLSearchParams({ url })}`;

async function settle() {
  await flushPromises();
  await new Promise((r) => setTimeout(r, 0));
  await flushPromises();
}

async function mountApp() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/alone');
  await router.isReady();
  const wrapper = mount(App, {
    global: { plugins: [pinia, router, i18n, createVuetify()] },
    attachTo: document.body,
  });
  await settle();
  return wrapper;
}

function el<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Introuvable : ${selector}`);
  return found;
}

/** Corps JSON du dernier appel à une URL. */
function sentTo(fetchMock: ReturnType<typeof fetchByUrl>, url: string) {
  const call = fetchMock.mock.calls
    .filter(
      (c) => c[0] === url && (c as unknown as [string, RequestInit])[1]?.body,
    )
    .at(-1) as unknown as [string, RequestInit] | undefined;
  return call ? JSON.parse(call[1].body as string) : undefined;
}

function stubClipboard(readText: () => Promise<string>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { readText: vi.fn(readText) },
    configurable: true,
  });
}

async function openSheet() {
  el('[data-test="add-fab"]').click();
  await settle();
}

describe('ajout d’un titre par lien', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'clipboard');
    document.body.innerHTML = '';
  });

  it('affiche la liste du groupe actif', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [nousDeux]]],
        '/api/groups/g1/titles': [[200, [titleOf(rick)]]],
      }),
    );
    const wrapper = await mountApp();

    const row = wrapper.find('[data-test="title-row"]');
    expect(row.text()).toContain('Never Gonna Give You Up');
    expect(row.text()).toContain('Rick Astley · 3:33');
    expect(row.find('img').attributes('src')).toBe(rick.thumbnailUrl);
    expect(row.find('img').attributes('referrerpolicy')).toBe('no-referrer');
  });

  it('montre le compteur de titres en cours', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [{ ...nousDeux, activeTitleCount: 12 }]]],
        '/api/groups/g1/titles': [[200, [titleOf(rick)]]],
      }),
    );
    const wrapper = await mountApp();

    expect(wrapper.find('[data-test="active-count"]').text()).toBe(
      '12/50 en cours',
    );
  });

  it('liste pleine : l’ajout le dit tout de suite, sans formulaire', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [{ ...nousDeux, activeTitleCount: 50 }]]],
        '/api/groups/g1/titles': [[200, []]],
      }),
    );
    const wrapper = await mountApp();
    expect(wrapper.find('[data-test="active-count"]').text()).toContain(
      'Liste pleine',
    );

    await openSheet();
    expect(el('[data-test="active-full"]').textContent).toContain(
      'Regardez-en un ensemble',
    );
    expect(document.querySelector('[data-test="link"]')).toBeNull();
    expect(document.querySelector('[data-test="add-submit"]')).toBeNull();
  });

  it('colle le lien, montre l’aperçu et ajoute avec « Sans moi, ok » présélectionné', async () => {
    stubClipboard(() => Promise.resolve(`Regarde ça ${LINK}`));
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [
        [200, []],
        [201, titleOf(rick)],
        [200, [titleOf(rick)]],
      ],
      [resolveUrl(LINK)]: [[200, rick]],
    });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = await mountApp();
    expect(wrapper.text()).toContain('Appuyez sur « + »');

    await openSheet();
    expect(el('[data-test="add-sheet"]').textContent).toContain(
      'Dans « Nous deux »',
    );
    expect(el<HTMLButtonElement>('[data-test="add-submit"]').disabled).toBe(
      true,
    );

    el('[data-test="paste"]').click();
    await settle();

    const preview = el('[data-test="preview"]');
    expect(preview.textContent).toContain('Never Gonna Give You Up');
    expect(preview.textContent).toContain('Rick Astley · 3:33');
    expect(
      el('[data-test="status-OK_ALONE"]').getAttribute('aria-checked'),
    ).toBe('true');

    el('[data-test="add-submit"]').click();
    await settle();

    expect(sentTo(fetchMock, '/api/groups/g1/titles')).toEqual({
      url: rick.url,
      status: 'OK_ALONE',
    });
    expect(wrapper.find('[data-test="title-row"]').text()).toContain(
      'Never Gonna Give You Up',
    );
    expect(document.body.textContent).toContain('Ajouté à « Nous deux »');
  });

  it('envoie l’avis choisi', async () => {
    stubClipboard(() => Promise.resolve(LINK));
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [
        [200, []],
        [201, titleOf(rick, { mine: 'TOGETHER', view: 'TOGETHER' })],
        [200, [titleOf(rick, { mine: 'TOGETHER', view: 'TOGETHER' })]],
      ],
      [resolveUrl(LINK)]: [[200, rick]],
    });
    vi.stubGlobal('fetch', fetchMock);
    await mountApp();
    await openSheet();
    el('[data-test="paste"]').click();
    await settle();

    el('[data-test="status-TOGETHER"]').click();
    await settle();
    el('[data-test="add-submit"]').click();
    await settle();

    expect(sentTo(fetchMock, '/api/groups/g1/titles').status).toBe('TOGETHER');
  });

  it('explique pourquoi un lien est refusé', async () => {
    const odd = 'https://exemple.fr/x';
    stubClipboard(() => Promise.resolve(odd));
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [nousDeux]]],
        '/api/groups/g1/titles': [[200, []]],
        [resolveUrl(odd)]: [[400, { code: 'UNSUPPORTED_URL' }]],
      }),
    );
    await mountApp();
    await openSheet();
    el('[data-test="paste"]').click();
    await settle();

    expect(el('[data-test="add-error"]').textContent).toContain(
      'Ce lien n’est pas pris en charge'.replace('’', "'"),
    );
    expect(document.querySelector('[data-test="preview"]')).toBeNull();
  });

  it('lien d’un site quelconque : titre de la page proposé et modifiable', async () => {
    const page = 'https://www.allocine.fr/film/dune';
    const media = {
      source: 'LINK',
      externalId: page,
      url: page,
      title: 'Dune - film 2021 - AlloCiné',
      author: 'AlloCiné',
      thumbnailUrl: 'https://img.allocine.fr/dune.jpg',
      durationSec: null,
    };
    stubClipboard(() => Promise.resolve(page));
    const added = titleOf({ ...rick, ...media, title: 'Dune' } as never);
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [
        [200, []],
        [201, added],
        [200, [added]],
      ],
      [resolveUrl(page)]: [[200, media]],
    });
    vi.stubGlobal('fetch', fetchMock);
    await mountApp();
    await openSheet();
    el('[data-test="paste"]').click();
    await settle();

    expect(el('[data-test="preview"]').textContent).toContain('AlloCiné');
    const title = el<HTMLInputElement>('[data-test="custom-title"] input');
    expect(title.value).toBe('Dune - film 2021 - AlloCiné');

    // Titre vidé : impossible d'ajouter.
    title.value = '  ';
    title.dispatchEvent(new Event('input'));
    await settle();
    expect(el<HTMLButtonElement>('[data-test="add-submit"]').disabled).toBe(
      true,
    );

    title.value = 'Dune';
    title.dispatchEvent(new Event('input'));
    await settle();
    el('[data-test="add-submit"]').click();
    await settle();

    expect(sentTo(fetchMock, '/api/groups/g1/titles')).toEqual({
      url: page,
      title: 'Dune',
      status: 'OK_ALONE',
    });
  });

  it('texte sans lien : titre libre, ajouté sans aperçu', async () => {
    const free = titleOf({
      ...rick,
      source: 'MANUAL',
      url: null,
      title: 'Le Seigneur des anneaux',
      author: null,
      thumbnailUrl: null,
      durationSec: null,
    } as never);
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [
        [200, []],
        [201, free],
        [200, [free]],
      ],
    });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = await mountApp();
    await openSheet();

    const input = el<HTMLInputElement>('[data-test="link"] input');
    input.value = 'Le Seigneur des anneaux';
    input.dispatchEvent(new Event('input'));
    await settle();

    expect(el('[data-test="preview"]').textContent).toContain('Titre libre');
    expect(document.querySelector('[data-test="preview-btn"]')).toBeNull();
    el('[data-test="status-TOGETHER"]').click();
    await settle();
    el('[data-test="add-submit"]').click();
    await settle();

    expect(sentTo(fetchMock, '/api/groups/g1/titles')).toEqual({
      title: 'Le Seigneur des anneaux',
      status: 'TOGETHER',
    });
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/media')),
    ).toHaveLength(0);
    // Pas de lien : la ligne n'en affiche pas.
    const row = wrapper.find('[data-test="title-row"]');
    expect(row.text()).toContain('Le Seigneur des anneaux');
    expect(row.find('a').exists()).toBe(false);
  });

  it('titre libre trop long : le dit, sans bouton d’ajout actif', async () => {
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [nousDeux]]],
        '/api/groups/g1/titles': [[200, []]],
      }),
    );
    await mountApp();
    await openSheet();
    const input = el<HTMLInputElement>('[data-test="link"] input');
    input.value = 'x'.repeat(201);
    input.dispatchEvent(new Event('input'));
    await settle();

    expect(el('[data-test="add-error"]').textContent).toContain(
      '200 caractères',
    );
    expect(el<HTMLButtonElement>('[data-test="add-submit"]').disabled).toBe(
      true,
    );
  });

  it('signale un titre déjà dans la liste', async () => {
    stubClipboard(() => Promise.resolve(LINK));
    vi.stubGlobal(
      'fetch',
      fetchByUrl({
        '/api/auth/refresh': [session],
        '/api/groups': [[200, [nousDeux]]],
        '/api/groups/g1/titles': [
          [200, []],
          [409, { code: 'TITLE_ALREADY_IN_GROUP' }],
        ],
        [resolveUrl(LINK)]: [[200, rick]],
      }),
    );
    await mountApp();
    await openSheet();
    el('[data-test="paste"]').click();
    await settle();
    el('[data-test="add-submit"]').click();
    await settle();

    expect(el('[data-test="add-error"]').textContent).toContain(
      'Déjà dans la liste',
    );
  });

  it('presse-papiers refusé : invite à coller dans le champ', async () => {
    stubClipboard(() => Promise.reject(new Error('NotAllowedError')));
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [[200, []]],
    });
    vi.stubGlobal('fetch', fetchMock);
    await mountApp();
    await openSheet();
    el('[data-test="paste"]').click();
    await settle();

    expect(el('[data-test="add-error"]').textContent).toContain(
      'Collez le lien dans le champ',
    );
  });

  it('sans presse-papiers : saisie à la main du lien', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [[200, []]],
      [resolveUrl(LINK)]: [[200, rick]],
    });
    vi.stubGlobal('fetch', fetchMock);
    await mountApp();
    await openSheet();
    expect(document.querySelector('[data-test="paste"]')).toBeNull();

    const input = el<HTMLInputElement>('[data-test="link"] input');
    expect(el('[data-test="add-hint"]').textContent).toContain(
      'n’importe quel site'.replace('’', "'"),
    );

    input.value = LINK;
    input.dispatchEvent(new Event('input'));
    await settle();
    el('[data-test="preview-btn"]').click();
    await settle();
    expect(el('[data-test="preview"]').textContent).toContain(
      'Never Gonna Give You Up',
    );
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/media')),
    ).toHaveLength(1);
  });

  it('collage direct dans le champ : aperçu une fois le texte inséré', async () => {
    const fetchMock = fetchByUrl({
      '/api/auth/refresh': [session],
      '/api/groups': [[200, [nousDeux]]],
      '/api/groups/g1/titles': [[200, []]],
      [resolveUrl(LINK)]: [[200, rick]],
    });
    vi.stubGlobal('fetch', fetchMock);
    await mountApp();
    await openSheet();

    // Ordre du navigateur : l'événement paste, ses microtâches, puis
    // l'insertion du texte (événement input).
    const input = el<HTMLInputElement>('[data-test="link"] input');
    input.dispatchEvent(new Event('paste', { bubbles: true }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    input.value = LINK;
    input.dispatchEvent(new Event('input'));
    await settle();

    expect(document.querySelector('[data-test="add-error"]')).toBeNull();
    expect(el('[data-test="preview"]').textContent).toContain(
      'Never Gonna Give You Up',
    );
  });
});
