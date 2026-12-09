import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createVuetify } from 'vuetify';
import { i18n } from '@/plugins/i18n';
import { useAuthStore } from '@/features/auth/store';
import { fakeUser, jsonResponse } from '@/test/setup';
import PushSettings from './PushSettings.vue';
import { forgetPushDevice, syncPush } from './push';

const KEY = 'BAAA'; // clé « publique » factice (base64url)
const sub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/tel',
  options: { applicationServerKey: null },
  toJSON: () => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/tel',
    keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) },
  }),
  unsubscribe: vi.fn(() => Promise.resolve(true)),
};

/** Navigateur qui gère le push : service worker, PushManager, Notification. */
function fakeBrowser(permission: NotificationPermission, subscribed: boolean) {
  let current = subscribed ? sub : null;
  const pushManager = {
    getSubscription: vi.fn(() => Promise.resolve(current)),
    subscribe: vi.fn(() => Promise.resolve((current = sub))),
  };
  sub.unsubscribe.mockImplementation(() => {
    current = null;
    return Promise.resolve(true);
  });
  const reg = { pushManager };
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal(
    'Notification',
    Object.assign(class {}, {
      permission,
      requestPermission: vi.fn(() => Promise.resolve('granted')),
    }),
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: () => Promise.resolve(reg),
      ready: Promise.resolve(reg),
    },
  });
  return pushManager;
}

function fakeApi(publicKey: string | null = KEY) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) =>
    Promise.resolve(
      url === '/api/push/config'
        ? jsonResponse(200, { publicKey })
        : jsonResponse(204),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function mountSettings() {
  const wrapper = mount(PushSettings, {
    global: { plugins: [i18n, createVuetify()] },
  });
  await flushPromises();
  return wrapper;
}

describe('notifications push', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useAuthStore().applySession({ accessToken: 'jwt', user: fakeUser });
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });

  it('masque le réglage quand le serveur n’a pas de clés', async () => {
    fakeBrowser('default', false);
    fakeApi(null);
    const wrapper = await mountSettings();
    expect(wrapper.find('[data-test="push-settings"]').exists()).toBe(false);
  });

  it('active : autorisation, abonnement puis envoi à l’API', async () => {
    const pushManager = fakeBrowser('default', false);
    const fetchMock = fakeApi();
    const wrapper = await mountSettings();
    await wrapper.find('[data-test="push-toggle"] input').setValue(true);
    await flushPromises();

    expect(pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === '/api/push/subscriptions' && init?.method === 'POST',
    );
    expect(JSON.parse(String(post?.[1]?.body))).toEqual(sub.toJSON());
    expect(localStorage.getItem('canapact.pushUser')).toBe(fakeUser.id);
  });

  it('ne redonne l’abonnement qu’au compte qui l’a activé', async () => {
    fakeBrowser('granted', true);
    const fetchMock = fakeApi();
    await syncPush('autre-compte');
    expect(fetchMock).not.toHaveBeenCalled();

    localStorage.setItem('canapact.pushUser', 'autre-compte');
    await syncPush('autre-compte');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/push/subscriptions',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('se désabonne à la déconnexion', async () => {
    fakeBrowser('granted', true);
    const fetchMock = fakeApi();
    localStorage.setItem('canapact.pushUser', fakeUser.id);
    await forgetPushDevice();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/push/subscriptions',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(localStorage.getItem('canapact.pushUser')).toBeNull();
  });
});
