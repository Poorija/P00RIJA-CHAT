/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

const CACHE_NAME = 'poorija-chat-v2.24.2-chat-v59';

// Live endpoints proxied by nginx: never cached, always straight to the network.
const NETWORK_ONLY_PREFIXES = [
  '/Monitor_Server', '/healthz', '/admin/', '/peerjs', '/chat-signal',
  '/chat-health', '/turn-config', '/cert-status', '/push/'
];
// App shell code: served network-first so a deployed fix reaches installed
// PWAs on the next launch instead of being pinned by the cache-first match
// below (which ignores search params and therefore defeats ?v= busting).
const SHELL_PATTERN = /\.(?:html|css|js|webmanifest)$/i;
// What the app itself is made of: pages, code, styles, fonts, pictures, sounds
// and data files, all named with an extension. Only these are ever answered
// from the cache. Everything else a page asks for is a relay's answer and goes
// straight to the network: the cache below is keyed by path with the query cut
// off, and it kept those answers too. A Telegram pack import got its first few
// stickers from the relay and every one after as the same picture again, and a
// second pack came back as the first, description and all; /relay-identity,
// /relay-fronts and /transit-peers were pinned at their first answer the same
// way until the next release changed the cache's name.
const APP_FILE_PATTERN = /\.(?:html|js|mjs|css|webmanifest|json|txt|md|png|jpe?g|gif|webp|svg|ico|icns|woff2?|ttf|otf|wasm|mp3|ogg|wav|m4a)$/i;
const NETWORK_TIMEOUT_MS = 3500;
const SHARE_TARGET_URL = './index.html?share-target=1#share';
const SHARE_TARGET_CACHE_KEY = './__share_target__/latest';

// Core assets required for the app shell and initial lock screen
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './vendor/tailwind/tailwind.generated.css',
  './css/styles.css',
  './css/messenger.css',
  './css/chat-ui.css',
  './js/crypto-core.js',
  './js/stego.js',
  './js/qr-kit.js',
  './js/tools-extra.js',
  './js/local-link.js',
  './js/local-mesh.js',
  './js/local-room.js',
  './js/vault-profiles.js',
  './js/screen-guard.js',
  './js/crypto-config.js',
  './js/relay-hints.js',
  './js/app.js',
  './js/boot-shell.js',
  './js/boot-fonts.js',
  './js/inline-actions.js',
  './sw.js',
  './vendor/fontawesome/css/all.min.css',
  './vendor/hash-wasm/argon2.umd.min.js',
  './assets/icon-app.png',
  './assets/icon-app.svg',
  './fonts/Vazirmatn/Vazirmatn-VariableFont_wght.ttf',
  './fonts/Inter-Regular.ttf'
];

