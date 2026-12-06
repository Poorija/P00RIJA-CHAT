/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* What a notification says — and who is allowed to know it.
 *
 * A notification for a message that came while the app was closed is raised by
 * the service worker from a push the relay sent, and the relay sees only a
 * sealed envelope: it cannot say who wrote or what, and neither can the push
 * service of Google or Apple that carries it. So the notification used to say
 * one fixed line. This lets a person ask for more, in two switches that are OFF
 * until they are turned on:
 *
 *   - the sender's name        "New message from Ali"
 *   - the message, or the kind  "Hello there" / "Photo" / "Sticker" ...
 *
 * and it does it without telling the relay or the push service anything.
 *
 * The receiver makes a key for each switch that is on and gives it to its
 * contacts, sealed to each one's prekey like any message. A contact writing to
 * them adds to the envelope a hint: the name, and the kind and the start of the
 * text, each encrypted under the key it was given for that. The relay passes the
 * hint on inside the push as bytes it cannot open; the service worker opens it
 * with the same key, which this page keeps in IndexedDB where a worker can read
 * it (a vault the worker cannot open would leave it with nothing to say). A
 * switch that is off has no key anywhere, so there is nothing for a contact to
 * encrypt under and nothing on the wire.
 *
 * What it costs, and the hints say so: a notification that names or quotes is
 * read by whoever sees the locked screen. The vault key never leaves the vault;
 * the notice keys do, on purpose, and only open what a notification shows.
 */

const NOTICE_DB = 'poorija-notice';
const NOTICE_NAME_BYTES = 128;
const NOTICE_BODY_BUCKETS = [256, 512, 768];
const NOTICE_TEXT_CHARS = 140;
const NOTICE_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NOTICE_DEVICES_MAX = 4;

/* ---- the switches ------------------------------------------------------------ */

function noticeWantsSender() { return chatState.prefs?.notifyShowSender === true; }
function noticeWantsPreview() { return chatState.prefs?.notifyShowPreview === true; }

/* The words of a notification as THIS device shows them itself — the desktop
   shell's, where the page is running and has the message in the clear. The
   defaults are the fixed line it always had. */
function noticeKindWord(kind) {
  const words = {
    text: ['پیام جدید', 'New message'],
    sticker: ['استیکر', 'Sticker'],
    gif: ['گیف', 'GIF'],
    photo: ['عکس', 'Photo'],
    video: ['ویدیو', 'Video'],
    voice: ['پیام صوتی', 'Voice message'],
    audio: ['فایل صوتی', 'Audio'],
    file: ['فایل', 'File'],
    location: ['موقعیت مکانی', 'Location'],
  };
  const pair = words[kind] || words.text;
  return t(pair[0], pair[1]);
}
function noticeKindOf(entry = {}) {
  if (entry.type === 'sticker') return typeof isGifEntry === 'function' && isGifEntry(entry) ? 'gif' : 'sticker';
  if (entry.type === 'voice') return 'voice';
  if (entry.type === 'location' || entry.type === 'live-location') return 'location';
  if (entry.type === 'file' || entry.type === 'file-start') {
    /* The sender's own history entry keeps no mime (the file-start message
       does), so the name's extension stands in when neither says. */
    const mime = String(entry.mime || '').toLowerCase();
    const ext = String(entry.name || '').toLowerCase().split('.').pop();
    if (entry.photo === true || mime.startsWith('image/') || (!mime && /^(jpe?g|png|gif|webp|heic|heif|avif|bmp)$/.test(ext))) return 'photo';
    if (entry.video === true || mime.startsWith('video/') || (!mime && /^(mp4|mov|webm|m4v|mkv)$/.test(ext))) return 'video';
    if (mime.startsWith('audio/') || (!mime && /^(mp3|m4a|aac|ogg|opus|wav|flac)$/.test(ext))) return 'audio';
    return 'file';
  }
  return 'text';
}
function noticeTextOf(entry = {}) {
  const raw = entry.type === 'text' || entry.type === 'rich' || entry.type === 'space-message' || !entry.type
    ? entry.text
    : entry.caption;
  const plain = typeof plainMessageText === 'function' ? plainMessageText(raw) : raw;
  return String(plain || '').replace(/\s+/g, ' ').trim().slice(0, NOTICE_TEXT_CHARS);
}
/* The title and body this device puts on its own system notification for an
   arrival, given the two switches. */
function noticeShortId(id) { return String(id || '').slice(0, 16); }
/* The two halves of noticeLineFor apart, for the Android stack (NoticeStack.kt):
   "" for a half that may not show. */
function noticePartsFor(entry, senderName, { strict = false } = {}) {
  const name = String(senderName || '').trim().slice(0, 60);
  const showName = !strict && noticeWantsSender() && name;
  const showWhat = !strict && noticeWantsPreview();
  const what = noticeKindOf(entry) === 'text' ? (noticeTextOf(entry) || noticeKindWord('text')) : noticeKindWord(noticeKindOf(entry));
  return { name: showName ? name : '', line: showWhat ? what : '', mid: noticeShortId(entry?.id) };
}
function noticeLineFor(entry, senderName, { strict = false } = {}) {
  const name = String(senderName || '').trim().slice(0, 60);
  /* A locked app, a locked chat tab or a locked conversation says the bare line
     whatever was asked: those locks exist to keep exactly this off a screen. */
  const showName = !strict && noticeWantsSender() && name;
  const showWhat = !strict && noticeWantsPreview();
  const what = noticeKindOf(entry) === 'text' ? (noticeTextOf(entry) || noticeKindWord('text')) : noticeKindWord(noticeKindOf(entry));
  if (showName && showWhat) return { title: name, body: what };
  if (showName) return { title: 'P00RIJA Chat', body: t(`پیام تازه از ${name}`, `New message from ${name}`) };
  if (showWhat) return { title: 'P00RIJA Chat', body: what };
  return { title: 'P00RIJA Chat', body: t('پیام رمزنگاری‌شدهٔ تازه رسید.', 'Encrypted chat update received.') };
}

