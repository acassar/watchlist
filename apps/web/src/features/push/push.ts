import type { PushConfig, PushSubscriptionRequest } from '@watchlist/shared';
import { api } from '@/api/http';

/**
 * Notifications push sur cet appareil : le navigateur s'abonne auprès de son
 * service push (clé VAPID du serveur), puis l'abonnement est confié à l'API.
 * Le service worker (public/push-sw.js) affiche les notifications reçues.
 */

export const pushApi = {
  config: () => api<PushConfig>('/push/config', { auth: false }),
  subscribe: (body: PushSubscriptionRequest) =>
    api('/push/subscriptions', { method: 'POST', body }),
  unsubscribe: (endpoint: string) =>
    api('/push/subscriptions', { method: 'DELETE', body: { endpoint } }),
};

/** Le navigateur sait recevoir des notifications push. */
export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * iPhone / iPad hors de l'écran d'accueil : Safari n'offre les notifications
 * qu'à une app installée (« Sur l'écran d'accueil », iOS 16.4 et plus).
 */
export function needsIosInstall(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !standalone && !pushSupported();
}

/** Compte auquel l'abonnement de ce navigateur a été confié. */
const OWNER_KEY = 'canapact.pushUser';

function owner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function setOwner(userId: string | null) {
  try {
    if (userId) localStorage.setItem(OWNER_KEY, userId);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Stockage indisponible (navigation privée) : sans effet.
  }
}

/** Clé publique du serveur (null : notifications désactivées). */
export function pushConfig(): Promise<PushConfig> {
  return pushApi.config();
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/** Abonnement de ce navigateur, s'il existe. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

function toRequest(sub: PushSubscription): PushSubscriptionRequest {
  const json = sub.toJSON();
  return {
    endpoint: json.endpoint ?? sub.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
  };
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export type EnableResult = 'enabled' | 'denied' | 'unavailable';

/** Demande l'autorisation, abonne ce navigateur et le confie à l'API. */
export async function enablePush(userId: string): Promise<EnableResult> {
  const { publicKey } = await pushConfig();
  if (!publicKey || !pushSupported()) return 'unavailable';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) {
    // Clé du serveur changée : l'ancien abonnement ne sert plus.
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(publicKey),
  });
  await pushApi.subscribe(toRequest(sub));
  setOwner(userId);
  return 'enabled';
}

function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return true;
  const expected = base64UrlToBytes(publicKey);
  const actual = new Uint8Array(current);
  return (
    actual.length === expected.length &&
    actual.every((b, i) => b === expected[i])
  );
}

/** Coupe les notifications sur ce navigateur. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await pushApi.unsubscribe(sub.endpoint);
  await dropLocalPush();
}

/** Oublie l'abonnement côté navigateur seulement (compte supprimé). */
export async function dropLocalPush(): Promise<void> {
  setOwner(null);
  const sub = await currentSubscription();
  await sub?.unsubscribe();
}

/**
 * À l'ouverture, connecté : redonne l'abonnement de ce navigateur à l'API
 * (abonnement renouvelé par le navigateur, perdu côté serveur…). Seulement
 * pour le compte qui l'a activé : un autre compte doit l'activer lui-même.
 */
export async function syncPush(userId: string): Promise<void> {
  if (!pushSupported() || Notification.permission !== 'granted') return;
  if (owner() !== userId) return;
  const sub = await currentSubscription();
  if (!sub) return;
  const { publicKey } = await pushConfig();
  if (!publicKey) return;
  await pushApi.subscribe(toRequest(sub));
}

/** Déconnexion : l'appareil ne doit plus recevoir les notifications du compte. */
export async function forgetPushDevice(): Promise<void> {
  if (!pushSupported()) return;
  try {
    await disablePush();
  } catch {
    // Hors ligne : l'abonnement local disparaît quand même.
    await dropLocalPush().catch(() => undefined);
  }
}