// Assets that can be loaded lazily in the background
const LAZY_ASSETS = [
  './js/chat/01-constants.js',
  './js/chat/02-media-vault.js',
  './js/chat/03-call-screen.js',
  './js/chat/04-call-layout.js',
  './js/chat/05-structured-messages.js',
  './js/chat/06-groups.js',
  './js/chat/07-conversation-lock.js',
  './js/chat/08-global-search.js',
  './js/chat/09-the-emoji-key.js',
  './js/chat/10-selection.js',
  './js/chat/11-group-permissions.js',
  './js/chat/12-group-call-mesh.js',
  './js/chat/13-group-call-stage.js',
  './js/chat/14-group-call-roster.js',
  './js/chat/15-group-call-render.js',
  './js/chat/16-group-call-signalling.js',
  './js/chat/17-file-manager.js',
  './js/chat/18-file-manager-2.js',
  './js/crypto/aad.js',
  './js/crypto/aad-bridge.js',
  './js/crypto/identity.js',
  './js/crypto/identity-bridge.js',
  './js/crypto/ratchet.js',
  './js/crypto/ratchet-bridge.js',
  './js/crypto/kt.js',
  './js/crypto/kt-bridge.js',
  './js/crypto/sender-keys.js',
  './js/crypto/sender-keys-bridge.js',
  './js/crypto/sframe.js',
  './js/crypto/sframe-bridge.js',
  './js/chat/19-forward-secrecy.js',
  './js/chat/20-call-rows.js',
  './js/chat/21-chat-list-filters.js',
  './js/chat/22-drafts.js',
  './js/chat/23-export-import.js',
  './js/chat/24-settings-panels.js',
  './js/chat/25-call-log.js',
  './js/chat/26-contacts.js',
  './js/chat/27-message-render.js',
  './js/chat/28-offline-envelopes.js',
  './js/chat/29-file-transfer.js',
  './js/chat/30-file-transfer-2.js',
  './js/chat/31-file-transfer-3.js',
  './js/chat/32-file-transfer-4.js',
  './js/chat/33-rail-header.js',
  './js/chat/34-sheets-profile-clocks.js',
  './js/chat/35-sheets-profile-clocks-2.js',
  './js/chat/36-sheets-profile-clocks-3.js',
  './js/chat/37-chat-tools.js',
  './js/chat/38-carrier.js',
  './js/chat/39-relay-call.js',
  './js/chat/40-route-finder.js',
  './js/chat/41-member-cards.js',
  './js/chat/42-path-manager.js',
  './js/chat/43-relay-link.js',
  './js/chat/44-device-beacon.js',
  './js/chat/45-text-format.js',
  './js/chat/46-saved-messages.js',
  './js/chat/47-scheduled-send.js',
  './js/chat/48-key-verify.js',
  './js/chat/49-message-requests.js',
  './js/chat/50-live-location.js',
  './js/chat/51-envelope-privacy.js',
  './js/chat/52-relay-mirrors.js',
  './js/chat/53-native-proxy.js',
  './js/chat/54-link-preview.js',
  './js/chat/55-gifs-and-keyboard-stickers.js',
  './js/chat/56-sticker-motion.js',
  './js/chat/57-sibling-files.js',
  './js/chat/58-device-roster.js',
  './js/chat/59-device-link.js',
  './js/chat/60-call-audio.js',
  './js/chat/61-relay-directory.js',
  './js/chat/62-guest-mode.js',
  './js/chat/63-relay-choice.js',
  './js/chat/64-photos.js',
  './js/chat/65-identity-move.js',
  './js/chat/66-key-transparency.js',
  './js/chat/67-path-race.js',
  './js/chat/68-sfu-call.js',
  './js/chat/69-notice-hints.js',
  './js/chat/70-thread-view.js',
  './js/chat/71-history-store.js',
  './js/chat/72-file-manager.js',
  './js/chat/73-message-menu.js',
  './js/chat/74-pack-manager.js',
  './js/chat/75-conversation-info.js',
  './js/chat/76-sticker-alpha.js',
  './js/chat/77-sticker-library.js',
  './js/chat/78-decoy-chats.js',
  './js/chat/sfu-worklet.js',
  './vendor/noise-suppressor/rnnoise-worklet.js',
  './vendor/noise-suppressor/rnnoise.wasm',
  './vendor/noise-suppressor/rnnoise_simd.wasm',
  './js/dialogs.js',
  './js/desktop-bridge.js',
  './js/metadata.js',
  './js/voice-changer.js',
  './js/help-content.js',
  './assets/pwa-icons/apple-touch-icon.png',
  './assets/pwa-icons/favicon-32.png',
  './js/advanced-crypto.js',
  './js/backup.js',
  './js/messenger.js',
  './js/messenger-settings.js',
  './js/nav-history.js',
  './js/image-formats.js',
  './js/update-check.js',
  './vendor/fontawesome/webfonts/fa-solid-900.woff2',
  './vendor/fontawesome/webfonts/fa-regular-400.woff2',
  './vendor/fontawesome/webfonts/fa-brands-400.woff2',
  './vendor/jszip/jszip.min.js',
  './vendor/lottie/lottie_light.min.js',
  './vendor/lottie/lottie_canvas_worker.min.js',
  './vendor/lottie/lottie_light_canvas.min.js',
  './vendor/qrcodejs/qrcode.min.js',
  './vendor/jsqr/jsQR.js',
  './vendor/peerjs/peerjs.min.js',
  './vendor/mlkem/mlkem.bundle.min.js',
  './vendor/otpauth/otpauth.umd.min.js',
  './vendor/sileo/sileo.bundle.min.js',
  './assets/desktop-icons/system-settings.svg',
  './assets/desktop-icons/system-terminal.svg',
  './assets/desktop-icons/system-notes.svg',
  './assets/desktop-icons/system-folder.svg',
  './assets/profile-avatars/aegis-v2.svg',
  './assets/profile-avatars/cipher-v2.svg',
  './assets/profile-avatars/nebula-v2.svg',
  './assets/profile-avatars/onyx-v2.svg',
  './assets/profile-avatars/saffron-v2.svg',
  './assets/profile-avatars/teal-v2.svg',
  './fonts/BYekan.ttf',
  './fonts/tahoma.ttf'
];

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Only pre-cache core assets
    await cache.addAll(CORE_ASSETS);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      /* The notification keys' second copy is not an app cache and outlives
         every version (js/chat/69-notice-hints.js noticeCacheWrite). */
      keys.filter(key => key !== CACHE_NAME && key !== 'poorija-notice-v1').map(key => caches.delete(key))
    );

    // Background cache lazy assets — awaited, inside the waitUntil: the
    // promise used to be fire-and-forget, and a worker is free to stop once
    // its waitUntil settles, so an offline install could come up with the
    // core shell cached and half the chat modules missing — a boot that
    // looked installed and behaved broken. Failing one lazy asset must not
    // roll back the whole activation, so failures are counted, not thrown.
    const cache = await caches.open(CACHE_NAME);
    try {
      await Promise.allSettled(LAZY_ASSETS.map(async (asset) => {
        try {
          const response = await fetch(asset, { cache: 'no-store' });
          if (response && response.ok) await cache.put(asset, response);
        } catch (_error) { /* one miss is not a failed activation */ }
      }));
    } catch (err) { console.warn('Lazy caching failed:', err); }

    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method === 'POST' && url.searchParams.has('share-target')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const formData = await event.request.formData();
      const files = formData.getAll('files');
      const title = formData.get('title') || '';
      const text = formData.get('text') || '';
      const urlParam = formData.get('url') || '';

      const sharedData = {
        title,
        text,
        url: urlParam,
        /* A cap, because the whole of a shared file is base64-encoded into a
           JSON string inside the app-shell cache: a long video means three
           copies of itself in worker memory and a cache entry that size, on a
           phone. Above the cap the share is still delivered as text and a
           named note that the file was too large to carry. */
        files: await Promise.all(files.map(async (f) => {
          if (f.size > 32 * 1024 * 1024) {
            return { name: f.name, type: f.type, size: f.size, lastModified: f.lastModified, tooLarge: true };
          }
          const encoded = arrayBufferToBase64(await f.arrayBuffer());
          // Both keys, one value: the page reader looks for `base64`, while a
          // still-cached older page reads `content`. Cheaper than a lost file.
          return { name: f.name, type: f.type, size: f.size, lastModified: f.lastModified, base64: encoded, content: encoded };
        }))
      };

      await cache.put(SHARE_TARGET_CACHE_KEY, new Response(JSON.stringify(sharedData)));
      return Response.redirect(SHARE_TARGET_URL, 303);
    })());
    return;
  }

  if (event.request.method !== 'GET') return;

  const sameOrigin = url.origin === self.location.origin;
  if (sameOrigin && NETWORK_ONLY_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return; // let the browser talk to the signalling/TURN/admin services directly
  }

  const isNavigation = event.request.mode === 'navigate';
  if (!isNavigation && !(sameOrigin && APP_FILE_PATTERN.test(url.pathname))) {
    return; // a relay's answer, or another origin's: never kept, never replayed
  }
  const isShell = sameOrigin && (isNavigation || SHELL_PATTERN.test(url.pathname));

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    const fromNetwork = async () => {
      const response = await fetch(event.request);
      if (response && response.status === 200 && (url.protocol === 'http:' || url.protocol === 'https:')) {
        /* Stored under the bare URL, read back with ignoreSearch either way:
           entries used to be keyed with the ?v= tag while every lookup
           ignored it, so a release that bumped the tag without bumping
           CACHE_NAME left two generations of the same file in the cache — and
           the oldest one is what a lookup could hand back. One key per asset,
           whatever its tag. */
        const bare = new Request(url.origin + url.pathname);
        cache.put(bare, response.clone()).catch(() => { /* quota */ });
      }
      return response;
    };

    if (isShell) {
      // Network-first with a short leash: a slow or offline network falls back
      // to the cached shell, a reachable one always wins so updates land.
      try {
        const raced = await Promise.race([
          fromNetwork(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('slow-network')), NETWORK_TIMEOUT_MS))
        ]);
        if (raced) return raced;
      } catch (error) { /* fall through to the cache */ }
      const cached = await cache.match(event.request, { ignoreSearch: true });
      if (cached) return cached;
      if (isNavigation) {
        const shell = await cache.match('./index.html', { ignoreSearch: true });
        if (shell) return shell;
      }
      return fromNetwork();
    }

    // Immutable-ish assets (fonts, vendor bundles, icons): cache-first.
    const cachedResponse = await cache.match(event.request, { ignoreSearch: true });
    if (cachedResponse) return cachedResponse;
    try {
      return await fromNetwork();
    } catch (e) {
      if (isNavigation) {
        return cache.match('./index.html', { ignoreSearch: true });
      }
      throw e;
    }
  })());
});