/* ---- the keys this device gives out ----------------------------------------- */

function noticeB64(bytes) { return app().arrayBufferToBase64(bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
function noticeFromB64(text) { return new Uint8Array(app().base64ToArrayBuffer(String(text || ''))); }
/* One pair of keys PER CONTACT, never one for all. A key everyone holds lets any
   one of them put another's name, or any words, on this person's lock screen;
   with a key of its own a contact can speak only as the one who was given it,
   and can be cut off alone (blocked, removed, or the switch turned off). The
   worker tries each in turn when a hint arrives, so nothing on the wire says
   which contact it is. */
function noticeKeysOf(prefs) {
  const stored = prefs?.noticeKeys && typeof prefs.noticeKeys === 'object' ? prefs.noticeKeys : {};
  const per = stored.per && typeof stored.per === 'object' ? stored.per : {};
  const self = stored.self && typeof stored.self === 'object' && stored.self.s ? stored.self : null;
  return { per, at: Number(stored.at || 0), ...(self ? { self } : {}) };
}

/* IndexedDB, because a service worker has no other way to read what the page
   knows. One record: the two keys (opening only — a key imported here cannot be
   read back out) and which switches are on. */
function noticeDbOpen() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
    const request = indexedDB.open(NOTICE_DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('kv'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
/* One record per chat account ('keys:<owner>', js/vault-profiles.js ownerId),
   so the notices of every account of the open profile can say who wrote; and
   'open' names the open profile, so the worker never uses another profile's
   keys (opening the decoy must not leave the real contacts' names readable on
   its lock screen). The single 'keys' record of earlier versions goes. */
function noticeOwner() {
  try { return typeof profileOwnerId === 'function' ? String(profileOwnerId() || 'default') : 'default'; } catch (_error) { return 'default'; }
}
function noticeOpenProfile() {
  return noticeOwner().split(':')[0];
}
function noticeAccountLabel() {
  return String(chatState.profile?.name || '').trim().slice(0, 40);
}
async function noticeStoreWrite(record) {
  const db = await noticeDbOpen();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      const store = tx.objectStore('kv');
      store.delete('keys');
      store.put(noticeOpenProfile(), 'open');
      if (record) store.put({ ...record, owner: noticeOwner(), label: noticeAccountLabel() }, `keys:${noticeOwner()}`);
      else store.delete(`keys:${noticeOwner()}`);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
async function noticeOpeningKey(b64) {
  if (!b64) return null;
  return crypto.subtle.importKey('raw', noticeFromB64(b64), { name: 'AES-GCM' }, false, ['decrypt']);
}
function noticeRandomKey() { return noticeB64(crypto.getRandomValues(new Uint8Array(32))); }

/* Brings the per-contact keys, the worker's copy and the contacts in line with
   the two switches. Safe to call as often as is convenient. */
async function syncNoticeKeys({ redistribute = false } = {}) {
  if (!chatState.prefs) return;
  const keys = noticeKeysOf(chatState.prefs);
  const wants = { s: noticeWantsSender(), p: noticeWantsPreview() };
  const audience = new Map(noticeAudience().map((peer) => [peer.fingerprint || peer.peerId, peer]).filter(([id]) => id));
  const expired = keys.at && Date.now() - keys.at > NOTICE_KEY_TTL_MS;
  let changed = false;
  const dropped = [];
  /* Gone from the audience (blocked, removed) or nothing left switched on: the
     keys go, and the contact is told when we still can. */
  for (const id of Object.keys(keys.per)) {
    if (!audience.has(id) || (!wants.s && !wants.p)) { dropped.push(id); delete keys.per[id]; changed = true; }
  }
  if (wants.s || wants.p) {
    for (const id of audience.keys()) {
      const mine = keys.per[id] || (keys.per[id] = { s: '', p: '' });
      for (const which of ['s', 'p']) {
        if (wants[which] && (!mine[which] || expired)) { mine[which] = noticeRandomKey(); changed = true; }
        else if (!wants[which] && mine[which]) { mine[which] = ''; changed = true; }
      }
    }
  }
  /* A pair of this device's own, used only by "send a test notification": the
     relay pushes a hint sealed under it, exactly as a contact's would be, so the
     person sees on the real phone whether a hint opens there. */
  if ((wants.s || wants.p) && (!keys.self?.s || !keys.self?.p)) { keys.self = { s: noticeRandomKey(), p: noticeRandomKey() }; changed = true; }
  if (!wants.s && !wants.p && keys.self) { delete keys.self; changed = true; }
  if (changed) keys.at = Date.now();
  chatState.prefs.noticeKeys = keys;
  if (changed) saveChatPrefs();
  try {
    if (wants.s || wants.p) {
      const list = [];
      const raw = [];
      for (const [id, mine] of Object.entries(keys.per)) {
        const peer = audience.get(id);
        const pic = wants.s ? await noticePicOf(peer) : '';
        list.push({ s: await noticeOpeningKey(mine.s), p: await noticeOpeningKey(mine.p), name: noticeSavedName(peer), ...(pic ? { pic } : {}) });
        raw.push({ s: mine.s || '', p: mine.p || '', name: noticeSavedName(peer), ...(pic ? { pic } : {}) });
      }
      if (keys.self?.s) {
        list.push({ s: await noticeOpeningKey(keys.self.s), p: await noticeOpeningKey(keys.self.p), name: t('آزمایش اعلان', 'Notification test') });
        raw.push({ s: keys.self.s, p: keys.self.p, name: t('آزمایش اعلان', 'Notification test') });
      }
      await noticeStoreWrite({ list, show: wants, at: keys.at, accounts: noticeAccountCount() });
      try {
        await noticeCacheWrite({ raw, show: wants, at: keys.at, owner: noticeOwner(), profile: noticeOpenProfile(), label: noticeAccountLabel(), accounts: noticeAccountCount() });
      } catch (error) { console.warn('[Chat] the second copy of the notification keys was not kept:', error); }
    } else {
      await noticeStoreWrite(null);
      try { await noticeCacheWrite(null); } catch (_error) { /* nothing kept */ }
    }
  } catch (error) {
    console.warn('[Chat] the notification keys could not be kept for the worker:', error);
  }
  /* The native Android app has no worker: its notices are made in Kotlin
     (NoticeHint.kt), which gets the same keys and names here. */
  try {
    const native = window.__POORIJA_NATIVE_MOBILE__ && /Android/i.test(navigator.userAgent || '') ? window.PoorijaDesktop : null;
    if (native?.invoke) {
      const record = JSON.stringify(wants.s || wants.p
        ? {
          owner: noticeOwner(),
          profile: noticeOpenProfile(),
          label: noticeAccountLabel(),
          list: [
            ...await Promise.all(Object.entries(keys.per).map(async ([id, mine]) => {
              const pic = wants.s ? await noticePicOf(audience.get(id)) : '';
              return { s: mine.s || '', p: mine.p || '', name: noticeSavedName(audience.get(id)), ...(pic ? { pic } : {}) };
            })),
            ...(keys.self?.s ? [{ s: keys.self.s, p: keys.self.p, name: t('آزمایش اعلان', 'Notification test') }] : []),
          ],
          show: wants,
          at: keys.at,
          accounts: noticeAccountCount(),
        }
        : { owner: noticeOwner(), profile: noticeOpenProfile(), off: true });
      await native.invoke('notice_keys_native_set', { record });
    }
  } catch (error) {
    console.warn('[Chat] the notification keys could not be handed to the app:', error?.message || error);
  }
  if (changed || redistribute || dropped.length) await giveNoticeKeysToContacts({ revoked: dropped });
}

/* The sealed message that hands a contact their keys (or takes them back: an
   empty key is a revocation). Never in the clear: with no prekey of theirs to
   seal to it waits, and so does a contact the relay has not shown us yet. */
function noticeKeyBody(mine) {
  return { v: 3, d: typeof getDeviceId === 'function' ? String(getDeviceId() || '').slice(0, 64) : '', s: mine?.s || '', p: mine?.p || '' };
}
/* How a key reaches a contact, and only these ways: inside the live session's
   own encryption (an AES-GCM payload of the session, which a channel merely
   encrypted by DTLS is not), or inside an envelope sealed to the contact's
   prekey. An envelope that could not be sealed — a prekey past its window, a
   contact on a ratchet to whom the identity key may not be used — would carry the
   message in the clear, with the key in it, so it is not sent: it waits. */
async function sendNoticeKeyToPeer(peer, mine) {
  const body = noticeKeyBody(mine);
  const createdAt = new Date().toISOString();
  const session = chatState.sessions.get(peer.peerId);
  if (session?.connection?.open && session.cryptoKey && session.keyReady !== false && typeof encryptForSession === 'function') {
    const payload = await encryptForSession(session, new TextEncoder().encode(JSON.stringify(body)), 'notice-key');
    if (typeof safeConnectionSend === 'function' && safeConnectionSend(session.connection, { type: 'notice-key', v: 3, payload, createdAt }, 'notice-key')) return true;
  }
  /* Through the relays, sealed as an ordinary message to this contact is: under
     their prekey when there is one, otherwise under their identity key. A
     contact on ANOTHER relay never has a prekey here (it travels with presence,
     which a relay gives only its own clients), and requiring one meant nobody
     on another relay was ever given a key, so every notice they sent this
     person said only "new message" (iOS report, 2026-12-04; crossrelaynotice).
     requireSealed still refuses a plain envelope, and sendSealedRelay refuses the
     identity key for a contact owed a seal with both halves (prekeyHybridOwed). */
  if (typeof sendSealedRelay !== 'function') return false;
  return Boolean(await sendSealedRelay(peer, session || null, { type: 'notice-key', ...body, createdAt }, { createdAt, notify: false, requireSealed: true }));
}
function noticeAudience() {
  return (chatState.peers || []).filter((peer) => !peer.type && !peer.system && !peer.blocked
    && typeof isSelfPeerRecord === 'function' && !isSelfPeerRecord(peer)
    && typeof isProfileAudience === 'function' && isProfileAudience(peer)
    /* A conversation that HAS a lock — open at this moment or not — exists to
       keep its words off screens the owner has not opened; a contact in one is
       given no key, so nothing of theirs can show on a lock screen (the worker
       cannot see locks, so it is done here). Re-checked every minute, so a lock
       set later takes the key back. */
    && !(typeof conversationHasLock === 'function' && typeof getConversationKey === 'function' && conversationHasLock(getConversationKey(peer))));
}
/* The name THIS device has for a contact — what the worker shows, never the one
   a hint carries: a contact holding a key could otherwise sign as "Mom". */
function noticeSavedName(peer) {
  return String(peer?.nickname || peer?.username || peer?.name || '').trim().slice(0, 60);
}
/* A small copy of a contact's picture for the notification that names them
   (where the system shows one: Android, desktop browsers; iOS shows the app's
   icon whatever is given). Made once per picture and kept in memory. */
const noticePicCache = new Map();
async function noticePicOf(peer) {
  const source = String(peer?.avatarData || '');
  if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(source) || source.length > 3_000_000) return '';
  if (noticePicCache.has(source)) return noticePicCache.get(source);
  let small = '';
  try {
    const bitmap = await createImageBitmap(await (await fetch(source)).blob());
    const side = 96;
    const canvas = document.createElement('canvas');
    canvas.width = side; canvas.height = side;
    const scale = Math.max(side / bitmap.width, side / bitmap.height);
    const w = bitmap.width * scale; const h = bitmap.height * scale;
    canvas.getContext('2d').drawImage(bitmap, (side - w) / 2, (side - h) / 2, w, h);
    bitmap.close?.();
    small = canvas.toDataURL('image/jpeg', 0.72);
    if (small.length > 12000) small = '';
  } catch (_error) { small = ''; }
  noticePicCache.set(source, small);
  return small;
}
/* The small picture already made for this avatar, or '' (no work here: the
   local notice is raised synchronously). */
function noticePicCached(avatarData) {
  return noticePicCache.get(String(avatarData || '')) || '';
}
function noticeAccountCount() {
  try { return typeof window.chatAccountList === 'function' ? Math.max(1, window.chatAccountList().length) : 1; } catch (_error) { return 1; }
}
/* A second copy of what the worker needs, in Cache Storage: a locked iPhone has
   been seen to give the worker nothing from IndexedDB (the first notice after
   locking opened, the ones after it did not). The keys here are the same raw
   keys the native Android app keeps in its private storage. */
const NOTICE_CACHE = 'poorija-notice-v1';
async function noticeCacheWrite(record) {
  if (typeof caches === 'undefined') return;
  const url = new URL(`./__notice-keys/${encodeURIComponent(noticeOwner())}`, location.href).href;
  const cache = await caches.open(NOTICE_CACHE);
  if (!record) { await cache.delete(url); return; }
  await cache.put(url, new Response(JSON.stringify(record), { headers: { 'Content-Type': 'application/json' } }));
}
/* An account left this device (2.24.2): the keys its notices opened with go
   from every place they were kept, and its notices still on screen close. The
   other accounts' records stay. */
async function forgetNoticeKeysOf(owner) {
  const who = String(owner || '');
  if (!who) return;
  try {
    const db = await noticeDbOpen();
    try {
      await new Promise((resolve) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(`keys:${who}`);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
        tx.onabort = resolve;
      });
    } finally { db.close(); }
  } catch (_error) { /* no database here */ }
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(NOTICE_CACHE);
      await cache.delete(new URL(`./__notice-keys/${encodeURIComponent(who)}`, location.href).href);
    }
  } catch (_error) { /* no cache here */ }
  try {
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const shown = registration ? await registration.getNotifications() : [];
    shown.filter((notice) => notice.data?.account === who).forEach((notice) => notice.close());
  } catch (_error) { /* nothing shown */ }
  try {
    const native = window.__POORIJA_NATIVE_MOBILE__ && /Android/i.test(navigator.userAgent || '') ? window.PoorijaDesktop : null;
    if (native?.invoke) await native.invoke('notice_keys_native_set', { record: JSON.stringify({ owner: who, profile: who.split(':')[0], off: true, removed: true }) });
  } catch (_error) { /* the app keeps nothing then */ }
}
function noticeKeyTag(mine) { return `${String(mine?.s || '').slice(0, 6)}|${String(mine?.p || '').slice(0, 6)}`; }
function noticeConfirmedBy(id) {
  const confirmed = chatState.prefs?.noticeConfirmed;
  return confirmed && typeof confirmed === 'object' ? String(confirmed[id] || '') : '';
}
/* How many of the contacts this device gives keys to have said they hold them. */
function noticeKeyStatus() {
  const keys = noticeKeysOf(chatState.prefs);
  const ids = noticeAudience().map((peer) => peer.fingerprint || peer.peerId).filter((id) => keys.per[id]);
  return { total: ids.length, confirmed: ids.filter((id) => noticeConfirmedBy(id) === noticeKeyTag(keys.per[id])).length };
}
async function giveNoticeKeysToContacts({ revoked = [] } = {}) {
  const keys = noticeKeysOf(chatState.prefs);
  const given = chatState.prefs.noticeGivenTo && typeof chatState.prefs.noticeGivenTo === 'object' ? chatState.prefs.noticeGivenTo : {};
  let sent = 0;
  const peerOf = (id) => (chatState.peers || []).find((item) => (item.fingerprint || item.peerId) === id);
  /* Anybody with a key to seal to: a live channel, a prekey, or their identity
     key (a contact on another relay). Whether a seal can really be made is
     sendNoticeKeyToPeer's answer; an attempt that cannot is tried again later. */
  const reachable = (peer) => chatState.sessions.get(peer.peerId)?.connection?.open
    || (peer.prekeyPublic && (!peer.prekeyExpiresAt || Date.parse(peer.prekeyExpiresAt) > Date.now()))
    || Boolean(peer.publicKeyData);
  /* A contact whose key was taken back and who could not be told at once stays
     owed the word: it is kept as 'REVOKE' and sent whenever they can be reached,
     instead of being forgotten (and the contact left believing a key that is gone). */
  for (const id of revoked) if (given[id]) given[id] = 'REVOKE';
  for (const id of Object.keys(given)) {
    if (given[id] !== 'REVOKE') continue;
    const peer = peerOf(id);
    if (!peer || peer.blocked) { delete given[id]; continue; }   /* gone, or never to be messaged */
    if (!reachable(peer)) continue;
    try {
      if (await sendNoticeKeyToPeer(peer, { s: '', p: '' })) { delete given[id]; sent += 1; }
    } catch (error) { console.warn('[Chat] a notification key could not be taken back:', error); }
  }
  for (const peer of noticeAudience()) {
    const id = peer.fingerprint || peer.peerId;
    const mine = keys.per[id];
    if (!id || !mine || !reachable(peer)) continue;
    /* Until the contact says it holds these keys (notice-key-ok, from 2.23), they
       go again every six hours: one sent through a mailbox the contact never
       collected, or into an app that could not open it, used to count as given
       for a whole week, and every notice from that contact stayed bare.
       Confirmed, they go again once a week, as before. */
    const keyTag = noticeKeyTag(mine);
    const confirmed = noticeConfirmedBy(id) === keyTag;
    const period = confirmed ? 7 * 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
    const tag = `${keyTag}|${confirmed ? 'w' : 'h'}${Math.floor(Date.now() / period)}`;
    if (given[id] === tag) continue;
    try {
      if (await sendNoticeKeyToPeer(peer, mine)) { given[id] = tag; sent += 1; }
    } catch (error) { console.warn('[Chat] a notification key could not be sent:', error); }
  }
  chatState.prefs.noticeGivenTo = given;
  if (sent || revoked.length) saveChatPrefs();
  return sent;
}

/* A contact's keys, received. Only from a contact: the message arrives sealed
   and in a session whose sender is established. */
async function handleNoticeKeyMessage(session, message) {
  const peer = typeof findPeerBySession === 'function' ? findPeerBySession(session) : null;
  if (!peer || peer.type || peer.system) return;
  const clean = (value) => {
    const text = String(value || '');
    if (!text) return '';
    try { return noticeFromB64(text).length === 32 ? text : ''; } catch (_error) { return ''; }
  };
  const device = String(message.d || 'legacy').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || 'legacy';
  /* One entry per device of the contact: the same account on a second device
     must not overwrite the first's keys, or the first device's pushes stop
     opening. Four at most, the oldest let go. */
  const before = JSON.stringify(peer.noticeKeys || {});
  const devices = { ...(peer.noticeKeys?.devices || {}) };
  if (peer.noticeKeys && !peer.noticeKeys.devices && (peer.noticeKeys.s || peer.noticeKeys.p)) devices.legacy = { s: peer.noticeKeys.s || '', p: peer.noticeKeys.p || '', at: peer.noticeKeys.at || 0 };
  const next = { s: clean(message.s), p: clean(message.p), at: Date.now() };
  if (next.s || next.p) devices[device] = next; else delete devices[device];
  const newest = Object.entries(devices).sort((x, y) => (y[1].at || 0) - (x[1].at || 0)).slice(0, NOTICE_DEVICES_MAX);
  if (newest.length) peer.noticeKeys = { devices: Object.fromEntries(newest) }; else delete peer.noticeKeys;
  if (before !== JSON.stringify(peer.noticeKeys || {}) && typeof saveContacts === 'function') saveContacts();
  /* Said back, so the giver stops sending them and knows notices will open. */
  try {
    const body = { type: 'notice-key-ok', v: 1, t: noticeKeyTag(next), createdAt: new Date().toISOString() };
    const live = chatState.sessions.get(peer.peerId);
    if (live?.connection?.open && live.cryptoKey && typeof encryptForSession === 'function') {
      const payload = await encryptForSession(live, new TextEncoder().encode(JSON.stringify(body)), 'notice-key');
      if (typeof safeConnectionSend === 'function' && safeConnectionSend(live.connection, { type: 'notice-key-ok', v: 1, payload, createdAt: body.createdAt }, 'notice-key')) return;
    }
    if (typeof sendSealedRelay === 'function') await sendSealedRelay(peer, live || null, body, { createdAt: body.createdAt, notify: false, requireSealed: true });
  } catch (error) { console.warn('[Chat] could not confirm a notification key:', error?.message || error); }
}
/* A contact says it holds the keys this device gave it. */
function handleNoticeKeyOk(session, message) {
  const peer = typeof findPeerBySession === 'function' ? findPeerBySession(session) : null;
  if (!peer || peer.type || peer.system) return;
  const id = peer.fingerprint || peer.peerId;
  const tag = String(message.t || '').slice(0, 20);
  if (!id || !/^[A-Za-z0-9+/=]{0,6}\|[A-Za-z0-9+/=]{0,6}$/.test(tag)) return;
  chatState.prefs.noticeConfirmed = { ...(chatState.prefs.noticeConfirmed || {}), [id]: tag };
  saveChatPrefs();
  renderNoticeKeyStatus();
}

/* ---- the test notification ---------------------------------------------------- */

/* The relay pushes this device a notice sealed under its own test pair, the same
   way a contact's would be. What the phone then shows answers the question
   nothing else can: whether a hint opens on this device. */
async function sendNoticeTest() {
  const out = document.getElementById('chatNoticeTestResult');
  const say = (text) => { if (out) { out.textContent = text; out.classList.remove('hidden'); } };
  if (!noticeWantsSender() && !noticeWantsPreview()) { say(t('اول یکی از دو گزینهٔ بالا را روشن کنید.', 'Turn on one of the two switches above first.')); return; }
  await syncNoticeKeys();
  const self = noticeKeysOf(chatState.prefs).self;
  if (!self?.s || chatState.ws?.readyState !== WebSocket.OPEN) { say(t('به سرور وصل نیستید؛ کمی بعد دوباره امتحان کنید.', 'Not connected to the server; try again in a moment.')); return; }
  const at = Date.now();
  const hint = {
    n: await noticeSeal(self.s, { n: '-', at }, [NOTICE_NAME_BYTES]),
    p: await noticeSeal(self.p, { k: 'text', t: t('این یک اعلان آزمایشی است', 'This is a test notification'), at }, NOTICE_BODY_BUCKETS),
  };
  chatState.ws.send(JSON.stringify({ type: 'push-test', hint }));
  say(t(
    'فرستاده شد. برنامه را ببندید یا به صفحهٔ اصلی بروید: تا چند ثانیه اعلانی با عنوان «آزمایش اعلان» و متن «این یک اعلان آزمایشی است» باید برسد. اگر فقط «پیام رمزنگاری‌شدهٔ تازه» نوشته بود، باز کردن نام و متن روی این دستگاه کار نمی‌کند.',
    'Sent. Close the app or go to the home screen: within a few seconds a notice titled "Notification test" saying "This is a test notification" should arrive. If it says only "new encrypted message", names and texts do not open on this device.',
  ));
}
function renderNoticeKeyStatus() {
  const el = document.getElementById('chatNoticeKeyStatus');
  if (!el) return;
  if (!noticeWantsSender() && !noticeWantsPreview()) { el.classList.add('hidden'); return; }
  const { total, confirmed } = noticeKeyStatus();
  el.textContent = t(
    `${confirmed} از ${total} مخاطب تأیید کرده‌اند که کلید اعلان‌های شما را دارند. اعلان پیام مخاطبی که هنوز تأیید نکرده (یا نسخهٔ قدیمی دارد) ممکن است بی‌نام بیاید.`,
    `${confirmed} of ${total} contacts have confirmed they hold your notification keys. A notice from a contact who has not (or runs an older version) may arrive without the name.`,
  );
  el.classList.remove('hidden');
  noticeLastWhy().then((why) => {
    if (!why || !el.isConnected) return;
    const reason = {
      nokey: t('آخرین اعلان بی‌نام ماند: کلیدی که این گوشی دارد با آن باز نشد. یک بار برنامه را باز کنید تا کلیدها دوباره نوشته شوند.', 'The last notice stayed bare: no key this phone holds opened it. Open the app once so the keys are written again.'),
      'idb:none': t('آخرین اعلان بی‌نام ماند: سیستم هنگام قفل بودن گوشی کلیدها را به برنامه نداد.', 'The last notice stayed bare: the system did not let the app read its keys while the phone was locked.'),
    }[why];
    if (reason) el.textContent += ` ${reason}`;
  }).catch(() => {});
}
/* Why the newest bare notice on screen stayed bare, as the service worker
   recorded it (sw.js data.why), or ''. */
async function noticeLastWhy() {
  if (!('serviceWorker' in navigator)) return '';
  const registration = await navigator.serviceWorker.ready;
  const shown = await registration.getNotifications();
  const marked = shown.filter((notice) => notice?.data?.why).sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
  return String(marked[0]?.data?.why || '');
}

/* ---- the hint a sender adds --------------------------------------------------- */

const NOTICE_WAKING_TYPES = new Set(['text', 'rich', 'space-message', 'voice', 'sticker', 'file', 'file-start', 'location']);
function noticePadded(value, buckets) {
  let text = JSON.stringify(value);
  const size = new TextEncoder().encode(text).length;
  const target = buckets.find((bucket) => bucket >= size + 12) || (buckets[buckets.length - 1]);
  const fill = Math.max(0, target - size - 9);
  if (fill) { text = JSON.stringify({ ...value, pad: '0'.repeat(fill) }); }
  return new TextEncoder().encode(text);
}
async function noticeSeal(rawB64, value, buckets) {
  const key = await crypto.subtle.importKey('raw', noticeFromB64(rawB64), { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, noticePadded(value, buckets));
  return { iv: noticeB64(iv), c: noticeB64(new Uint8Array(cipher)) };
}
/* What was just written, found again by its id in the conversation it was
   written to: the send paths hold only ciphertext by now. */
function noticeEntryFor(peerRecord, message) {
  const id = message?.id || message?.messageId;
  if (!id) return null;
  const keys = [message.spaceId, typeof getConversationKey === 'function' ? getConversationKey(peerRecord) : ''].filter(Boolean);
  for (const key of keys) {
    const list = chatState.history?.[key];
    if (!Array.isArray(list)) continue;
    for (let at = list.length - 1; at >= 0 && at >= list.length - 40; at -= 1) if (list[at]?.id === id) return list[at];
  }
  return null;
}
function noticeDevicesOf(peerRecord) {
  const keys = peerRecord?.noticeKeys;
  if (!keys) return [];
  if (keys.devices) return Object.values(keys.devices).filter((entry) => entry && (entry.s || entry.p));
  return keys.s || keys.p ? [keys] : [];
}
async function noticeHintFor(peerRecord, message) {
  const devices = noticeDevicesOf(peerRecord);
  if (!devices.length) return null;
  if (!NOTICE_WAKING_TYPES.has(String(message?.type || ''))) return null;
  const entry = noticeEntryFor(peerRecord, message);
  if (!entry) return null;
  const names = [];
  const bodies = [];
  try {
    /* The receiver shows the name it saved for this contact, not this one, so
       the part only has to exist: it is made even when this profile has no name
       (it was skipped, and a receiver with only "show sender" on saw nothing). */
    const name = String(chatState.profile?.name || '').trim().slice(0, 48) || '-';
    /* i: the message's short id, so a phone told of it twice (its own open
       connection and the push) shows one notice (NoticeStack.kt). */
    const body = { k: noticeKindOf(entry.mime || !message.mime ? entry : { ...entry, mime: message.mime }), t: noticeTextOf(entry), i: noticeShortId(entry.id) };
    for (const device of devices) {
      if (device.s && name) names.push(await noticeSeal(device.s, { n: name, at: Date.now() }, [NOTICE_NAME_BYTES]));
      if (device.p) bodies.push(await noticeSeal(device.p, { ...body, at: Date.now() }, NOTICE_BODY_BUCKETS));
    }
  } catch (error) {
    console.warn('[Chat] a notification hint could not be made:', error);
    return null;
  }
  /* One part for one device (as before); a list when the contact has several. */
  const hint = {};
  if (names.length) hint.n = names.length === 1 ? names[0] : names;
  if (bodies.length) hint.p = bodies.length === 1 ? bodies[0] : bodies;
  return hint.n || hint.p ? hint : null;
}

/* ---- the settings ------------------------------------------------------------- */

function syncNoticeToggles() {
  const sender = document.getElementById('chatNoticeShowSender');
  const preview = document.getElementById('chatNoticeShowPreview');
  if (sender) sender.checked = noticeWantsSender();
  if (preview) preview.checked = noticeWantsPreview();
  renderNoticeKeyStatus();
}
function onNoticeToggle(which, event) {
  chatState.prefs = chatState.prefs || {};
  chatState.prefs[which] = Boolean(event.target.checked);
  saveChatPrefs();
  syncNoticeKeys().catch((error) => console.warn('[Chat] notification keys:', error));
  if (typeof syncChatToggleStates === 'function') syncChatToggleStates();
}
document.getElementById('chatNoticeShowSender')?.addEventListener('change', (event) => onNoticeToggle('notifyShowSender', event));
document.getElementById('chatNoticeShowPreview')?.addEventListener('change', (event) => onNoticeToggle('notifyShowPreview', event));
document.getElementById('chatNoticeTestBtn')?.addEventListener('click', () => { sendNoticeTest().catch((error) => console.warn('[Chat] test notification:', error)); });
/* On the way up, and when a contact appears: whoever has not been given the
   keys yet is. Not before the vault is open (the keys live in the prefs). */
window.addEventListener('poorija:unlock', () => {
  setTimeout(() => { syncNoticeToggles(); if (noticeWantsSender() || noticeWantsPreview()) syncNoticeKeys({ redistribute: true }).catch(() => {}); }, 2500);
});
setInterval(() => {
  if (typeof isUnlocked === 'function' && !isUnlocked()) return;
  if (noticeWantsSender() || noticeWantsPreview()) { syncNoticeKeys().catch(() => {}); return; }
  /* Both switches off: what is still owed is a withdrawal not yet delivered. */
  const owed = Object.values(chatState.prefs?.noticeGivenTo || {}).includes('REVOKE');
  if (owed) giveNoticeKeysToContacts().catch(() => {});
}, 60000);

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "NOTICE_DB": { get() { return NOTICE_DB; }, set() { throw new TypeError('Assignment to constant variable NOTICE_DB.'); }, configurable: true },
  "NOTICE_NAME_BYTES": { get() { return NOTICE_NAME_BYTES; }, set() { throw new TypeError('Assignment to constant variable NOTICE_NAME_BYTES.'); }, configurable: true },
  "NOTICE_BODY_BUCKETS": { get() { return NOTICE_BODY_BUCKETS; }, set() { throw new TypeError('Assignment to constant variable NOTICE_BODY_BUCKETS.'); }, configurable: true },
  "NOTICE_TEXT_CHARS": { get() { return NOTICE_TEXT_CHARS; }, set() { throw new TypeError('Assignment to constant variable NOTICE_TEXT_CHARS.'); }, configurable: true },
  "NOTICE_KEY_TTL_MS": { get() { return NOTICE_KEY_TTL_MS; }, set() { throw new TypeError('Assignment to constant variable NOTICE_KEY_TTL_MS.'); }, configurable: true },
  "NOTICE_DEVICES_MAX": { get() { return NOTICE_DEVICES_MAX; }, set() { throw new TypeError('Assignment to constant variable NOTICE_DEVICES_MAX.'); }, configurable: true },
  "noticeWantsSender": { get() { return noticeWantsSender; }, set(value) { noticeWantsSender = value; }, configurable: true },
  "noticeWantsPreview": { get() { return noticeWantsPreview; }, set(value) { noticeWantsPreview = value; }, configurable: true },
  "noticeKindWord": { get() { return noticeKindWord; }, set(value) { noticeKindWord = value; }, configurable: true },
  "noticeKindOf": { get() { return noticeKindOf; }, set(value) { noticeKindOf = value; }, configurable: true },
  "noticeTextOf": { get() { return noticeTextOf; }, set(value) { noticeTextOf = value; }, configurable: true },
  "noticeShortId": { get() { return noticeShortId; }, set(value) { noticeShortId = value; }, configurable: true },
  "noticePartsFor": { get() { return noticePartsFor; }, set(value) { noticePartsFor = value; }, configurable: true },
  "noticeLineFor": { get() { return noticeLineFor; }, set(value) { noticeLineFor = value; }, configurable: true },
  "noticeB64": { get() { return noticeB64; }, set(value) { noticeB64 = value; }, configurable: true },
  "noticeFromB64": { get() { return noticeFromB64; }, set(value) { noticeFromB64 = value; }, configurable: true },
  "noticeKeysOf": { get() { return noticeKeysOf; }, set(value) { noticeKeysOf = value; }, configurable: true },
  "noticeDbOpen": { get() { return noticeDbOpen; }, set(value) { noticeDbOpen = value; }, configurable: true },
  "noticeOwner": { get() { return noticeOwner; }, set(value) { noticeOwner = value; }, configurable: true },
  "noticeOpenProfile": { get() { return noticeOpenProfile; }, set(value) { noticeOpenProfile = value; }, configurable: true },
  "noticeAccountLabel": { get() { return noticeAccountLabel; }, set(value) { noticeAccountLabel = value; }, configurable: true },
  "noticeStoreWrite": { get() { return noticeStoreWrite; }, set(value) { noticeStoreWrite = value; }, configurable: true },
  "noticeOpeningKey": { get() { return noticeOpeningKey; }, set(value) { noticeOpeningKey = value; }, configurable: true },
  "noticeRandomKey": { get() { return noticeRandomKey; }, set(value) { noticeRandomKey = value; }, configurable: true },
  "syncNoticeKeys": { get() { return syncNoticeKeys; }, set(value) { syncNoticeKeys = value; }, configurable: true },
  "noticeKeyBody": { get() { return noticeKeyBody; }, set(value) { noticeKeyBody = value; }, configurable: true },
  "sendNoticeKeyToPeer": { get() { return sendNoticeKeyToPeer; }, set(value) { sendNoticeKeyToPeer = value; }, configurable: true },
  "noticeAudience": { get() { return noticeAudience; }, set(value) { noticeAudience = value; }, configurable: true },
  "noticeSavedName": { get() { return noticeSavedName; }, set(value) { noticeSavedName = value; }, configurable: true },
  "noticePicCache": { get() { return noticePicCache; }, set() { throw new TypeError('Assignment to constant variable noticePicCache.'); }, configurable: true },
  "noticePicOf": { get() { return noticePicOf; }, set(value) { noticePicOf = value; }, configurable: true },
  "noticePicCached": { get() { return noticePicCached; }, set(value) { noticePicCached = value; }, configurable: true },
  "noticeAccountCount": { get() { return noticeAccountCount; }, set(value) { noticeAccountCount = value; }, configurable: true },
  "NOTICE_CACHE": { get() { return NOTICE_CACHE; }, set() { throw new TypeError('Assignment to constant variable NOTICE_CACHE.'); }, configurable: true },
  "noticeCacheWrite": { get() { return noticeCacheWrite; }, set(value) { noticeCacheWrite = value; }, configurable: true },
  "forgetNoticeKeysOf": { get() { return forgetNoticeKeysOf; }, set(value) { forgetNoticeKeysOf = value; }, configurable: true },
  "noticeKeyTag": { get() { return noticeKeyTag; }, set(value) { noticeKeyTag = value; }, configurable: true },
  "noticeConfirmedBy": { get() { return noticeConfirmedBy; }, set(value) { noticeConfirmedBy = value; }, configurable: true },
  "noticeKeyStatus": { get() { return noticeKeyStatus; }, set(value) { noticeKeyStatus = value; }, configurable: true },
  "giveNoticeKeysToContacts": { get() { return giveNoticeKeysToContacts; }, set(value) { giveNoticeKeysToContacts = value; }, configurable: true },
  "handleNoticeKeyMessage": { get() { return handleNoticeKeyMessage; }, set(value) { handleNoticeKeyMessage = value; }, configurable: true },
  "handleNoticeKeyOk": { get() { return handleNoticeKeyOk; }, set(value) { handleNoticeKeyOk = value; }, configurable: true },
  "sendNoticeTest": { get() { return sendNoticeTest; }, set(value) { sendNoticeTest = value; }, configurable: true },
  "renderNoticeKeyStatus": { get() { return renderNoticeKeyStatus; }, set(value) { renderNoticeKeyStatus = value; }, configurable: true },
  "noticeLastWhy": { get() { return noticeLastWhy; }, set(value) { noticeLastWhy = value; }, configurable: true },
  "NOTICE_WAKING_TYPES": { get() { return NOTICE_WAKING_TYPES; }, set() { throw new TypeError('Assignment to constant variable NOTICE_WAKING_TYPES.'); }, configurable: true },
  "noticePadded": { get() { return noticePadded; }, set(value) { noticePadded = value; }, configurable: true },
  "noticeSeal": { get() { return noticeSeal; }, set(value) { noticeSeal = value; }, configurable: true },
  "noticeEntryFor": { get() { return noticeEntryFor; }, set(value) { noticeEntryFor = value; }, configurable: true },
  "noticeDevicesOf": { get() { return noticeDevicesOf; }, set(value) { noticeDevicesOf = value; }, configurable: true },
  "noticeHintFor": { get() { return noticeHintFor; }, set(value) { noticeHintFor = value; }, configurable: true },
  "syncNoticeToggles": { get() { return syncNoticeToggles; }, set(value) { syncNoticeToggles = value; }, configurable: true },
  "onNoticeToggle": { get() { return onNoticeToggle; }, set(value) { onNoticeToggle = value; }, configurable: true },
});
