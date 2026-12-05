/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Each sticker kept once.
 *
 * A sticker was an ordinary file: every time one was sent or received its bytes
 * went into the media vault again under that message's id, so the same few
 * stickers, sent a hundred times, were a hundred copies, and on a busy device
 * stickers were most of the storage the app used. Now a sticker is named by its
 * content (SHA-256 of its bytes) and kept once in the vault under that name, and
 * every message showing it only carries the name (entry.stickerHash). Where the
 * sticker belongs to a pack installed on this device, the pack's own copy is
 * used and none is kept at all.
 *
 * On the wire, toward a contact whose build reads it ('stk1'), a sticker the
 * contact is known to have already (they sent it, or it was sent to them) goes
 * as the start of a transfer with no bytes after it: their device finds it in
 * its own library. A device that turns out not to have it asks for the bytes
 * with the request it already uses for a missing piece of any file
 * (file-resend), and they are sent. Older builds get the whole file, as before.
 *
 * The name is never taken on trust: what arrives is hashed here, and a sticker
 * is stored under the hash of its own bytes. */

const STICKER_LIBRARY_PREFIX = 'stk_';
const STICKER_HASH_PATTERN = /^[0-9a-f]{64}$/;
const STICKER_KNOWN_KEY = 'poorija_chat_sticker_known';
const STICKER_KNOWN_PER_CONTACT = 400;