self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/* The delivery end of Web Push. Without this listener the browser receives the
   message, finds nothing to display it with, and — because the subscription is
   userVisibleOnly — falls back to its own "this site was updated in the
   background" notice or penalises the subscription outright. The server never
   sends anything but a fixed line: no sender, no preview, no message text, so
   there is nothing here to leak on a locked screen. */
/* How many arrivals the counter bubble on the installed icon should show.
 *
 * Counted from the notifications the OS is currently holding, not from a
 * variable: that list is the only tally that survives a service-worker
 * restart, and a worker is stopped and restarted between pushes as a matter of
 * course.
 *
 * The number is only reported. It is NOT painted here, and the Badging API is
 * never called from this file, although self.navigator.setAppBadge and
 * clearAppBadge are both present in worker scope and pass a typeof check.
 * Calling either of them from a service worker kills the renderer process
 * outright — the app window disappears, taking the unlocked vault with it. So
 * the worker sends the number to whatever windows exist and the page, where
 * the same API is well behaved and syncAppBadge() has always used it, paints
 * it. When no window exists there is nothing to paint on: the count still
 * reaches the user, in the notification's own "N unread" line, and the page
 * asks for it the moment it opens. */
/* Every row carries the RUNNING TOTAL for its tag, not its own single arrival,
   so rows sharing a tag are folded with max() and never added up. Adding them
   is what produced 1, 2, 4, 8, 16, 32, 64 on a real phone: see the note on
   showPushNotice() below. Rows with different tags — a call beside a chat —
   are genuinely separate and do add. */
