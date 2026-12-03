/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Where a long history is kept.
 *
 * The history was one value in localStorage, sealed and written whole on every
 * change. At some eight thousand messages that was a sixth of a second of work
 * per message on a desktop, several times that on a phone, and soon after it
 * no longer fitted: the browser refused the write and what arrived from then on
 * was gone at the next start.
 *
 * Past a size, the older part of each conversation moves into IndexedDB, in
 * sealed pieces of a fixed number of messages, and only a piece that changed is
 * written again. The newest messages of every conversation stay where they
 * were. Nothing leaves the old place until the piece holding it has been
 * written; nothing is removed from the pieces until they have all been read in
 * this session; and a small history is kept exactly as before. */

const HISTORY_DB_NAME = 'poorija-history';
const HISTORY_DB_STORE = 'segments';
/* All conversations together, above which the older parts move out. */
const HISTORY_ARCHIVE_AFTER = 1500;
/* Newest messages of each conversation that never move. */
const HISTORY_KEEP = 200;
const HISTORY_SEGMENT = 200;
/* A large history is written at most this often while the app is in front. */
const HISTORY_WRITE_GAP_MS = 600;

/* Fewest newest messages per conversation kept in the old place when it is full. */
const HISTORY_KEEP_MIN = 20;

/* `keep` and `pressure`: localStorage is a few megabytes whatever the browser's
   quota says (the "browser quota" the storage page shows is IndexedDB's), and it
   fills long before 1500 messages when they carry pictures sent inline, or with
   many conversations at 200 each, or during a device sync. A refused write used
   to change nothing — the same too-large write was tried on every message and
   every one failed with a toast. Now a refusal turns archiving on whatever the
   count, and halves how many of each conversation's newest messages stay in the
   old place, until the write fits; the rest go to IndexedDB, which has room. */
const historyArchive = {
  owner: '', loaded: false, loading: null, written: new Map(), forgotten: new Set(), writing: Promise.resolve(), lastWrite: 0, timer: null,
  keep: HISTORY_KEEP, pressure: false, whole: false,
};

function resetHistoryArchive(owner) {
  Object.assign(historyArchive, { owner, loaded: false, loading: null, written: new Map(), forgotten: new Set(), keep: HISTORY_KEEP, pressure: false, whole: false });
}

function openHistoryDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
    const request = window.indexedDB.open(HISTORY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(HISTORY_DB_STORE)) request.result.createObjectStore(HISTORY_DB_STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const db = request.result;
      /* Closed at once when a wipe or a restore wants the database gone. */
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('history database did not open'));
  });
}
const ownerRange = (owner) => IDBKeyRange.bound(`${owner}|`, `${owner}|￿`);

async function readHistorySegments(owner) {
  const db = await openHistoryDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(HISTORY_DB_STORE, 'readonly').objectStore(HISTORY_DB_STORE).getAll(ownerRange(owner));
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
async function writeHistorySegments(rows, remove) {
  const db = await openHistoryDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HISTORY_DB_STORE, 'readwrite');
      const store = tx.objectStore(HISTORY_DB_STORE);
      rows.forEach((row) => store.put(row));
      remove.forEach((id) => store.delete(id));
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('history write aborted'));
    });
  } finally { db.close(); }
}
async function deleteHistoryRanges(ranges) {
  const db = await openHistoryDb();
  try {
    await new Promise((resolve) => {
      const tx = db.transaction(HISTORY_DB_STORE, 'readwrite');
      ranges.forEach((range) => tx.objectStore(HISTORY_DB_STORE).delete(range));
      tx.oncomplete = resolve;
      tx.onabort = resolve;
    });
  } finally { db.close(); }
}
/* Gone with the history it belongs to, after whatever is being written. */
async function clearHistoryArchive(owner = historyArchive.owner) {
  if (!owner) return;
  const queued = historyArchive.writing;
  resetHistoryArchive(historyArchive.owner);
  const run = queued.then(() => deleteHistoryRanges([ownerRange(owner)]));
  historyArchive.writing = run.catch(() => {});
  await run;
}
/* A conversation that was deleted: its pieces go now. Deleting one is always
   said here. A conversation that is merely not in memory (a history that could
   not be read, messages that all ran out) keeps its pieces. */