async function stickerContentHash(blob) {
  if (!(blob instanceof Blob)) return '';
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
/* The vault key carries the profile, so two profiles holding the same sticker
   never overwrite each other's (differently encrypted) copy. */
function stickerLibraryId(hash) {
  const owner = (typeof profileOwnerId === 'function' ? profileOwnerId() : '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
  return `${STICKER_LIBRARY_PREFIX}${owner}_${hash}`;
}
function isStickerLibraryId(id) {
  return String(id || '').startsWith(STICKER_LIBRARY_PREFIX);
}

/* ---- the packs this device has ------------------------------------------- */

/* hash → the pack record holding those exact bytes. A pack sticker's hash is
   worked out once and kept on the record (record.hash). */
const packStickerByHash = new Map();
let packHashesFor = null;
function indexPackStickers() {
  packStickerByHash.clear();
  for (const pack of chatState.stickerPacks || []) {
    for (const record of pack.stickers || []) {
      if (record?.hash && record.blob instanceof Blob) packStickerByHash.set(record.hash, record);
    }
  }
  packHashesFor = chatState.stickerPacks;
}
function packStickerFor(hash) {
  if (packHashesFor !== chatState.stickerPacks) indexPackStickers();
  return packStickerByHash.get(hash) || null;
}
/* Fills in record.hash for pack stickers that have none, a pack at a time, in
   the background. Its own blob's hash: what sendStickerRecord sends. */
let packHashingRunning = false;
async function ensurePackStickerHashes() {
  if (packHashingRunning) return;
  packHashingRunning = true;
  try {
    for (const pack of chatState.stickerPacks || []) {
      let changed = false;
      for (const record of pack.stickers || []) {
        if (record?.hash || !(record?.blob instanceof Blob)) continue;
        try { record.hash = await stickerContentHash(record.blob); changed = true; } catch (_error) { /* next time */ }
      }
      if (changed) {
        try { await stickerDbPutPack(pack); } catch (_error) { /* kept in memory for this run */ }
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    indexPackStickers();
  } finally {
    packHashingRunning = false;
  }
}

/* ---- keeping and reading ------------------------------------------------- */

const stickerLibraryHas = new Set();
/* Stores the sticker once: nothing when a pack holds it, nothing when the library
   already does. Returns the hash it is kept under. */
async function keepStickerOnce(blob, meta = {}) {
  const hash = await stickerContentHash(blob);
  if (!hash) return '';
  if (packStickerFor(hash)) return hash;
  const id = stickerLibraryId(hash);
  if (stickerLibraryHas.has(id)) return hash;
  const existing = await readMessageMedia(id).catch(() => null);
  if (existing) { stickerLibraryHas.add(id); return hash; }
  const stored = await persistMessageMedia('', {
    id,
    type: 'sticker',
    name: meta.name || 'sticker',
    mime: blob.type || meta.mime || 'image/webp',
    stickerKind: meta.stickerKind || '',
    createdAt: new Date().toISOString(),
  }, blob);
  if (stored) stickerLibraryHas.add(id);
  return hash;
}
/* The sticker's bytes, from a pack or from the library. */
async function readStickerByHash(hash) {
  if (!STICKER_HASH_PATTERN.test(String(hash || ''))) return null;
  const record = packStickerFor(hash);
  if (record?.blob instanceof Blob) return { blob: record.blob, record: { mime: record.blob.type || record.mime || '', stickerKind: record.kind || '' } };
  const found = await readMessageMedia(stickerLibraryId(hash)).catch(() => null);
  if (found) stickerLibraryHas.add(stickerLibraryId(hash));
  return found;
}
/* A message's sticker by the message's id (sibling devices, forwarding): read
   through its hash when the message names one. */
function stickerHashOfMessage(messageId) {
  if (!messageId) return '';
  for (const list of Object.values(chatState.history || {})) {
    if (!Array.isArray(list)) continue;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]?.id === messageId) return STICKER_HASH_PATTERN.test(String(list[i].stickerHash || '')) ? list[i].stickerHash : '';
    }
  }
  return '';
}
async function readStickerOfMessage(messageId) {
  const hash = stickerHashOfMessage(messageId);
  return hash ? readStickerByHash(hash) : null;
}

/* ---- who has which -------------------------------------------------------- */

let stickerKnown = null;
function stickerKnownMap() {
  if (stickerKnown) return stickerKnown;
  let stored = null;
  try { stored = typeof loadEncrypted === 'function' ? loadEncrypted(STICKER_KNOWN_KEY, null) : null; } catch (_error) { stored = null; }
  stickerKnown = new Map(Object.entries(stored && typeof stored === 'object' ? stored : {}).map(([fp, list]) => [fp, Array.isArray(list) ? list.filter((h) => STICKER_HASH_PATTERN.test(h)) : []]));
  return stickerKnown;
}
let stickerKnownSaveTimer = null;
function noteStickerKnown(fingerprint, hash) {
  if (!fingerprint || !STICKER_HASH_PATTERN.test(String(hash || ''))) return;
  const map = stickerKnownMap();
  const list = (map.get(fingerprint) || []).filter((item) => item !== hash);
  list.push(hash);
  map.set(fingerprint, list.slice(-STICKER_KNOWN_PER_CONTACT));
  if (stickerKnownSaveTimer) return;
  stickerKnownSaveTimer = setTimeout(() => {
    stickerKnownSaveTimer = null;
    try { saveEncrypted(STICKER_KNOWN_KEY, Object.fromEntries(stickerKnown || [])); } catch (_error) { /* next change */ }
  }, 1500);
}
/* A contact removed: what this device knew of their stickers goes with them. */
function forgetStickersKnownBy(names) {
  const map = stickerKnownMap();
  let changed = false;
  for (const name of names || []) if (name && map.delete(name)) changed = true;
  if (!changed) return;
  try { saveEncrypted(STICKER_KNOWN_KEY, Object.fromEntries(map)); } catch (_error) { /* next change */ }
}
function stickerKnownBy(peerRecord, hash) {
  const fingerprint = peerRecord?.fingerprint || '';
  if (!fingerprint || !hash) return false;
  if (typeof peerSupports !== 'function' || !peerSupports(peerRecord, 'stk1')) return false;
  return (stickerKnownMap().get(fingerprint) || []).includes(hash);
}
window.addEventListener('poorija:lock', () => { stickerKnown = null; });

/* ---- what was kept before this ------------------------------------------- */

/* Sticker messages from before this kept a copy each. Once per session, after
   the history is complete, each such copy is moved into the library (one copy
   per distinct sticker) and the message's own copy deleted, a few at a time.
   Then library entries no message names any more, and copies a pack now holds,
   are let go. */
let stickerTidyDone = false;
async function tidyStickerStorage() {
  if (stickerTidyDone || !isUnlocked()) return;
  if (typeof historyArchive === 'object' && historyArchive.loading) await historyArchive.loading.catch(() => {});
  stickerTidyDone = true;
  await ensurePackStickerHashes().catch(() => {});
  let moved = 0;
  for (const list of Object.values(chatState.history || {})) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isUnlocked()) return;
      if (entry?.type !== 'sticker' || entry.stickerHash || entry.viewOnce || isStickerLibraryId(entry.id)) continue;
      const found = await readMessageMedia(entry.id).catch(() => null);
      if (!found?.blob) continue;
      const hash = await keepStickerOnce(found.blob, { name: entry.name, stickerKind: entry.stickerKind || found.record?.stickerKind || '' }).catch(() => '');
      if (!hash) continue;
      entry.stickerHash = hash;
      await dropMessageMedia(entry.id, { revokeUrl: false });
      moved += 1;
      if (moved % 20 === 0) { storeHistory(); await new Promise((resolve) => setTimeout(resolve, 200)); }
    }
  }
  if (moved) storeHistory();
  /* Entries nothing names, once the whole history is here. */
  if (typeof historyArchive === 'object' && !historyArchive.loaded) return;
  const named = new Set();
  for (const list of Object.values(chatState.history || {})) {
    for (const entry of list || []) if (entry?.stickerHash) named.add(entry.stickerHash);
  }
  const ids = await mediaVaultIds().catch(() => new Set());
  const prefix = stickerLibraryId('');
  for (const id of ids) {
    if (!String(id).startsWith(prefix)) continue;
    const hash = String(id).slice(prefix.length);
    if (!named.has(hash) || packStickerFor(hash)) {
      await dropMessageMedia(id, { revokeUrl: false });
      stickerLibraryHas.delete(id);
    }
  }
}
window.addEventListener('poorija:unlock', () => {
  stickerTidyDone = false;
  setTimeout(() => { tidyStickerStorage().catch((error) => console.warn('[Stickers] tidying the storage failed:', error?.message || error)); }, 20000);
});

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "STICKER_LIBRARY_PREFIX": { get() { return STICKER_LIBRARY_PREFIX; }, set() { throw new TypeError('Assignment to constant variable STICKER_LIBRARY_PREFIX.'); }, configurable: true },
  "STICKER_HASH_PATTERN": { get() { return STICKER_HASH_PATTERN; }, set() { throw new TypeError('Assignment to constant variable STICKER_HASH_PATTERN.'); }, configurable: true },
  "STICKER_KNOWN_KEY": { get() { return STICKER_KNOWN_KEY; }, set() { throw new TypeError('Assignment to constant variable STICKER_KNOWN_KEY.'); }, configurable: true },
  "STICKER_KNOWN_PER_CONTACT": { get() { return STICKER_KNOWN_PER_CONTACT; }, set() { throw new TypeError('Assignment to constant variable STICKER_KNOWN_PER_CONTACT.'); }, configurable: true },
  "stickerContentHash": { get() { return stickerContentHash; }, set(value) { stickerContentHash = value; }, configurable: true },
  "stickerLibraryId": { get() { return stickerLibraryId; }, set(value) { stickerLibraryId = value; }, configurable: true },
  "isStickerLibraryId": { get() { return isStickerLibraryId; }, set(value) { isStickerLibraryId = value; }, configurable: true },
  "packStickerByHash": { get() { return packStickerByHash; }, set() { throw new TypeError('Assignment to constant variable packStickerByHash.'); }, configurable: true },
  "packHashesFor": { get() { return packHashesFor; }, set(value) { packHashesFor = value; }, configurable: true },
  "indexPackStickers": { get() { return indexPackStickers; }, set(value) { indexPackStickers = value; }, configurable: true },
  "packStickerFor": { get() { return packStickerFor; }, set(value) { packStickerFor = value; }, configurable: true },
  "packHashingRunning": { get() { return packHashingRunning; }, set(value) { packHashingRunning = value; }, configurable: true },
  "ensurePackStickerHashes": { get() { return ensurePackStickerHashes; }, set(value) { ensurePackStickerHashes = value; }, configurable: true },
  "stickerLibraryHas": { get() { return stickerLibraryHas; }, set() { throw new TypeError('Assignment to constant variable stickerLibraryHas.'); }, configurable: true },
  "keepStickerOnce": { get() { return keepStickerOnce; }, set(value) { keepStickerOnce = value; }, configurable: true },
  "readStickerByHash": { get() { return readStickerByHash; }, set(value) { readStickerByHash = value; }, configurable: true },
  "stickerHashOfMessage": { get() { return stickerHashOfMessage; }, set(value) { stickerHashOfMessage = value; }, configurable: true },
  "readStickerOfMessage": { get() { return readStickerOfMessage; }, set(value) { readStickerOfMessage = value; }, configurable: true },
  "stickerKnown": { get() { return stickerKnown; }, set(value) { stickerKnown = value; }, configurable: true },
  "stickerKnownMap": { get() { return stickerKnownMap; }, set(value) { stickerKnownMap = value; }, configurable: true },
  "stickerKnownSaveTimer": { get() { return stickerKnownSaveTimer; }, set(value) { stickerKnownSaveTimer = value; }, configurable: true },
  "noteStickerKnown": { get() { return noteStickerKnown; }, set(value) { noteStickerKnown = value; }, configurable: true },
  "forgetStickersKnownBy": { get() { return forgetStickersKnownBy; }, set(value) { forgetStickersKnownBy = value; }, configurable: true },
  "stickerKnownBy": { get() { return stickerKnownBy; }, set(value) { stickerKnownBy = value; }, configurable: true },
  "stickerTidyDone": { get() { return stickerTidyDone; }, set(value) { stickerTidyDone = value; }, configurable: true },
  "tidyStickerStorage": { get() { return tidyStickerStorage; }, set(value) { tidyStickerStorage = value; }, configurable: true },
});