async function outstandingNoticeCount() {
  try {
    const showing = await self.registration.getNotifications();
    const highestPerTag = new Map();
    showing.forEach((item) => {
      const key = item.tag || 'poorija-chat';
      const running = Number(item.data?.count) || 1;
      highestPerTag.set(key, Math.max(highestPerTag.get(key) || 0, running));
    });
    return [...highestPerTag.values()].reduce((sum, value) => sum + value, 0);
  } catch (error) {
    return 0;
  }
}
/* An engine check, not a feature check, and the difference matters.
 *
 * self.navigator.setAppBadge and clearAppBadge are PRESENT in worker scope on
 * Chromium and pass a typeof test, and calling either one from there kills the
 * renderer process — the window disappears and the unlocked vault goes with
 * it. That was reproduced in this repository, which is why every other engine
 * is served by posting the number to the page instead.
 *
 * WebKit is the one engine where that does not help. An iOS web app on the
 * Home Screen has no page running when it is closed, and the icon's bubble is
 * the whole point of the feature: there is nothing to post to and nothing else
 * that paints it. So on WebKit, and only on WebKit, the worker paints it
 * itself. If a WebKit build ever behaves like Chromium here, this is the line
 * to take out. */
function workerMayPaintBadge() {
  const agent = String(self.navigator?.userAgent || '');
  if (!/AppleWebKit/i.test(agent)) return false;
  if (/Chrome|Chromium|Edg|OPR|SamsungBrowser/i.test(agent)) return false;
  return typeof self.navigator?.setAppBadge === 'function';
}
async function paintBadgeHere(count) {
  if (!workerMayPaintBadge()) return;
  try {
    if (count > 0) await self.navigator.setAppBadge(Math.min(99, count));
    else if (typeof self.navigator.clearAppBadge === 'function') await self.navigator.clearAppBadge();
  } catch (error) {
    /* A badge is a nicety; it is never a reason for a message not to arrive. */
  }
}
async function reportBadgeCount() {
  const count = await outstandingNoticeCount();
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  windows.forEach((client) => {
    try { client.postMessage({ type: 'poorija-badge', count }); } catch (error) { /* gone */ }
  });
  /* A page that is running paints it too, and setting the same number twice is
     harmless. When the app is shut this is the only one that happens. */
  await paintBadgeHere(count);
  return count;
}