function forgetHistoryPieces(conversationIds) {
  const owner = chatStorageAddress(CHAT_HISTORY_STORAGE_KEY);
  const prefixes = Array.from(conversationIds).filter(Boolean).map((id) => ({ id, prefix: `${owner}|${id}|` }));
  if (!prefixes.length) return Promise.resolve();
  if (historyArchive.owner !== owner) resetHistoryArchive(owner);
  prefixes.forEach(({ id, prefix }) => {
    historyArchive.forgotten.add(id);
    Array.from(historyArchive.written.keys()).filter((key) => key.startsWith(prefix)).forEach((key) => historyArchive.written.delete(key));
  });
  historyArchive.writing = historyArchive.writing
    .then(() => deleteHistoryRanges(prefixes.map(({ prefix }) => IDBKeyRange.bound(prefix, `${prefix}\uffff`))))
    .catch((error) => console.warn('[History] the older messages of a deleted conversation could not be removed:', error?.message || error));
  return historyArchive.writing;
}

/* A short fingerprint of a piece's contents (FNV-1a), to tell a changed one. */
function historyHash(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${hash >>> 0}`;
}
const historyTotal = (history) => Object.values(history || {}).reduce((sum, list) => sum + (list?.length || 0), 0);

/* A message as a piece keeps it: without the address of a picture held in
   memory, which means nothing later and would have the piece written again each
   time the picture is shown or let go. */
const historyStoredEntry = (key, value) => (key === 'downloadUrl' && typeof value === 'string' && value.startsWith('blob:') ? '' : value);

/* What goes to the old place now, and what the pieces should hold. `whole`:
   every message goes into the pieces, the newest too, for when the old place
   has refused the write. */
function planHistory(history, owner, { whole: wholeAsked = false } = {}) {
  if (historyArchive.owner !== owner) resetHistoryArchive(owner);
  /* The last step under pressure: every message goes into the pieces and the old
     place keeps only what a written piece does not yet hold (pieces are 200
     messages, so halving `keep` alone never moves a shorter conversation). */
  const whole = wholeAsked || historyArchive.whole;
  const archiving = historyTotal(history) > HISTORY_ARCHIVE_AFTER || historyArchive.written.size > 0 || historyArchive.pressure;
  /* Before the pieces have been read, nothing is moved and nothing removed. */
  if (!archiving || !historyArchive.loaded) return { persist: history, want: null };
  const persist = {};
  const want = [];
  Object.entries(history).forEach(([conversationId, list]) => {
    if (!Array.isArray(list)) return;
    const full = whole ? Math.ceil(list.length / HISTORY_SEGMENT)
      : Math.max(0, Math.floor((list.length - historyArchive.keep) / HISTORY_SEGMENT));
    let safe = 0;
    for (let n = 0; n < full; n += 1) {
      const entries = list.slice(n * HISTORY_SEGMENT, (n + 1) * HISTORY_SEGMENT);
      const text = JSON.stringify(entries, historyStoredEntry);
      const id = `${owner}|${conversationId}|${String(n).padStart(6, '0')}`;
      const hash = historyHash(text);
      want.push({ id, conversationId, n, hash, text });
      if (safe === n * HISTORY_SEGMENT && historyArchive.written.get(id) === hash) safe += HISTORY_SEGMENT;
    }
    /* Only what a written piece already holds, unchanged, leaves. */
    persist[conversationId] = safe ? list.slice(safe) : list;
  });
  return { persist, want };
}

function storePlannedSegments(want, owner) {
  const wanted = new Set(want.map((segment) => segment.id));
  const changed = want.filter((segment) => historyArchive.written.get(segment.id) !== segment.hash);
  /* Only a conversation that is here and has become shorter gives up pieces. */
  const present = (id) => Array.isArray(chatState.history[id.slice(owner.length + 1, id.lastIndexOf('|'))]);
  const remove = Array.from(historyArchive.written.keys()).filter((id) => !wanted.has(id) && present(id));
  if (!changed.length && !remove.length) return;
  historyArchive.writing = historyArchive.writing.then(async () => {
    if (historyArchive.owner !== owner || !vaultCanWrite()) return;
    const rows = changed.map((segment) => ({
      id: segment.id,
      conversationId: segment.conversationId,
      n: segment.n,
      cipher: new TextEncoder().encode(app().encryptStorageData(JSON.parse(segment.text))).buffer,
    }));
    await writeHistorySegments(rows, remove);
    if (historyArchive.owner !== owner) return;
    changed.forEach((segment) => historyArchive.written.set(segment.id, segment.hash));
    remove.forEach((id) => historyArchive.written.delete(id));
    /* Written: the old place can now let go of what they hold. */
    if (changed.length) scheduleHistoryWrite();
  }).catch((error) => {
    console.warn('[History] older messages could not be written to the database; they stay where they were:', error?.message || error);
  });
}

/* The one write of the history (20-call-rows.js flushHistoryStore). */
function writeHistoryNow(owner) {
  const { persist, want } = planHistory(chatState.history, owner);
  historyArchive.lastWrite = Date.now();
  /* Quiet while there is still room to move messages out; the last resort
     (everything already as small as it goes) reports as before. */
  const canShrink = !historyArchive.loaded || !historyArchive.whole;
  const kept = saveEncrypted(CHAT_HISTORY_STORAGE_KEY, persist, { quiet: canShrink });
  /* A history that could not be read is left exactly as it is. */
  if (unreadableChatStores.has(owner)) return kept;
  if (!kept && canShrink) {
    if (historyArchive.pressure && historyArchive.loaded) {
      if (historyArchive.keep > HISTORY_KEEP_MIN) historyArchive.keep = Math.max(HISTORY_KEEP_MIN, Math.floor(historyArchive.keep / 2));
      else historyArchive.whole = true;
    }
    historyArchive.pressure = true;
    if (!historyArchive.loaded) {
      /* Read the pieces first (nothing moves before that); the load writes again. */
      loadHistoryArchive().catch(() => {});
      return kept;
    }
  }
  /* Refused (the old place is full): what it would have kept may be about to
     leave a piece, so all of it goes into the pieces first. */
  if (want || (!kept && historyArchive.loaded)) storePlannedSegments(kept ? want : planHistory(chatState.history, owner, { whole: true }).want, owner);
  else if (historyTotal(chatState.history) > HISTORY_ARCHIVE_AFTER && !historyArchive.loaded) loadHistoryArchive().catch(() => {});
  return kept;
}
function scheduleHistoryWrite(delay = HISTORY_WRITE_GAP_MS) {
  if (historyArchive.timer) return;
  historyArchive.timer = window.setTimeout(() => {
    historyArchive.timer = null;
    flushHistoryStore();
  }, delay);
}
/* True when this change can wait for the next write: a large history, written
   a moment ago, with the app in front. A small one is written at once, as ever,
   and so is any when the app is leaving. */
function historyWriteCanWait() {
  if (document.hidden || historyTotal(chatState.history) <= HISTORY_ARCHIVE_AFTER) return false;
  if (Date.now() - historyArchive.lastWrite >= HISTORY_WRITE_GAP_MS) return false;
  scheduleHistoryWrite();
  return true;
}
function flushPendingHistory() {
  if (!historyArchive.timer) return;
  window.clearTimeout(historyArchive.timer);
  historyArchive.timer = null;
  flushHistoryStore();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flushPendingHistory(); });
window.addEventListener('pagehide', flushPendingHistory);
window.addEventListener('poorija:lock', flushPendingHistory);

/* After the history in the old place has been read: the pieces are read and put
   in front of it. */
function loadHistoryArchive() {
  const owner = chatStorageAddress(CHAT_HISTORY_STORAGE_KEY);
  if (historyArchive.owner !== owner) resetHistoryArchive(owner);
  if (unreadableChatStores.has(owner)) return Promise.resolve(false);
  if (historyArchive.loaded) return Promise.resolve(true);
  if (historyArchive.loading) return historyArchive.loading;
  historyArchive.loading = (async () => {
    await historyArchive.writing;
    const rows = await readHistorySegments(owner);
    if (!isUnlocked() || historyArchive.owner !== owner) return false;
    const byConversation = new Map();
    const read = new Map();
    for (const row of rows.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const entries = app().decryptStorageData(new TextDecoder().decode(row.cipher));
      /* One piece that does not open keeps every piece as it is: nothing is
         rewritten or removed on the strength of a partial read. */
      if (!Array.isArray(entries)) throw new Error('a piece of the history did not open');
      read.set(row.id, historyHash(JSON.stringify(entries)));
      if (!byConversation.has(row.conversationId)) byConversation.set(row.conversationId, []);
      byConversation.get(row.conversationId).push(...entries);
    }
    byConversation.forEach((older, conversationId) => {
      /* Deleted while the pieces were being read. */
      if (historyArchive.forgotten.has(conversationId)) return;
      const current = Array.isArray(chatState.history[conversationId]) ? chatState.history[conversationId] : [];
      const known = new Set(current.map((entry) => entry?.id));
      const missing = older.filter((entry) => entry?.id && !known.has(entry.id));
      if (!missing.length) return;
      missing.forEach((entry) => { if (typeof entry.downloadUrl === 'string' && entry.downloadUrl.startsWith('blob:')) entry.downloadUrl = ''; });
      const joined = missing.concat(current);
      /* Pieces written when the old place refused a write overlap it. */
      if (current.length && String(missing[missing.length - 1].createdAt || '') > String(current[0].createdAt || '')) {
        joined.sort((a, b) => String(a?.createdAt || '').localeCompare(String(b?.createdAt || '')));
      }
      chatState.history[conversationId] = joined;
    });
    Array.from(read.keys()).forEach((id) => { if (historyArchive.forgotten.has(id.slice(owner.length + 1, id.lastIndexOf('|')))) read.delete(id); });
    historyArchive.written = read;
    historyArchive.loaded = true;
    if (rows.length) {
      pruneExpiredHistory();
      renderPeers();
      renderMessages();
    }
    if (rows.length || historyArchive.pressure || historyTotal(chatState.history) > HISTORY_ARCHIVE_AFTER) scheduleHistoryWrite();
    return true;
  })().catch((error) => {
    console.warn('[History] older messages could not be read; they are kept as they are:', error?.message || error);
    return false;
  }).finally(() => { historyArchive.loading = null; });
  return historyArchive.loading;
}

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "HISTORY_DB_NAME": { get() { return HISTORY_DB_NAME; }, set() { throw new TypeError('Assignment to constant variable HISTORY_DB_NAME.'); }, configurable: true },
  "HISTORY_DB_STORE": { get() { return HISTORY_DB_STORE; }, set() { throw new TypeError('Assignment to constant variable HISTORY_DB_STORE.'); }, configurable: true },
  "HISTORY_ARCHIVE_AFTER": { get() { return HISTORY_ARCHIVE_AFTER; }, set() { throw new TypeError('Assignment to constant variable HISTORY_ARCHIVE_AFTER.'); }, configurable: true },
  "HISTORY_KEEP": { get() { return HISTORY_KEEP; }, set() { throw new TypeError('Assignment to constant variable HISTORY_KEEP.'); }, configurable: true },
  "HISTORY_SEGMENT": { get() { return HISTORY_SEGMENT; }, set() { throw new TypeError('Assignment to constant variable HISTORY_SEGMENT.'); }, configurable: true },
  "HISTORY_WRITE_GAP_MS": { get() { return HISTORY_WRITE_GAP_MS; }, set() { throw new TypeError('Assignment to constant variable HISTORY_WRITE_GAP_MS.'); }, configurable: true },
  "HISTORY_KEEP_MIN": { get() { return HISTORY_KEEP_MIN; }, set() { throw new TypeError('Assignment to constant variable HISTORY_KEEP_MIN.'); }, configurable: true },
  "historyArchive": { get() { return historyArchive; }, set() { throw new TypeError('Assignment to constant variable historyArchive.'); }, configurable: true },
  "resetHistoryArchive": { get() { return resetHistoryArchive; }, set(value) { resetHistoryArchive = value; }, configurable: true },
  "openHistoryDb": { get() { return openHistoryDb; }, set(value) { openHistoryDb = value; }, configurable: true },
  "ownerRange": { get() { return ownerRange; }, set() { throw new TypeError('Assignment to constant variable ownerRange.'); }, configurable: true },
  "readHistorySegments": { get() { return readHistorySegments; }, set(value) { readHistorySegments = value; }, configurable: true },
  "writeHistorySegments": { get() { return writeHistorySegments; }, set(value) { writeHistorySegments = value; }, configurable: true },
  "deleteHistoryRanges": { get() { return deleteHistoryRanges; }, set(value) { deleteHistoryRanges = value; }, configurable: true },
  "clearHistoryArchive": { get() { return clearHistoryArchive; }, set(value) { clearHistoryArchive = value; }, configurable: true },
  "forgetHistoryPieces": { get() { return forgetHistoryPieces; }, set(value) { forgetHistoryPieces = value; }, configurable: true },
  "historyHash": { get() { return historyHash; }, set(value) { historyHash = value; }, configurable: true },
  "historyTotal": { get() { return historyTotal; }, set() { throw new TypeError('Assignment to constant variable historyTotal.'); }, configurable: true },
  "historyStoredEntry": { get() { return historyStoredEntry; }, set() { throw new TypeError('Assignment to constant variable historyStoredEntry.'); }, configurable: true },
  "planHistory": { get() { return planHistory; }, set(value) { planHistory = value; }, configurable: true },
  "storePlannedSegments": { get() { return storePlannedSegments; }, set(value) { storePlannedSegments = value; }, configurable: true },
  "writeHistoryNow": { get() { return writeHistoryNow; }, set(value) { writeHistoryNow = value; }, configurable: true },
  "scheduleHistoryWrite": { get() { return scheduleHistoryWrite; }, set(value) { scheduleHistoryWrite = value; }, configurable: true },
  "historyWriteCanWait": { get() { return historyWriteCanWait; }, set(value) { historyWriteCanWait = value; }, configurable: true },
  "flushPendingHistory": { get() { return flushPendingHistory; }, set(value) { flushPendingHistory = value; }, configurable: true },
  "loadHistoryArchive": { get() { return loadHistoryArchive; }, set(value) { loadHistoryArchive = value; }, configurable: true },
});