/* The relay knows which language the device asked for when it subscribed and
   says so in the payload, so the count line does not have to be guessed here
   — the service worker has no access to the app's language setting. */
function unreadCountLine(count, lang) {
  if (count < 2) return '';
  return String(lang || '').toLowerCase().startsWith('fa')
    ? `${String(count).replace(/[0-9]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[digit])} پیام خوانده‌نشده.`
    : `${count} unread messages.`;
}

/* One arrival, one notice — and never the same arrival twice.
 *
 * A message that lands while the app is on screen is already announced by the
 * page itself, with the sender's name and the text, neither of which a
 * background notice is allowed to carry. Raising a system banner beside that
 * toast showed the user the same message twice. A window that is open but
 * hidden behind another app is not on screen and suppresses nothing.
 *
 * When the banner is warranted, the tag makes it replace its predecessor
 * instead of stacking identical rows, and renotify makes the device alert
 * again for each one, so every message is still announced. The running total
 * is read back off the row about to be replaced and carried on the new one. */
/* What the person asked a notification to say (js/chat/69-notice-hints.js).
 *
 * Two switches, off until turned on. For each that is on, the page keeps a key in
 * IndexedDB — the one thing here a worker can read that the locked vault cannot
 * give — and hands the same key to the person's contacts. A contact's push then
 * carries, beside the fixed line, the sender's name and the kind of thing
 * (and the start of a text), each encrypted under that key. The relay and the
 * push service saw bytes; the worker opens them and builds the line below.
 * Without the keys, or when anything fails to open, the fixed line is what is
 * shown: a notification that cannot say more says what it always said. */
/* The keys as last read, kept while this worker lives: a locked iPhone has been
   seen to give the worker nothing from IndexedDB after the first notice. */
let noticeKeysInMemory = null;
let noticeLastMiss = '';
async function readNoticeKeys() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const records = await readNoticeKeysFromDb();
    if (records) { noticeKeysInMemory = records; return records; }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (noticeKeysInMemory) { noticeLastMiss = 'idb:memory'; return noticeKeysInMemory; }
  const cached = await readNoticeKeysFromCache();
  noticeLastMiss = cached ? 'idb:cache' : 'idb:none';
  if (cached) noticeKeysInMemory = cached;
  return cached;
}
/* The second copy (js/chat/69-notice-hints.js noticeCacheWrite): raw keys,
   imported here. Only the open profile's accounts, as above. */
async function readNoticeKeysFromCache() {
  try {
    if (typeof caches === 'undefined') return null;
    const cache = await caches.open('poorija-notice-v1');
    const requests = await cache.keys();
    const records = [];
    let openProfile = '';
    const found = [];
    for (const request of requests) {
      if (!/\/__notice-keys\//.test(request.url)) continue;
      const response = await cache.match(request);
      const value = response ? await response.json().catch(() => null) : null;
      if (value && Array.isArray(value.raw)) found.push(value);
    }
    found.sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
    openProfile = found[0]?.profile || '';
    for (const value of found) {
      if (openProfile && value.profile && value.profile !== openProfile) continue;
      const list = [];
      for (const pair of value.raw.slice(0, 600)) {
        const key = async (b64) => (b64 ? self.crypto.subtle.importKey('raw', noticeFromBase64(b64), { name: 'AES-GCM' }, false, ['decrypt']) : null);
        list.push({ s: await key(pair.s), p: await key(pair.p), name: pair.name || '', ...(pair.pic ? { pic: pair.pic } : {}) });
      }
      records.push({ list, show: value.show || {}, at: value.at, owner: value.owner || '', label: value.label || '', accounts: value.accounts || 1 });
    }
    return records.length ? records : null;
  } catch (error) { return null; }
}
function readNoticeKeysFromDb() {
  return new Promise((resolve) => {
    try {
      const factory = self.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
      if (!factory) { resolve(null); return; }
      const open = factory.open('poorija-notice', 1);
      open.onupgradeneeded = () => { try { open.result.createObjectStore('kv'); } catch (error) { /* exists */ } };
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        try {
          const db = open.result;
          /* One record per chat account of the open profile ('keys:<owner>',
             'open' = the profile); 'keys' is the single record of earlier versions. */
          const store = db.transaction('kv', 'readonly').objectStore('kv');
          const keysReq = store.getAllKeys();
          const valuesReq = store.getAll();
          valuesReq.onsuccess = () => {
            try { db.close(); } catch (error) { /* closed */ }
            const keys = keysReq.result || [];
            const values = valuesReq.result || [];
            const openAt = keys.indexOf('open');
            const openProfile = openAt >= 0 ? String(values[openAt] || '') : '';
            const records = [];
            keys.forEach((key, at) => {
              const value = values[at];
              if (!value || typeof value !== 'object') return;
              if (key === 'keys') { records.push(value); return; }
              if (typeof key !== 'string' || !key.startsWith('keys:')) return;
              const owner = key.slice(5);
              if (openProfile && owner.split(':')[0] !== openProfile) return;
              records.push(value);
            });
            resolve(records.length ? records : null);
          };
          valuesReq.onerror = () => { try { db.close(); } catch (error) { /* closed */ } resolve(null); };
        } catch (error) { resolve(null); }
      };
    } catch (error) { resolve(null); }
  });
}
function noticeFromBase64(text) {
  const raw = atob(String(text || '').replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) out[at] = raw.charCodeAt(at);
  return out;
}
async function openNoticePart(part, key) {
  if (!part || !key) return null;
  try {
    const plain = await self.crypto.subtle.decrypt({ name: 'AES-GCM', iv: noticeFromBase64(part.iv) }, key, noticeFromBase64(part.c));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch (error) {
    return null;
  }
}
const NOTICE_KIND_WORDS = {
  fa: { text: 'پیام جدید', sticker: 'استیکر', gif: 'گیف', photo: 'عکس', video: 'ویدیو', voice: 'پیام صوتی', audio: 'فایل صوتی', file: 'فایل', location: 'موقعیت مکانی' },
  en: { text: 'New message', sticker: 'Sticker', gif: 'GIF', photo: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio', file: 'File', location: 'Location' },
};
/* The title and body for a push that carries a hint, or null to keep the fixed
   line. Only what the person switched on is read, even if more arrived.

   Each contact has keys of their own, and a hint says nothing of whose it is, so
   every pair is tried: the pair that opens the name is the pair whose other half
   opens the line. A hint carries its own time and is not believed a day and a
   half later, or from the future. */
const NOTICE_FRESH_MS = 36 * 60 * 60 * 1000;
function noticeIsFresh(part) {
  const at = Number(part?.at || 0);
  return at > 0 && at <= Date.now() + 10 * 60 * 1000 && Date.now() - at <= NOTICE_FRESH_MS;
}
async function noticeFromHint(hint, lang) {
  if (!hint || typeof hint !== 'object') return null;
  const records = await readNoticeKeys();
  if (!Array.isArray(records)) return null;
  const usable = records.filter((item) => item && item.show && Array.isArray(item.list));
  const several = usable.length > 1 || usable.some((item) => Number(item.accounts || 1) > 1);
  for (const record of records) {
    const said = await noticeFromRecord(hint, lang, record);
    if (said) return { ...said, account: record.owner || '', accountLabel: several ? String(record.label || '') : '' };
  }
  noticeLastMiss = 'nokey';
  return null;
}
async function noticeFromRecord(hint, lang, record) {
  if (!record || !record.show || !Array.isArray(record.list)) return null;
  let name = '';
  let what = null;
  let pic = '';
  /* A part, or a list of them (a contact with several devices: one each). */
  const asList = (part) => (Array.isArray(part) ? part.slice(0, 4) : (part ? [part] : []));
  const nameParts = record.show.s ? asList(hint.n) : [];
  const whatParts = record.show.p ? asList(hint.p) : [];
  const tryParts = async (parts, key) => {
    for (const part of parts) {
      const opened = await openNoticePart(part, key);
      if (opened && noticeIsFresh(opened)) return opened;
    }
    return null;
  };
  for (const pair of record.list) {
    /* Both halves must open under the SAME contact's keys. The name shown is the
       one this device saved for that contact, never the one the hint carries. */
    const nameBox = nameParts.length ? await tryParts(nameParts, pair?.s) : null;
    const whatBox = whatParts.length ? await tryParts(whatParts, pair?.p) : null;
    const nameOk = !nameParts.length || nameBox;
    const whatOk = !whatParts.length || whatBox;
    if (!nameOk || !whatOk || (!nameBox && !whatBox)) continue;
    if (nameBox) name = String(pair.name || '').trim().slice(0, 60);
    if (nameBox && pair.pic) pic = String(pair.pic);
    if (whatBox) what = whatBox;
    break;
  }
  if (!name && !what) return null;
  const fa = String(lang || '').toLowerCase().startsWith('fa');
  const words = NOTICE_KIND_WORDS[fa ? 'fa' : 'en'];
  const kind = what && words[what.k] ? what.k : 'text';
  const line = what ? ((kind === 'text' && String(what.t || '').trim()) ? String(what.t).trim().slice(0, 140) : words[kind]) : '';
  /* Two lines, as a messenger's: who, then what. Only the name on: the name,
     then "New message"; only the message on: the app's name, then the message. */
  const id = what ? String(what.i || '').slice(0, 24) : '';
  if (name) return { title: name, body: line || words.text, name, pic, id };
  return { title: '', body: line, name: '', pic: '', id };
}

async function showPushNotice(payload) {
  const tag = payload.tag || 'poorija-chat';
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const onScreen = windows.some((client) => client.visibilityState === 'visible' && client.focused);
  /* A test the person asked for is shown even with the app in front. */
  if (onScreen && !payload.test) {
    await reportBadgeCount();
    return;
  }
  /* Two things were assumed here and neither is true on WebKit.
     The first: that showing a notification with a tag REPLACES the one already
     carrying it. Chromium does; iOS does not, so the rows stacked up. They are
     closed by hand instead, which is correct on both.
     The second: that the rows could be added up to get a total. Each row holds
     the running total for its tag, so adding rows that are all still on screen
     squares the problem — 1, then 1+1, then 1+2+1, then 1+2+4+1: the sum of
     2^0..2^(n-1) plus one is 2^n, which is exactly the 1, 2, 4, 8, 16, 32, 64
     a phone reported. The newest row already knows the total, so the highest
     one is the answer and the new count is that plus this single arrival. */
  /* Said more, if the person asked for it and the keys are here. */
  let said = null;
  noticeLastMiss = '';
  try { said = payload.hint ? await noticeFromHint(payload.hint, payload.lang) : null; } catch (error) { said = null; noticeLastMiss = 'error'; }
  const fa = String(payload.lang || '').toLowerCase().startsWith('fa');
  /* The bare notices of one account stack into one row that counts them
     ("4 unread messages"); a notice that says who and what stands on its own,
     one per message, as a messenger's do. iOS does not replace a row by its
     tag, so the counted row is closed by hand. */
  const showing = said ? [] : await self.registration.getNotifications({ tag });
  const running = showing.reduce((highest, item) => Math.max(highest, Number(item.data?.count) || 1), 0);
  const count = said ? 1 : running + 1;
  showing.forEach((item) => item.close());
  let title;
  let body;
  if (said) {
    const who = said.title || payload.title || 'P00RIJA Chat';
    /* With several chat accounts on the device, which one it is for first:
       "account ← sender" (fa) / "account → sender". */
    title = said.accountLabel ? `${said.accountLabel} ${fa ? '←' : '→'} ${who}` : who;
    body = said.body || '';
  } else {
    title = payload.title || 'P00RIJA Chat';
    body = payload.test ? (payload.body || '') : (count > 1 ? unreadCountLine(count, payload.lang) : (payload.body || ''));
  }
  const ownTag = said ? `${tag}:${said.id || Date.now().toString(36)}` : tag;
  await self.registration.showNotification(title, {
    body,
    tag: ownTag,
    renotify: true,
    icon: (said && said.pic) || './assets/pwa-icons/icon-192.png',
    badge: './assets/pwa-icons/icon-192.png',
    data: {
      url: payload.url || './index.html#chat', ...(payload.data || {}), count,
      ...(said && said.account ? { account: said.account } : {}),
      /* Why a hint was there and did not open: read back by the page's
         notification settings (69-notice-hints.js), so a phone can say it. */
      ...(payload.hint && !said ? { why: noticeLastMiss || 'nokey' } : {}),
    },
  });
  await reportBadgeCount();
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    payload = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(Promise.all([showPushNotice(payload), acknowledgePush(payload)]));
});

/* "Delivered": the relay put a one-time token on the push of a message, and
   telling it the push reached this device lets it give the sender the second
   tick, as a messenger does when the notification arrives. The token says
   nothing else; the relay forgets it once used. */
async function acknowledgePush(payload) {
  const token = String(payload?.ack || '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return;
  let url = '';
  try {
    const given = new URL(String(payload.au || ''), self.registration.scope);
    url = /^https?:$/.test(given.protocol) && /\/chat-push-ack$/.test(given.pathname) ? given.href : new URL('./chat-push-ack', self.registration.scope).href;
  } catch (error) { url = new URL('./chat-push-ack', self.registration.scope).href; }
  try {
    await fetch(url, { method: 'POST', body: token, headers: { 'Content-Type': 'text/plain' }, credentials: 'omit', cache: 'no-store', keepalive: true });
  } catch (error) { /* the app opening says delivered anyway */ }
}

/* Swiping a notice away is the user saying they have seen it; the bubble has
   to agree or it counts things that are no longer anywhere on the device. */
self.addEventListener('notificationclose', (event) => {
  event.waitUntil(reportBadgeCount());
});

/* Two questions only the page can answer, so it asks rather than being asked:
   whether the chat has actually been read (it can see that the conversation is
   open and unlocked, which nothing in here can), and what the counter should
   say when a window has just opened onto a pile of notices that arrived while
   the app was shut. */
self.addEventListener('message', (event) => {
  const kind = event.data?.type;
  if (kind === 'poorija-clear-notifications') {
    event.waitUntil((async () => {
      const showing = await self.registration.getNotifications();
      showing.forEach((item) => item.close());
      await reportBadgeCount();
    })());
    return;
  }
  if (kind === 'poorija-badge-query') {
    event.waitUntil(reportBadgeCount());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    await reportBadgeCount();
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    let chatClient = null;

    for (const client of allClients) {
      const url = new URL(client.url);
      if (url.pathname.includes('index.html') || url.pathname === '/') {
        chatClient = client;
        break;
      }
    }

    /* Where the relay asked us to land. It has been setting this on every push
       and nothing read it; the hard-coded path below disagreed with it too. */
    const account = String(event.notification?.data?.account || '');
    const baseUrl = event.notification?.data?.url || './index.html#chat';
    const targetUrl = account ? `${baseUrl}${baseUrl.includes('#') ? '&' : '#'}account=${encodeURIComponent(account)}` : baseUrl;
    if (chatClient) {
      if ('focus' in chatClient) {
        await chatClient.focus();
      }
      if (account) { try { chatClient.postMessage({ type: 'poorija-open-account', account }); } catch (_error) { /* the hash carries it */ } }
      /* FOCUS ONLY. navigate() on a client that is already showing the app is
         a full reload: the page is torn down and rebuilt, which in this app
         means the vault closes and the person is back at the lock screen —
         for the crime of tapping the notification that told them a message had
         arrived. Navigate only when the window is somewhere else entirely. */
      const alreadyHere = (() => {
        try {
          const here = new URL(chatClient.url);
          const want = new URL(targetUrl, self.location.href);
          return here.origin === want.origin && here.pathname === want.pathname;
        } catch (_error) {
          return true;
        }
      })();
      if (!alreadyHere && 'navigate' in chatClient) {
        await chatClient.navigate(targetUrl);
      }
      return;
    }

    await self.clients.openWindow(targetUrl);
  })());
});
