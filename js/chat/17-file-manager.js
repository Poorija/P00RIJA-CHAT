/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Part 17 of 36 of the Secure Chat module.
   Split out of the original single-file js/chat.js — see js/chat/README.md.
   These files share one global scope and are loaded in order; the numbering is
   that order and must not be changed.

   The local file manager
*/

/* =====================================================================
   The local file manager
   ---------------------------------------------------------------------
   Everything this app stores lives on the device: attachments in an
   encrypted IndexedDB vault, sticker packs and custom ringtones in a
   second one. The settings card could only ever say how many bytes that
   was in total and offer to delete all of it, which is not a choice
   anybody can make safely.

   So: one view of every file, grouped the way people think about them,
   with the size of each group drawn rather than listed, and per-file
   open / save / delete. Nothing here leaves the device — saving writes
   through the browser's own download path from a decrypted blob.
   ===================================================================== */
/* How many times the relay probe-and-discover cycle has run without an
   answer. The declaration used to sit inside the licence comment above, so
   it never existed and the retry path threw instead of retrying. */
let ensureChatTransportRetried = 0;
const FILE_CATEGORIES = [
  { id: 'image', fa: 'تصویرها', en: 'Images', icon: 'fa-image', color: '#38bdf8' },
  { id: 'video', fa: 'ویدیوها', en: 'Video', icon: 'fa-film', color: '#a78bfa' },
  { id: 'audio', fa: 'صداها و ویس‌ها', en: 'Audio & voice', icon: 'fa-microphone', color: '#34d399' },
  { id: 'document', fa: 'اسناد و فایل‌ها', en: 'Documents', icon: 'fa-file-lines', color: '#f59e0b' },
  { id: 'sticker', fa: 'استیکرها', en: 'Stickers', icon: 'fa-face-laugh', color: '#f472b6' },
  { id: 'sound', fa: 'صداهای دلخواه', en: 'Custom sounds', icon: 'fa-bell', color: '#94a3b8' },
];

function fileCategoryOf(record) {
  const mime = String(record.mime || '');
  if (record.kind === 'sticker' || record.stickerKind) return 'sticker';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/') || record.kind === 'voice' || record.kind === 'audio') return 'audio';
  return 'document';
}

/* Walks the vault and keeps only what a list needs. The ciphertext is never
   copied out of the cursor, so indexing half a gigabyte of attachments costs
   one record's worth of memory rather than all of it. */
async function mediaVaultIndex() {
  const files = [];
  try {
    const db = await openMediaDb();
    await new Promise((resolve) => {
      const tx = db.transaction(MEDIA_STORE, 'readonly');
      const request = tx.objectStore(MEDIA_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value;
        if (!rowBelongsHere(value)) { cursor.continue(); return; }
        files.push({
          id: value.id,
          source: 'vault',
          conversationId: value.conversationId || '',
          name: value.name || t('بدون نام', 'Untitled'),
          mime: value.mime || '',
          kind: value.kind || '',
          category: fileCategoryOf(value),
          size: Number(value.size || value.cipher?.byteLength || 0),
          createdAt: Date.parse(value.createdAt || '') || value.lastUsedAt || 0,
        });
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onabort = resolve;
    });
  } catch (error) {
    console.warn('[Files] could not index the vault', error);
  }
  /* A sticker kept once (77-sticker-library.js) belongs to no single message:
     it is listed under the conversation that used it last. */
  const library = files.filter((file) => !file.conversationId && typeof isStickerLibraryId === 'function' && isStickerLibraryId(file.id));
  if (library.length) {
    const lastUse = new Map();
    Object.entries(chatState.history || {}).forEach(([conversationId, list]) => {
      (list || []).forEach((entry) => { if (entry?.stickerHash) lastUse.set(stickerLibraryId(entry.stickerHash), { conversationId, entry }); });
    });
    library.forEach((file) => {
      const use = lastUse.get(file.id);
      if (use) { file.conversationId = use.conversationId; file.usedBy = use.entry.id; }
    });
  }
  return files;
}

function stickerPackEntries() {
  return chatState.stickerPacks.map((pack) => ({
    id: pack.id,
    source: 'pack',
    conversationId: '',
    name: pack.title || t('پک استیکر', 'Sticker pack'),
    mime: 'application/zip',
    kind: 'sticker',
    category: 'sticker',
    size: pack.stickers.reduce((sum, record) => sum + (record.blob?.size || 0), 0),
    count: pack.stickers.length,
    createdAt: Date.parse(pack.createdAt || '') || 0,
  }));
}
function customSoundEntries() {
  return chatState.customSounds.map((sound) => ({
    id: sound.id,
    source: 'sound',
    conversationId: '',
    name: sound.name || t('صدای دلخواه', 'Custom sound'),
    mime: sound.blob?.type || 'audio/*',
    kind: 'sound',
    category: 'sound',
    size: sound.blob?.size || 0,
    createdAt: Date.parse(sound.createdAt || '') || 0,
  }));
}

/* The file manager's three sources, without the rest of the chat module. */
let vaultSourcesReady = false;
async function ensureVaultSources() {
  if (isChatInitialized || vaultSourcesReady) return;
  vaultSourcesReady = true;
  await Promise.all([
    loadStickerPacks().catch(() => { chatState.stickerPacks = []; }),
    loadCustomSounds().catch(() => { chatState.customSounds = []; }),
  ]);
}

async function collectLocalFiles() {
  const vault = await mediaVaultIndex();
  return [...vault, ...stickerPackEntries(), ...customSoundEntries()];
}

function conversationLabelFor(conversationId) {
  if (!conversationId) return '';
  const space = [...chatState.spaces.groups, ...chatState.spaces.channels]
    .find((item) => item.conversationId === conversationId);
  if (space) return space.name || '';
  const peerId = String(conversationId).startsWith('peer:') ? conversationId.slice(5) : '';
  const peer = peerId ? findPeerRecordByPeerId(peerId) : null;
  return peer?.username || peer?.name || '';
}

/* A donut drawn from stroke-dasharray: no chart library, no canvas, and it
   stays sharp at any size and in any theme. */
function usageDonut(slices, total) {
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = slices.filter((slice) => slice.bytes > 0).map((slice) => {
    const fraction = total ? slice.bytes / total : 0;
    const length = fraction * circumference;
    const dash = `<circle class="chat-files-arc" r="${radius}" cx="70" cy="70" fill="none"
      stroke="${slice.color}" stroke-width="17" stroke-linecap="butt"
      stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(2)}"
      stroke-dashoffset="${(-offset).toFixed(2)}"></circle>`;
    offset += length;
    return dash;
  }).join('');
  return `<svg viewBox="0 0 140 140" class="chat-files-donut" role="img" aria-label="${app().escapeHTML(t('سهم هر دسته از فضای اشغال‌شده', 'Share of used space by category'))}">
    <circle r="${radius}" cx="70" cy="70" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="17"></circle>
    ${arcs}
    <text x="70" y="66" text-anchor="middle" class="chat-files-donut-total">${app().escapeHTML(formatVaultBytes(total))}</text>
    <text x="70" y="84" text-anchor="middle" class="chat-files-donut-label">${app().escapeHTML(t('روی این دستگاه', 'on this device'))}</text>
  </svg>`;
}

/* A file of a chat behind its own lock, while it is locked. */
function localFileHidden(file) {
  return Boolean(file?.conversationId) && conversationLocked(file.conversationId);
}
function findLocalFile(id) {
  const file = (chatState.fileManagerCache || []).find((item) => item.id === id);
  return file && !localFileHidden(file) ? file : null;
}

/* An iPhone or iPad saves through the share sheet ("Save Image", "Save to
   Files"): a home-screen web app there ignores a download link to a data: URL
   outright, and a blob link only opens a preview. Elsewhere a plain download.
   A share the system refuses — it wants the tap that started it, and an await
   in between can spend that — falls back to the link. */
function chatIsAppleMobile() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(navigator.platform || '') && (navigator.maxTouchPoints || 0) > 1);
}
async function saveFilesToDevice(files) {
  const list = (files || []).filter(Boolean);
  if (!list.length) return false;
  if (chatIsAppleMobile() && navigator.canShare?.({ files: list })) {
    try {
      await navigator.share({ files: list });
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;
    }
  }
  list.forEach((file) => chatDownloadBlob(file, file.name));
  return true;
}
function chatDownloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name || 'file';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function saveLocalFile(id) {
  const file = findLocalFile(id);
  if (!file) return;
  try {
    if (file.source === 'vault') {
      const media = await readMessageMedia(id);
      if (!media?.blob) throw new Error('missing');
      chatDownloadBlob(media.blob, file.name);
    } else if (file.source === 'pack') {
      const pack = chatState.stickerPacks.find((item) => item.id === id);
      if (!pack) throw new Error('missing');
      chatDownloadBlob(await buildStickerPackArchive(pack), `${pack.title || 'stickers'}.wastickers`);
    } else {
      const sound = chatState.customSounds.find((item) => item.id === id);
      if (!sound?.blob) throw new Error('missing');
      chatDownloadBlob(sound.blob, sound.name || 'sound');
    }
    notify(t('فایل ذخیره شد.', 'File saved.'), 'success');
  } catch (_error) {
    notify(t('این فایل روی دستگاه پیدا نشد.', 'That file is not on this device.'), 'warning');
  }
}

async function openLocalFile(id) {
  const media = await readMessageMedia(id).catch(() => null);
  if (!media?.blob) {
    notify(t('این فایل روی دستگاه پیدا نشد.', 'That file is not on this device.'), 'warning');
    return;
  }
  /* A blob: URL inherits this page's origin, so script inside an SVG (or
     anything HTML-flavoured) opened this way runs as the app. Only the
     inline-safe mime types get a tab; everything else is handed to the
     browser's download path, which does not execute content. */
  const url = URL.createObjectURL(media.blob);
  if (isInlineSafeMediaType(media.blob.type)) {
    window.open(url, '_blank', 'noopener');
  } else {
    const link = document.createElement('a');
    link.href = url;
    link.download = findLocalFile(id)?.name || 'file';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function deleteLocalFile(id) {
  const file = findLocalFile(id);
  if (!file) return;
  if (!await PoorijaDialogs.confirm(t(`«${file.name}» حذف شود؟`, `Delete "${file.name}"?`))) return;
  if (file.source === 'vault') await dropMessageMedia(id);
  else if (file.source === 'pack') await deleteStickerPack(id);
  else await deleteCustomSound(id);
  await renderFileManager();
  renderStorageCard();
  renderMessages();
  await refreshConversationInfo();
}

async function clearFileCategory(category) {
  const files = (chatState.fileManagerCache || []).filter((file) => file.category === category);
  if (!files.length) return;
  const label = FILE_CATEGORIES.find((item) => item.id === category);
  if (!await PoorijaDialogs.confirm(t(
    `${files.length} مورد از «${t(label?.fa || '', label?.en || '')}» حذف شود؟`,
    `Delete ${files.length} items from "${t(label?.fa || '', label?.en || '')}"?`,
  ))) return;
  for (const file of files) {
    /* Sequential on purpose: three different stores, and a parallel storm of
       IndexedDB transactions is how you get a half-deleted category. */
    // eslint-disable-next-line no-await-in-loop
    if (file.source === 'vault') await dropMessageMedia(file.id);
    // eslint-disable-next-line no-await-in-loop
    else if (file.source === 'pack') await deleteStickerPack(file.id);
    // eslint-disable-next-line no-await-in-loop
    else await deleteCustomSound(file.id);
  }
  notify(t(`${files.length} مورد حذف شد.`, `${files.length} items deleted.`), 'success');
  await renderFileManager();
  renderStorageCard();
  renderMessages();
}

async function loadCustomSounds() {
  try {
    chatState.customSounds = (await stickerDbGetAllSounds()) || [];
  } catch (error) {
    console.warn('[Sounds] load failed', error);
    chatState.customSounds = [];
  }
  renderRingtoneSettings();
  renderStorageCard().catch(() => {});
}

async function importCustomSound(file, slot) {
  if (!file) return;
  if (!/^audio\//i.test(file.type) && !/\.(mp3|m4a|aac|ogg|oga|wav|flac|opus|weba)$/i.test(file.name)) {
    notify(t('فقط فایل صوتی پشتیبانی می‌شود.', 'Only audio files are supported.'), 'warning');
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    notify(t('فایل صدا باید کمتر از ۴ مگابایت باشد.', 'The sound file must be under 4 MB.'), 'warning');
    return;
  }
  const record = {
    id: `snd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    slot: slot === 'message' ? 'message' : 'call',
    title: file.name.replace(/\.[^.]+$/, '').slice(0, 48),
    mime: file.type || 'audio/mpeg',
    blob: file,
    createdAt: new Date().toISOString(),
  };
  try {
    await stickerDbPutSound(record);
  } catch (error) {
    notify(t('ذخیرهٔ صدا ناموفق بود.', 'Saving the sound failed.'), 'error');
    return;
  }
  chatState.customSounds.push(record);
  chatState.profile = {
    ...chatState.profile,
    ...buildProfileDraft(),
    [record.slot === 'message' ? 'messageToneId' : 'ringtoneId']: record.id,
  };
  saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  renderRingtoneSettings();
  notify(t('صدای دلخواه ذخیره و انتخاب شد.', 'Custom sound saved and selected.'), 'success');
}

function findCustomSound(id) {
  return chatState.customSounds.find((sound) => sound.id === id) || null;
}

function customSoundUrl(record) {
  if (!record?.blob) return '';
  const cached = chatState.stickerUrls.get(record.id);
  if (cached) return cached;
  const url = URL.createObjectURL(record.blob);
  chatState.stickerUrls.set(record.id, url);
  return url;
}

async function deleteCustomSound(id) {
  const index = chatState.customSounds.findIndex((sound) => sound.id === id);
  if (index < 0) return;
  const [record] = chatState.customSounds.splice(index, 1);
  const url = chatState.stickerUrls.get(record.id);
  if (url) {
    URL.revokeObjectURL(url);
    chatState.stickerUrls.delete(record.id);
  }
  try { await stickerDbDeleteSound(id); } catch (_error) { /* the in-memory removal already took effect */ }
  const patch = {};
  if (chatState.profile.ringtoneId === id) patch.ringtoneId = 'classic';
  if (chatState.profile.messageToneId === id) patch.messageToneId = 'chime';
  if (Object.keys(patch).length) {
    chatState.profile = { ...chatState.profile, ...buildProfileDraft(), ...patch };
    saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  }
  renderRingtoneSettings();
}
const chatState = {
initialized: false,
profile: {
name: '',
serverUrl: '',
presenceUrl: '',
peerOrigin: '',
autoConnect: true,
allowVideo: true,
autoDiscovery: true,
showSuspensionCountdown: true,
avatarData: '',
stablePeerId: '',
turnUrl: '',
turnUsername: '',
turnCredential: '',
/* Which relay handed over the three fields above, so the app can tell a
   credential it fetched from one the user typed -- and, more to the point,
   tell a credential fetched from THIS relay from one fetched from a different
   one. A client that keeps the TURN of a relay on another continent sends
   every relayed call the long way round, which is the one thing a nearby TURN
   exists to prevent. TURN_ORIGIN_MANUAL marks a triple entered by hand; it
   matches no origin, so nothing replaces it. */
turnOrigin: '',
/* Relay origin -> the identity first seen there. See the block above
   relayIdFromPublicKey() for why a relay has an identity at all, and why a
   change to one is shown rather than followed. */
relayPins: {},
/* null = decide from whether a TURN server is configured; see peerOptions(). */
publicStun: null,
ringtoneId: 'classic',
messageToneId: 'chime',
},
identity: null,
history: {},
sessionKeys: {},
spaces: {
groups: [],
channels: [],
},
calls: [],
peers: [],
/* Sockets elsewhere that hold this same identity — filled from the peers
   payload by the relay handler, never persisted. Family, not contacts. */
linkedDevices: [],
stickerPacks: [],
/* The saved GIFs: one record in the sticker store, lifted out of the pack
   list by loadStickerPacks() (55-gifs-and-keyboard-stickers.js). */
gifLibrary: null,
stickerPanelMode: 'stickers',
stickerActivePackId: '',
stickerManageMode: false,
stickerUrls: new Map(),
mediaUrls: new Map(),
mediaHydrating: new Set(),
mediaStatsCache: null,
chatUnlocked: false,
chatLockResolved: false,
groupCall: null,
selectionMode: false,
selectedMessages: new Set(),
threadRender: { conversationId: '', newestId: '' },
chatLastSeenAt: 0,
chatLockTimer: 0,
callChromeTimer: 0,
callLastInputAt: 0,
callChromeWasHidden: null,
callLevelMeter: null,
callLevelFrame: 0,
customSounds: [],
customRingtoneAudio: null,
activePeerClientId: null,
activeConversationId: '',
activeView: 'chats',
searchQuery: '',
ws: null,
peer: null,
peerTransportOrigin: '',
peerId: '',
clientId: '',
connected: false,
serverReachable: false,
shouldReconnect: false,
reconnectTimer: null,
sessions: new Map(),
chatListFilter: 'all',
/* Half-written messages, per conversation. Switching chats used to throw the
   text away, which is the single most common way to lose something you had
   already thought about. */
drafts: {},
/* Conversations the user deliberately marked unread — a to-do flag that
   survives having actually read them. */
manualUnread: {},
incomingFiles: new Map(),
/* Blobs still in flight, kept briefly so a receiver that ends up with a gap
   can ask for those chunks again instead of losing the whole file. */
outgoingFiles: new Map(),
/* Live transfers waiting on the recipient's file-accept / file-decline answer,
   keyed by transferId. */
transferConsentWaiters: new Map(),
/* Peers whose side of THIS device's key change is still unanswered: they hold
   a new identity key, we have not accepted it yet, and until we do their live
   session cannot come up. Keyed by the peer's peerId. */
awaitingKeyAccept: new Set(),
/* Small per-device choices that are neither profile nor identity: the
   auto-download quota lives here. */
prefs: { autoDownloadLimitBytes: DEFAULT_AUTO_DOWNLOAD_LIMIT_BYTES },
currentCall: null,
currentCallStartedAt: 0,
currentCallAnsweredAt: 0,
currentCallLogged: false,
currentCallDirection: 'out',
outgoingCallTimer: null,
incomingCallTimer: null,
outgoingRingTimer: null,
groupRingTimer: null,
pendingIncomingCall: null,
localStream: null,
remoteStream: null,
mediaRecorder: null,
recordedChunks: [],
voiceRecorderStream: null,
voiceRecorderAudioContext: null,
voiceDraft: null,
voiceDraftUrl: '',
expiryTimer: null,
timerSeconds: 0,
timerPopoverOpen: false,
replyToId: '',
editingMessageId: '',
callFilter: 'all',
activeCallLog: null,
callSelectMode: false,
callSelection: new Set(),
callSearch: '',
activeReactionMessageId: '',
/* Which message's toolbar is open.
   Held here rather than as a class on the bubble, because renderMessages()
   rebuilds the panel and a class does not survive that — and renderMessages()
   is called by the reaction button itself, by the lock ticker, and by every
   arriving receipt. The toolbar vanished "after a few seconds" for that reason,
   and pressing the emoji button appeared to do nothing at all: the re-render it
   triggered took away the very toolbar the picker hangs off. */
activeMessageId: '',
activeForwardMessageId: '',
avatarEditor: null,
pendingAvatarData: '',
recordingStartTime: 0,
recordingElapsed: 0,
recordingPaused: false,
recordingInterval: null,
voiceWaveformData: [],
playbackInterval: null,
pendingIncomingInvite: null,
pendingIncomingAccept: false,
currentCallMode: 'voice',
endingCurrentCall: false,
callMuted: false,
callHeld: false,
callSpeakerEnabled: false,
callVideoEnabled: true,
callFacingMode: 'user',
callDisplayMode: 'fullscreen',
callPrimaryVideo: 'remote',
callMirrorSelf: true,
callMirrorShared: false,
callTimerInterval: null,
callQualityTimer: null,
callQuality: 'unknown',
callActiveSinkId: 'default',
remoteCallState: { muted: false, held: false, videoOff: false, screen: false },
floatingCallPosition: {
x: 24,
y: 24,
},
draggingFloatingCall: false,
floatingDragOffset: null,
portalsMounted: false,
timerPortalMounted: false,
heartbeatTimer: null,
reconnectAttempt: 0,
peerHealAttempt: 0,
peerHealTimer: null,
peerVerifyTimer: null,
peerHealInFlight: false,
wsWatchdogTimer: null,
lastInboundAt: 0,
lastTransportNoticeAt: 0,
iceRecoveryTimer: null,
iceRestartAttempt: 0,
peerIdRetryAttempt: 0,
peerConnectStartedAt: 0,
transportConnectInFlight: false,
transportConnectQueued: false,
lastWatchdogTickAt: 0,
historySaveTimer: null,
typingTimers: new Map(),
wsMessageQueues: new Map(),
/* Outbound message id → the conversation it belongs to, for the relay's
   queued/error frames. The server echoes the `tag` we put on a relay frame;
   without this map there is nothing to look that echo up against. */
pendingRelayTags: new Map(),
sessionWarmupTimers: new Map(),
sessionWarmupInFlight: new Set(),
serverRestriction: null,
serverRestrictionCountdownTimer: null,
serverRestrictionProbeTimer: null,
lastRestrictionNoticeAt: 0,
lastRestrictionNoticeText: '',
pinnedConversations: [],
qrScanner: null,
screenStream: null,
ringtoneAudioContext: null,
ringtoneInterval: null,
ringtoneStopTimer: null,
ringtonePrimed: false,
};
function app() {
return window.PoorijaApp;
}
function appState() {
return app()?.state;
}
function isUnlocked() {
/* activeProfile, not just masterPassword.

   A quick unlock used to set the password without opening the vault, and this
   function said yes to that: chat rendered, the user set a display name and a
   chat lock, and every write threw into a catch below. Treating "no profile"
   as locked makes the failure visible instead of silent. */
const st = appState();
return Boolean(st && !st.isLocked && st.masterPassword && st.activeProfile);
}
/* May the connection be kept up — which is not the same question as "is the
   vault open".
 *
 * The lock is a screen, not a teardown (js/app.js lockApp): the profile's key
 * stays, the identity stays in memory, and a locked app is meant to stay
 * connected and keep receiving. But every path that repairs the connection asked
 * isUnlocked(), so one that died while the screen was locked — which is every
 * one on a phone that locks itself when it is put away — was never repaired: the
 * app came back to its lock screen "Disconnected" with nothing scheduled to
 * change that, and only began to connect after the password was typed. This
 * is the answer those paths want: the vault is open, or this page already
 * holds the identity of an open profile. A page that was reloaded onto the lock
 * screen holds neither and still waits for the password. */
function transportMayRun() {
if (isUnlocked()) return true;
const st = appState();
return Boolean(st && st.activeProfile
&& chatState.identity?.publicKeyData && identityHasPrivate(chatState.identity)
&& chatState.profile && chatState.profile.chatEnabled !== false
&& !chatState.wiped);
}
function language() {
return appState()?.language || 'fa';
}
function notify(message, type = 'info') {
if (type === 'error' || type === 'warning') {
window.__poorijaChatErrors = window.__poorijaChatErrors || [];
window.__poorijaChatErrors.push(String(message).slice(0, 70));
if (window.__poorijaChatErrors.length > 12) window.__poorijaChatErrors.shift();
}
app()?.showNotification?.(message, type);
}
function t(fa, en) {
return language() === 'fa' ? fa : en;
}
// Failed reads must never become successful writes of empty defaults.
const unreadableChatStores = new Set();
/* A read-through cache beside the encrypted store.
 *
 * The chat used to disconnect when the app locked, so no code ever ran with
 * the vault shut and storage was simply unreadable. The lock no longer
 * disconnects — messages arrive while the user is away, and that is the
 * point — but the code that receives them still reads storage: findPrekey
 * re-reads the prekey list on every envelope, and while locked those reads
 * came back empty, so minutes-old envelopes were declared past their window,
 * noted as expired, ACKNOWLEDGED, and the relay destroyed them.
 *
 * The cache holds the live copy of every chat store this session has read or
 * written. Reads are served from it whether the vault is open or shut;
 * writes go into it always, and reach localStorage the moment the key
 * exists — flushEncryptedStoreCache() runs on unlock for everything that
 * piled up while the vault was shut. Nothing new is held in memory that the
 * running chat was not already holding: chatState itself is the same
 * plaintext. */
const encryptedStoreCache = new Map();
function chatStorageAddress(key) {
return window.PoorijaVault.__native.resolve(key);
}
function reportChatStorageFailure(key) {
notify(t('خواندن یا ذخیره داده‌های چت ناموفق بود. داده‌های قبلی حفظ شده‌اند؛ برنامه را دوباره باز کنید یا فضای دستگاه را بررسی کنید.',
  'Chat storage failed. Existing data was preserved; reopen the app or check device storage.'), 'error');
}
/* Can a write reach storage right now — with the screen locked as well.
 *
 * The lock is a screen (js/app.js lockApp): the profile's key is still in this
 * page, and what is written under it is exactly what an open app writes. A
 * write used to wait for the unlock, and what arrived at a locked app lived
 * only in memory until then; a phone that discards a backgrounded page lost it
 * -- after the relay had been told it was safe. A page that holds no key (a
 * reload onto the lock screen) still cannot write, and holds. */
function vaultCanWrite() {
if (isUnlocked()) return true;
const st = appState();
return Boolean(st && st.activeProfile && !chatState?.wiped);
}
function isStorageQuotaError(error) {
return Boolean(error) && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
|| error.code === 22 || error.code === 1014);
}
/* `quiet`: the caller has a way out when the write is refused (the history moves
   its older part into IndexedDB and tries again), so a refusal is not yet worth
   telling the person about. */
function saveEncrypted(key, value, { quiet = false } = {}) {
const address = chatStorageAddress(key);
if (unreadableChatStores.has(address)) return false;
encryptedStoreCache.set(address, { value, dirty: true });
/* A write with no key at all is held, not refused: the arrival that made it
   is real, and dropping it on the floor is what produced messages that
   vanished between lock and unlock. */
if (!vaultCanWrite()) return true;
try {
localStorage.setItem(key, app().encryptStorageData(value));
const entry = encryptedStoreCache.get(address);
if (entry) entry.dirty = false;
return true;
} catch (error) {
console.error(`[chat] failed to save ${key}:`, error);
if (!(quiet && isStorageQuotaError(error))) reportChatStorageFailure(key);
return false;
}
}
/* A value gone for good: the live copy as well, or the next read would hand
   it straight back from the cache. */
function forgetEncrypted(key) {
try { localStorage.removeItem(key); } catch (_error) { /* private mode */ }
encryptedStoreCache.delete(chatStorageAddress(key));
unreadableChatStores.delete(chatStorageAddress(key));
}
function loadEncrypted(key, fallback) {
const address = chatStorageAddress(key);
if (unreadableChatStores.has(address)) return fallback;
const cached = encryptedStoreCache.get(address);
if (cached) return cached.value;
/* No live copy and the vault is shut: the honest answer is the fallback —
   the key exists but cannot be read yet, and the poorija:unlock listener
   re-runs every one of these reads with the key in hand. Returning a default
   here used to toast three errors per notification-tap cold start. */
if (!isUnlocked()) return fallback;
try {
const raw = localStorage.getItem(key);
if (raw === null) {
unreadableChatStores.delete(address);
return fallback;
}
let decrypted = app()?.decryptStorageData(raw);
if (decrypted === null || decrypted === undefined) {
const legacy = JSON.parse(raw);
// Never interpret an encrypted envelope as application data after auth fails.
if (!legacy || typeof legacy !== 'object' || 'v' in legacy || 'ct' in legacy || 'mac' in legacy) {
throw new Error('Unreadable chat storage');
}
decrypted = legacy;
}
if (key === CHAT_HISTORY_STORAGE_KEY && (!decrypted || Array.isArray(decrypted)
  || typeof decrypted !== 'object' || !Object.values(decrypted).every(Array.isArray))) {
throw new Error('Invalid chat history');
}
unreadableChatStores.delete(address);
encryptedStoreCache.set(address, { value: decrypted, dirty: false });
return decrypted;
} catch (error) {
unreadableChatStores.add(address);
console.error(`[chat] preserving unreadable ${key}:`, error);
reportChatStorageFailure(key);
return fallback;
}
}
/* Persist everything the cache has been holding. Runs on unlock: whatever
   arrived while the vault was shut lands in localStorage here. */
function flushEncryptedStoreCache() {
if (!vaultCanWrite()) return 0;
let flushed = 0;
for (const [address, entry] of encryptedStoreCache) {
if (!entry.dirty) continue;
try {
localStorage.setItem(address, app().encryptStorageData(entry.value));
entry.dirty = false;
flushed += 1;
} catch (error) {
console.error(`[chat] could not flush ${address}:`, error);
}
}
return flushed;
}
/* The relay address the person configured, whatever is in use right now. */
function configuredRelayOrigin() {
const configured = String(chatState.profile.serverUrl || '').trim();
const fallbackOrigin = defaultRelayFallbackOrigin();
if (!configured || configured === 'file://' || configured === 'null') return fallbackOrigin;
return normalizeRelayOrigin(configured, fallbackOrigin);
}
/* The address in use: the configured one, or a mirror of the same relay that
   proved it holds the relay's key while the configured one was unreachable
   (52-relay-mirrors.js). A mirror chosen for another configured relay never
   applies. */
function chatServerOrigin() {
const configured = configuredRelayOrigin();
/* On the way to a better home (63-relay-choice.js): until it says yes. */
if (chatState.pendingDirectMove?.origin) return chatState.pendingDirectMove.origin;
/* A guest stay on another relay of the family (62-guest-mode.js) comes first:
   home and all its addresses are unreachable, which is why it began. */
const guest = chatState.profile.activeGuest;
if (guest && guest.homeOrigin === configured && typeof guest.origin === 'string' && guest.origin) return guest.origin;
const mirror = chatState.profile.activeMirror;
if (mirror && mirror.primary === configured && typeof mirror.origin === 'string' && mirror.origin) return mirror.origin;
return configured;
}
/* The auto-download quota: an incoming live transfer at or under this size is
   accepted silently and written straight into the encrypted vault; anything
   larger is put to the user first. Zero means "never download without asking". */
function chatAutoDownloadLimitBytes() {
const raw = Number(chatState.prefs?.autoDownloadLimitBytes);
if (!Number.isFinite(raw) || raw < 0) return DEFAULT_AUTO_DOWNLOAD_LIMIT_BYTES;
return raw;
}
/* Whether this device answers a message with a receipt.
 *
 * A read receipt is a guaranteed, immediate reply to every message that
 * arrives — and that is exactly what makes it useful to somebody watching
 * the outside of the traffic. Published work on Signal's sealed sender shows
 * the pairs who are talking can be recovered by statistical disclosure from
 * that reply alone, without reading anything: the content stays sealed and
 * the shape of the conversation does not. Signal has no way to turn it off,
 * which is what makes it work so reliably as a signal.
 *
 * On by default, because silently changing what an existing conversation
 * does would be its own surprise. What matters is that it can be turned off
 * at all, and that turning it off stops the automatic reply rather than only
 * hiding the ticks. */
function receiptsEnabled() {
return chatState.prefs?.sendReceipts !== false;
}
function saveChatPrefs() {
saveEncrypted(CHAT_PREFS_STORAGE_KEY, {
autoDownloadLimitBytes: chatAutoDownloadLimitBytes(),
relayOnboardAsked: Boolean(chatState.prefs?.relayOnboardAsked),
sendReceipts: receiptsEnabled(),
/* The pixel step the last video call settled at, so the next one starts near
   an answer that held instead of asking for 1080p and walking down through
   the opening seconds. A number, and one this device worked out about itself:
   it says nothing about who was called or when. */
callPixelStep: Number(chatState.prefs?.callPixelStep ?? 0),
/* Which TURN server worked for which contact. Round trips and loss rates
   against server addresses — the call log already records who was called, so
   this adds how the network behaved and no new fact about the conversation. */
turnChoices: chatState.prefs?.turnChoices && typeof chatState.prefs.turnChoices === 'object'
? chatState.prefs.turnChoices : {},
/* Which contacts' direct path failed recently (see 42-path-manager.js):
   timestamps against fingerprints, nothing about what was said. */
pathChoices: chatState.prefs?.pathChoices && typeof chatState.prefs.pathChoices === 'object'
? chatState.prefs.pathChoices : {},
/* Whether the contacts this device had before message requests existed
   have been marked accepted (49-message-requests.js). */
requestsSeeded: Boolean(chatState.prefs?.requestsSeeded),
/* Sender-made link previews, desktop only and off unless turned on
   (54-link-preview.js). */
linkPreviews: chatState.prefs?.linkPreviews === true,
/* What a notification may say (69-notice-hints.js): off until asked for. The
   keys are this account's own, kept with the prefs because they are the same
   kind of thing: a choice made on this device. */
notifyShowSender: chatState.prefs?.notifyShowSender === true,
notifyShowPreview: chatState.prefs?.notifyShowPreview === true,
noticeKeys: chatState.prefs?.noticeKeys && typeof chatState.prefs.noticeKeys === 'object' ? chatState.prefs.noticeKeys : {},
noticeGivenTo: chatState.prefs?.noticeGivenTo && typeof chatState.prefs.noticeGivenTo === 'object' ? chatState.prefs.noticeGivenTo : {},
});
}
/* The webview's internal origin is never a relay.
 *
 * macOS and iOS serve the native shell from 'tauri://localhost', which this
 * already rejected. Linux serves it from 'https://tauri.localhost' and Windows
 * from 'http://tauri.localhost', which pass the http(s) check below and were
 * therefore returned as if they were a real server — so the same build that
 * worked on macOS pointed the chat at itself on Linux and Windows and never
 * connected. That asymmetry, not anything about WebKitGTK, is the "Linux
 * cannot reach the chat server" bug. Any protocol is matched by hostname
 * because the scheme is the platform's choice, not ours. */
function isInternalShellOrigin(url) {
  try {
    const parsed = typeof url === 'string' ? new URL(url) : url;
    if (/^tauri:/i.test(parsed.protocol)) return true;
    return /^tauri\.localhost$/i.test(parsed.hostname);
  } catch (_error) {
    return false;
  }
}
/* A server address that can actually answer. Anything that points back at
 * this webview, names no host at all, or carries a bare single-label host
 * (the "tauri" disaster: a saved internal origin survives normalization as
 * https://tauri and every connect attempt then dies in DNS with NXDOMAIN) is
 * not a relay — callers replace it with the shell's hinted default instead of
 * firing requests at it. */
function isUsableRelayOrigin(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'file://') return false;
  if (isInternalShellOrigin(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = String(parsed.hostname || '').toLowerCase();
    if (!host) return false;
    if (!host.includes('.') && !isLocalRelayHostname(host) && !isPrivateIpv4(host)) return false;
    return true;
  } catch (_error) {
    return false;
  }
}
/* WebRTC is the one thing PeerJS refuses to run without, and the one thing
 * WebKitGTK — the Linux native shell's engine — does not ship. Chat itself
 * rides the relay WebSocket and needs none of it, so "can a peer exist here"
 * and "is the relay reachable" are separate questions: when this returns
 * false the transport runs relay-only (messages, presence, offline queue) and
 * only the P2P layer — direct calls — is declared unavailable. */
function webRTCSupported() {
  return typeof window.RTCPeerConnection === 'function'
    || typeof window.webkitRTCPeerConnection === 'function';
}
function defaultRelayFallbackOrigin() {
if (window.location.protocol === 'file:' || window.location.protocol === 'tauri:') return 'http://127.0.0.1:11220';
try {
const current = new URL(window.location.origin);
if (isInternalShellOrigin(current)) {
  const hinted = relayHintOrigins().find((value) => /^https?:\/\//i.test(String(value || '')));
  return hinted || 'http://127.0.0.1:11220';
}
if (current.protocol === 'http:' || current.protocol === 'https:') return current.origin;
} catch (error) {
/* noop */
}
return 'http://127.0.0.1:11220';
}
function isLocalRelayHostname(hostname = '') {
const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.localhost');
}
function relayHostnameFromInput(value = '') {
const hostish = String(value || '').trim().split(/[/?#]/)[0].toLowerCase();
if (hostish.startsWith('[')) return hostish.slice(1).split(']')[0] || '';
return hostish.split(':')[0] || '';
}
function normalizeRelayOrigin(raw = '', fallbackOrigin = defaultRelayFallbackOrigin()) {
const trimmed = String(raw || '').trim();
if (!trimmed || trimmed === 'file://' || trimmed === 'null') return fallbackOrigin;
/* The webview's own origin must never become the relay: normalized it would
   survive as a one-label host ("tauri") that only produces DNS failures. */
if (isInternalShellOrigin(trimmed)) return fallbackOrigin;
try {
const isLocal = isLocalRelayHostname(relayHostnameFromInput(trimmed)) || isPrivateIpv4(relayHostnameFromInput(trimmed));
const withScheme = /^https?:\/\//i.test(trimmed)
? trimmed
: `${isLocal ? 'http' : 'https'}://${trimmed}`;
const parsed = new URL(withScheme);
if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallbackOrigin;
/* "https://tauri://localhost" parses with host "tauri" — a single label that
   can only die in name resolution. A relay answers on a real name. */
const host = String(parsed.hostname || '').toLowerCase();
if (!host.includes('.') && !isLocalRelayHostname(host) && !isPrivateIpv4(host)) return fallbackOrigin;
// In PWA/HTTPS contexts, Safari/Chrome may block HTTP requests to local IPs.
// We keep the original protocol if provided, otherwise default based on locality.
return parsed.origin;
} catch (error) {
return fallbackOrigin;
}
}
function relayHintOrigins() {
const values = [];
const append = (value) => {
if (!value) return;
if (Array.isArray(value)) {
value.forEach(append);
return;
}
if (typeof value === 'object') {
append(value.origin || value.url || value.relayOrigin);
return;
}
values.push(String(value));
};
append(window.__POORIJA_RELAY_HINTS__);
append(window.__POORIJA_DEFAULT_RELAY_ORIGINS__);
document.querySelectorAll('meta[name="poorija-relay-origin"]').forEach((meta) => append(meta.getAttribute('content')));
return values;
}
/* What to put in the server box on a profile that has never had one.
 *
 * In a browser the page's own origin is right: the app is served BY the relay.
 * In the native shell it is catastrophically wrong — window.location.origin is
 * the webview's internal origin ('tauri://localhost' on macOS and iOS,
 * 'https://tauri.localhost' on Linux, 'http://tauri.localhost' on Windows), so
 * a fresh install pointed the chat at itself and simply never connected. That
 * is the whole of the "the Linux build will not reach the chat server" report:
 * nothing about Linux was broken except that it was the copy installed fresh.
 *
 * A build can carry its own answer through relay-hints.js, which is what the
 * distributed installers should ship. Failing that, leave it blank rather than
 * pre-filling a value that cannot work — an empty box asks a question, a wrong
 * one hides it. */
function defaultRelayOriginForShell() {
  const nativeShell = Boolean(window.PoorijaDesktop?.available);
  const internalOrigin = isInternalShellOrigin(window.location.href);
  /* The native shell ships with NO default relay at all: the suite is open
     source and self-hostable, so tying a fresh install to the developer's
     server would be wrong. Native starts with chat OFF and an explicit
     first-run question; the PWA keeps its origin, which IS the relay it was
     served from. */
  if (nativeShell || internalOrigin) return '';
  const hinted = relayHintOrigins().find((value) => /^https?:\/\//i.test(String(value || '')));
  if (window.location.protocol === 'file:') return hinted || 'http://127.0.0.1:11220';
  return window.location.origin;
}
/* ===================== چت امن: سوییچ اصلی و کانفیگ ===================== */
/* The master switch. OFF is a hard stop for everything relay-shaped: no
 * presence dial, no watchdog, no heartbeat, no reconnect timer, no
 * notifications. The rest of the suite — vault, files, stego, SSH — never
 * cared about the relay and keeps working exactly as before. */
function chatEnabled() {
  return Boolean(chatState.profile.chatEnabled) && isUsableRelayOrigin(chatState.profile.serverUrl);
}
function applyChatEnabled(on, { silent = false } = {}) {
  const wanted = Boolean(on);
  if (wanted && !isUsableRelayOrigin(chatState.profile.serverUrl)) {
    if (!silent) {
      notify(t('اول یک آدرس سرور معتبر وارد کنید یا فایل کانفیگ را ایمپورت کنید.', 'Enter a valid server address or import a config file first.'), 'warning');
    }
    return false;
  }
  chatState.profile.chatEnabled = wanted;
  saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  if (wanted) {
    chatState.manualOffline = false;
    chatState.shouldReconnect = true;
    connectChatTransport().catch(console.error);
  } else {
    /* Hard stop: every timer the transport owns goes away with it. */
    chatState.manualOffline = true;
    chatState.shouldReconnect = false;
    chatState.transportConnectQueued = false;
    clearReconnectTimer();
    clearPeerHealTimers();
    stopTransportWatchdog();
    if (chatState.heartbeatTimer) {
      clearInterval(chatState.heartbeatTimer);
      chatState.heartbeatTimer = null;
    }
    if (chatState.ws) {
      const dying = chatState.ws;
      chatState.ws = null;
      try { dying.close(); } catch (_error) { /* already gone */ }
    }
    if (chatState.peer && !chatState.peer.destroyed) {
      const deadPeer = chatState.peer;
      chatState.peer = null;
      chatState.peerId = '';
      try { deadPeer.destroy(); } catch (_error) { /* already gone */ }
    }
    chatState.connected = false;
    setConnectionState(false, ['چت امن خاموش است', 'Secure chat is off']);
  }
  renderStaticUi();
  return true;
}
/* The question a native install asks when it has no relay to talk to: on its
 * first run (the messenger half starts OFF by design), once after the relay has
 * been taken away, and, with `invalid`, when the address set was tried, never
 * has answered as a relay and does not now. Opening the app is not a reason to
 * ask: with a relay set it connects by itself. "Later" means exactly that — the
 * switch and this question live in Settings. */
const relayAskedAbout = new Set();
function maybeAskRelayOnboarding({ invalid = false } = {}) {
  if (!window.PoorijaDesktop?.available) return;
  /* Before the vault is open nothing of the profile has been read, and an empty
     profile looks like one with no relay: the question came at every start. */
  if (!isUnlocked()) return;
  chatState.prefs = chatState.prefs || {};
  const address = String(chatState.profile.serverUrl || '').trim();
  const none = !isUsableRelayOrigin(address);
  if (!none && !invalid) {
    /* A relay is set: should it be taken away, the question is due again. */
    if (chatState.prefs.relayOnboardAsked) {
      chatState.prefs.relayOnboardAsked = false;
      saveChatPrefs();
    }
    return;
  }
  if (none) {
    if (chatState.prefs.relayOnboardAsked) return;
    chatState.prefs.relayOnboardAsked = true;
    saveChatPrefs();
  } else {
    /* Once for one address, not at every attempt to reach it. */
    if (relayAskedAbout.has(address)) return;
    relayAskedAbout.add(address);
  }
  window.PoorijaDialogs?.choose(
    none ? t('به یک سرور رله وصل شوید؟', 'Connect to a relay server?')
      : t('این آدرس به‌عنوان سرور رله پاسخ نمی‌دهد. تنظیم سرور را باز کنیم؟', 'This address does not answer as a relay. Open the server settings?'),
    [
      { value: 'yes', label: t('بله، اتصال به سرور', 'Yes, set up a server'), hint: t('آدرس را دستی وارد می‌کنید، فایل کانفیگ را ایمپورت می‌کنید یا QR می‌خوانید.', 'You will enter an address, import a config file, or scan a QR.') },
      { value: 'no', label: t('فعال‌سازی بعداً', 'Maybe later'), hint: none
        ? t('چت امن خاموش می‌ماند؛ هر زمان خواستید از تنظیمات چت روشنش کنید.', 'Secure chat stays off; turn it on any time from the chat settings.')
        : t('تا آدرس درست نشود، چت وصل نمی‌شود.', 'The chat does not connect until the address is right.') },
    ],
    { title: t('چت امن', 'Secure Chat') }
  ).then((choice) => {
    if (choice !== 'yes') return;
    window.switchTab?.('settings');
    window.setTimeout(() => window.PoorijaSettingsPages?.open('connection'), 400);
  }).catch(() => { /* dialog queue closed */ });
}
/* ===================== فایل کانفیگ اتصال (خروجی/ایمپورت) ===================== */
/* The connection settings as one portable, password-encrypted file: the relay
 * origin, its presence/peer endpoints and the TURN block. It deliberately
 * carries no user secrets — no keys, no messages — but the TURN credential is
 * a shared server secret, so the file is always encrypted before it leaves
 * the machine. Same KDF and cipher as chat-history export. */
const RELAY_CONFIG_TYPE = 'poorija-relay-config';
function buildRelayConfigPayload() {
  const origin = chatServerOrigin();
  if (!isUsableRelayOrigin(origin)) return null;
  return {
    app: 'P00RIJA Cryptography',
    type: RELAY_CONFIG_TYPE,
    version: 1,
    label: 'relay',
    serverUrl: origin,
    presenceUrl: chatState.profile.presenceUrl || '',
    peerOrigin: chatState.profile.peerOrigin || '',
    turnUrl: chatState.profile.turnUrl || '',
    turnUsername: chatState.profile.turnUsername || '',
    turnCredential: chatState.profile.turnCredential || '',
  };
}
async function exportRelayConfigFile() {
  const payload = buildRelayConfigPayload();
  if (!payload) {
    notify(t('هنوز یک آدرس سرور معتبر ذخیره نشده است.', 'No valid server address is saved yet.'), 'warning');
    return;
  }
  let password = '';
  try {
    password = await window.PoorijaDialogs.prompt(
      t('رمز این فایل کانفیگ را تعیین کنید (گیرنده باید همان را وارد کند):', 'Set a password for this config file (the recipient must type the same one):'),
      { password: true }
    );
  } catch (_error) {
    return;
  }
  password = String(password || '');
  if (password.length < 4) {
    notify(t('رمز فایل کانفیگ حداقل ۴ نویسه باشد.', 'The config file password needs at least 4 characters.'), 'warning');
    return;
  }
  try {
    const salt = getrandom(16);
    const iv = getrandom(12);
    const key = await deriveExportKey(password, salt, CHAT_EXPORT_KDF_ITERATIONS);
    const plain = new TextEncoder().encode(JSON.stringify(payload));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    const envelope = {
      app: 'P00RIJA Cryptography',
      type: RELAY_CONFIG_TYPE + '-enc',
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: CHAT_EXPORT_KDF_ITERATIONS, salt: bytesToBase64(salt) },
      cipher: { name: 'AES-GCM', iv: bytesToBase64(iv), data: bytesToBase64(cipher) },
      exportedAt: new Date().toISOString(),
    };
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `poorija-relay-${stamp}.p00rijaconf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    notify(t('کانفیگ اتصال رمزنگاری و ذخیره شد.', 'Connection config encrypted and saved.'), 'success');
  } catch (error) {
    console.error('Relay config export failed:', error);
    notify(t('خروجی کانفیگ ناموفق بود.', 'Config export failed.'), 'error');
  }
}
async function importRelayConfigFile(file) {
  let envelope;
  try {
    envelope = JSON.parse(await file.text());
  } catch (_error) {
    notify(t('فایل کانفیگ معتبر نیست.', 'That is not a valid config file.'), 'error');
    return;
  }
  if (envelope?.type !== RELAY_CONFIG_TYPE + '-enc' || !envelope.cipher?.data) {
    notify(t('فایل کانفیگ معتبر نیست.', 'That is not a valid config file.'), 'error');
    return;
  }
  let password = '';
  try {
    password = await window.PoorijaDialogs.prompt(
      t('رمز فایل کانفیگ:', 'Config file password:'),
      { password: true }
    );
  } catch (_error) {
    return;
  }
  let payload;
  try {
    const salt = base64ToBytes(String(envelope.kdf?.salt || ''));
    const iv = base64ToBytes(String(envelope.cipher.iv || ''));
    const key = await deriveExportKey(String(password || ''), salt, Number(envelope.kdf?.iterations) || CHAT_EXPORT_KDF_ITERATIONS);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      base64ToBytes(String(envelope.cipher.data))
    );
    payload = JSON.parse(new TextDecoder().decode(plain));
  } catch (_error) {
    notify(t('رمز اشتباه است یا فایل خراب شده.', 'Wrong password, or the file is corrupted.'), 'error');
    return;
  }
  if (payload?.type !== RELAY_CONFIG_TYPE || !isUsableRelayOrigin(payload.serverUrl)) {
    notify(t('فایل کانفیگ معتبر نیست.', 'That is not a valid config file.'), 'error');
    return;
  }
  /* Trust, then verify: dial the health endpoint before anything is saved, so
   * a mistyped password producing a plausible-looking file still cannot point
   * the app at a dead server. */
  const probe = await probeRelayOrigin(payload.serverUrl).catch(() => null);
  if (!probe) {
    notify(t('سرور داخل فایل پاسخ نداد؛ چیزی ذخیره نشد.', 'The server in the file did not answer; nothing was saved.'), 'error');
    return;
  }
  chatState.profile.serverUrl = probe.origin;
  chatState.profile.presenceUrl = String(payload.presenceUrl || probe.health?.presenceUrl || '');
  chatState.profile.peerOrigin = String(payload.peerOrigin || probe.health?.peerOrigin || probe.origin);
  chatState.profile.turnUrl = String(payload.turnUrl || chatState.profile.turnUrl || '');
  chatState.profile.turnUsername = String(payload.turnUsername || chatState.profile.turnUsername || '');
  chatState.profile.turnCredential = String(payload.turnCredential || chatState.profile.turnCredential || '');
  chatState.profile.turnOrigin = importedTurnOrigin(
    chatState.profile.turnUrl, probe.turnConfig, probe.origin);
  saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  notify(t(`کانفیگ اعمال شد: ${probe.origin}`, `Config applied: ${probe.origin}`), 'success');
  applyChatEnabled(true, { silent: true });
}
/* Small CSPRNG helper for the export salts/IVs — crypto.subtle needs raw
 * bytes and the page already guarantees a secure context here. */
function getrandom(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}
/* ===================== پروفایل همراه (مهاجرت هویت) ===================== */
/* The whole chat identity in one password-encrypted file: the RSA keypair
 * (the fingerprint every contact trusts), the prekeys, the stable peer id,
 * the profile, the contacts and the group memberships. Importing it on
 * another device — native or PWA, either direction — makes that device BE
 * you: same fingerprint, same pinned trust, same groups. Conversation text
 * itself is not in here; the existing chat archive export covers history.
 * The file is always encrypted: whoever holds it and the password IS you. */
const PORTABLE_PROFILE_TYPE = 'poorija-portable-profile';
/* The fields of an identity record that make it this account, v3 or v4,
   copied by name so nothing that is not part of it rides along. */
function portableIdentityFields(identity) {
  const out = {
    publicKeyData: String(identity?.publicKeyData || ''),
    fingerprint: String(identity?.fingerprint || ''),
    createdAt: String(identity?.createdAt || ''),
  };
  if (identity?.v === 4) {
    Object.assign(out, {
      v: 4,
      fp: String(identity.fp || identity.fingerprint || ''),
      sk: String(identity.sk || ''),
      ak: String(identity.ak || ''),
      akSig: String(identity.akSig || ''),
      signPrivate: String(identity.signPrivate || ''),
      agreePrivate: String(identity.agreePrivate || ''),
      migratedAt: String(identity.migratedAt || ''),
      privateKeyData: '',
    });
    if (identity.legacy?.privateKeyData) out.legacy = { ...identity.legacy };
    if (identity.continuation?.statement) out.continuation = identity.continuation;
  } else {
    out.privateKeyData = String(identity?.privateKeyData || '');
  }
  return out;
}
function buildPortableProfilePayload() {
  if (!chatState.identity?.publicKeyData || !identityHasPrivate(chatState.identity)) return null;
  /* Only a usable, currently-configured relay travels with the profile — a
   * poisoned or dead address in the source device must not infect the target. */
  const usableOrigin = isUsableRelayOrigin(chatState.profile.serverUrl) ? chatServerOrigin() : '';
  const sameOrigin = (value) => {
    if (!value || !usableOrigin) return '';
    try { return new URL(value).origin === new URL(usableOrigin).origin ? value : ''; } catch (_error) { return ''; }
  };
  const spaces = loadEncrypted(CHAT_SPACES_STORAGE_KEY, null);
  return {
    app: 'P00RIJA Cryptography',
    type: PORTABLE_PROFILE_TYPE,
    version: 1,
    /* The whole identity record: a v4 account carries both its keys, its
       previous RSA key (for its ninety days) and its continuation, and the
       device it goes to must hold all of them to be the same account. */
    identity: portableIdentityFields(chatState.identity),
    stablePeerId: chatState.profile.stablePeerId || '',
    profile: {
      name: chatState.profile.name || '',
      avatarData: chatState.profile.avatarData || '',
      mood: chatState.profile.mood || '',
      autoConnect: Boolean(chatState.profile.autoConnect),
      chatEnabled: Boolean(chatState.profile.chatEnabled) && Boolean(usableOrigin),
      serverUrl: usableOrigin,
      presenceUrl: sameOrigin(chatState.profile.presenceUrl),
      peerOrigin: sameOrigin(chatState.profile.peerOrigin),
      turnUrl: chatState.profile.turnUrl || '',
      turnUsername: chatState.profile.turnUsername || '',
      turnCredential: chatState.profile.turnCredential || '',
    },
    contacts: loadEncrypted(CHAT_CONTACTS_STORAGE_KEY, []),
    spaces: spaces && typeof spaces === 'object' ? spaces : { groups: [], channels: [] },
    prekeys: loadPrekeys(),
    /* Which device is the account's primary, as it signed it: the new device
       knows it from its first moment, and cannot be told otherwise. */
    roster: typeof currentRoster === 'function' ? currentRoster() : null,
  };
}
async function exportPortableProfileFile() {
  const payload = buildPortableProfilePayload();
  if (!payload) {
    notify(t('هویت چت هنوز ساخته نشده است.', 'The chat identity has not been created yet.'), 'warning');
    return;
  }
  let password = '';
  try {
    password = await window.PoorijaDialogs.prompt(
      t('رمز فایل پروفایل همراه را تعیین کنید (حداقل ۶ نویسه — هر کس فایل و رمز را داشته باشد «شما»ست):', 'Set the portable profile password (min 6 characters — whoever holds the file and the password IS you):'),
      { password: true }
    );
  } catch (_error) {
    return;
  }
  password = String(password || '');
  if (password.length < 6) {
    notify(t('رمز پروفایل همراه حداقل ۶ نویسه باشد.', 'The portable profile password needs at least 6 characters.'), 'warning');
    return;
  }
  try {
    const salt = getrandom(16);
    const iv = getrandom(12);
    const key = await deriveExportKey(password, salt, CHAT_EXPORT_KDF_ITERATIONS);
    const plain = new TextEncoder().encode(JSON.stringify(payload));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    const envelope = {
      app: 'P00RIJA Cryptography',
      type: PORTABLE_PROFILE_TYPE + '-enc',
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: CHAT_EXPORT_KDF_ITERATIONS, salt: bytesToBase64(salt) },
      cipher: { name: 'AES-GCM', iv: bytesToBase64(iv), data: bytesToBase64(cipher) },
      fingerprintHint: payload.identity.fingerprint.slice(0, 12),
      exportedAt: new Date().toISOString(),
    };
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `poorija-profile-${stamp}.p00rijaconf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    notify(t('پروفایل همراه رمزنگاری و ذخیره شد.', 'Portable profile encrypted and saved.'), 'success');
  } catch (error) {
    console.error('Portable profile export failed:', error);
    notify(t('خروجی پروفایل همراه ناموفق بود.', 'Portable profile export failed.'), 'error');
  }
}
async function importPortableProfileFile(file) {
  let envelope;
  try {
    envelope = JSON.parse(await file.text());
  } catch (_error) {
    notify(t('فایل پروفایل معتبر نیست.', 'That is not a valid profile file.'), 'error');
    return;
  }
  if (envelope?.type !== PORTABLE_PROFILE_TYPE + '-enc' || !envelope.cipher?.data) {
    notify(t('فایل پروفایل معتبر نیست.', 'That is not a valid profile file.'), 'error');
    return;
  }
  let password = '';
  try {
    password = await window.PoorijaDialogs.prompt(
      t('رمز فایل پروفایل همراه:', 'Portable profile password:'),
      { password: true }
    );
  } catch (_error) {
    return;
  }
  let payload;
  try {
    const salt = base64ToBytes(String(envelope.kdf?.salt || ''));
    const iv = base64ToBytes(String(envelope.cipher.iv || ''));
    const key = await deriveExportKey(String(password || ''), salt, Number(envelope.kdf?.iterations) || CHAT_EXPORT_KDF_ITERATIONS);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      base64ToBytes(String(envelope.cipher.data))
    );
    payload = JSON.parse(new TextDecoder().decode(plain));
  } catch (_error) {
    notify(t('رمز اشتباه است یا فایل خراب شده.', 'Wrong password, or the file is corrupted.'), 'error');
    return;
  }
  if (payload?.type !== PORTABLE_PROFILE_TYPE || !payload.identity?.publicKeyData || !identityHasPrivate(payload.identity)) {
    notify(t('فایل پروفایل معتبر نیست.', 'That is not a valid profile file.'), 'error');
    return;
  }
  await applyPortableProfilePayload(payload);
}
/* The identity a portable profile carries, made this device's own — from the
   password-protected file above, or handed over by another device of the
   account when the two are linked with a code (59-device-link.js), which has
   asked its own questions first (`confirmed`). */
async function applyPortableProfilePayload(payload, { confirmed = false } = {}) {
  if (payload?.type !== PORTABLE_PROFILE_TYPE || !payload.identity?.publicKeyData || !identityHasPrivate(payload.identity)) return false;
  const replacing = Boolean(chatState.identity?.fingerprint);
  if (!confirmed) {
  const confirmText = replacing
    ? t('این کار هویت چت امنِ فعلی این دستگاه را با هویت داخل فایل جایگزین می‌کند. ادامه می‌دهید؟', 'This replaces this device\'s current secure-chat identity with the one inside the file. Continue?')
    : t('هویت داخل فایل روی این دستگاه فعال شود؟', 'Activate the identity inside the file on this device?');
  let choice = '';
  try {
    choice = await window.PoorijaDialogs.choose(confirmText, [
      { value: 'yes', label: replacing ? t('جایگزین کن', 'Replace') : t('فعال‌سازی', 'Activate') },
    ], { title: t('پروفایل همراه', 'Portable Profile') });
  } catch (_error) {
    return false;
  }
  if (choice !== 'yes') return false;
  }
  /* Write the imported identity everywhere it lives, then adopt it live. */
  const identity = {
    ...portableIdentityFields(payload.identity),
    createdAt: String(payload.identity.createdAt || new Date().toISOString()),
    /* Made on another device: this one never founds the account's roster on
       its own, and knows its primary from the roster the file carries. */
    origin: 'imported',
  };
  chatState.identity = identity;
  saveEncrypted(CHAT_IDENTITY_STORAGE_KEY, identity);
  const incomingProfile = payload.profile && typeof payload.profile === 'object' ? payload.profile : {};
  chatState.profile = {
    ...chatState.profile,
    ...incomingProfile,
    stablePeerId: String(payload.stablePeerId || chatState.profile.stablePeerId || ''),
    avatarData: String(incomingProfile.avatarData || ''),
  };
  saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  const contacts = Array.isArray(payload.contacts) ? payload.contacts : [];
  saveEncrypted(CHAT_CONTACTS_STORAGE_KEY, contacts);
  chatState.peers = contacts.map((peer) => normalizePeerRecord(peer)).filter(Boolean);
  if (payload.spaces && typeof payload.spaces === 'object') {
    chatState.spaces = {
      groups: Array.isArray(payload.spaces.groups) ? payload.spaces.groups : [],
      channels: [],
    };
    saveEncrypted(CHAT_SPACES_STORAGE_KEY, chatState.spaces);
  }
  const prekeys = Array.isArray(payload.prekeys) ? payload.prekeys : [];
  chatState.prekeys = prunePrekeys(prekeys);
  savePrekeys(chatState.prekeys);
  /* Replacing a live identity means the history and calls on this device
     belong to a DIFFERENT account now — sessions the new identity cannot
     open, threads half of which the old account's contacts still seal to
     the old key. Mixing the two in one vault reads as one conversation
     list with holes in it; the confirmation already said this replaces
     the identity, and this is what replacing means. */
  if (replacing) {
    chatState.history = {};
    chatState.calls = [];
    chatState.sessions.clear();
    localStorage.removeItem(CHAT_HISTORY_STORAGE_KEY);
    if (typeof clearHistoryArchive === 'function') clearHistoryArchive(chatStorageAddress(CHAT_HISTORY_STORAGE_KEY)).catch(() => {});
    localStorage.removeItem(CHAT_CALLS_STORAGE_KEY);
    localStorage.removeItem(CHAT_SESSION_KEYS_STORAGE_KEY);
    /* The account's device role starts over with its new identity. */
    chatState.profile.peerIdSuffix = false;
    chatState.hasLinkedDevices = false;
    chatState.profile.hasLinkedDevices = false;
  }
  chatState.deviceRoster = null;
  if (payload.roster && typeof adoptRoster === 'function') await adoptRoster(payload.roster).catch(() => false);
  chatState.p2pNoticeShown = false;
  chatState.reconnectAttempt = 0;
  renderStaticUi();
  renderPeers();
  renderActivePeer();
  notify(t(`هویت ${identity.fingerprint.slice(0, 12)}… روی این دستگاه فعال شد.`, `Identity ${identity.fingerprint.slice(0, 12)}… is now active on this device.`), 'success');
  /* The imported profile decides whether this device chats at all. */
  if (chatState.profile.chatEnabled && isUsableRelayOrigin(chatState.profile.serverUrl)) {
    applyChatEnabled(true, { silent: true });
  } else {
    chatState.profile.chatEnabled = false;
    setConnectionState(false, ['چت امن خاموش است', 'Secure chat is off']);
    renderStaticUi();
  }
  return true;
}
function restrictionText(restriction = chatState.serverRestriction) {
if (!restriction) return '';
if (restriction.type === 'kicked') {
return t('شما محدود شده‌ اید.', 'You are restricted.');
}
const base = t('شما موقتاً تعلیق شده اید.', 'You are temporarily suspended.');
const details = [restrictionLocalUntilText(restriction), restrictionRemainingText(restriction)].filter(Boolean);
return details.length ? `${base} ${details.join(' ')}` : base;
}
function restrictionStatusLabel(restriction = chatState.serverRestriction) {
if (!restriction) return '';
if (restriction.type === 'suspended') return t('تعلیق موقت', 'Temporary suspension');
if (restriction.type === 'kicked') return t('محدود شده', 'Restricted');
return t('محدودیت سرور', 'Server restriction');
}
function notifyRestrictionOnce(message = restrictionText()) {
const text = String(message || restrictionText() || '').trim();
if (!text) return false;
const now = Date.now();
const active = chatState.serverRestriction;
const key = active
? `${active.type || 'restriction'}:${restrictionUntilMs(active) || ''}:${active.permanent ? 'permanent' : 'temporary'}`
: text;
if (chatState.lastRestrictionNoticeKey === key && now - Number(chatState.lastRestrictionNoticeAt || 0) < 5000) {
return false;
}
chatState.lastRestrictionNoticeKey = key;
chatState.lastRestrictionNoticeText = text;
chatState.lastRestrictionNoticeAt = now;
notify(text, 'warning');
return true;
}
function restrictionUntilMs(restriction = chatState.serverRestriction) {
if (!restriction?.until) return 0;
if (typeof restriction.until === 'number') return Number.isFinite(restriction.until) ? restriction.until : 0;
const parsed = Date.parse(restriction.until);
return Number.isFinite(parsed) ? parsed : 0;
}
function restrictionLocalUntilText(restriction = chatState.serverRestriction) {
if (!restriction?.until || restriction.permanent) return '';
const untilMs = restrictionUntilMs(restriction);
if (!Number.isFinite(untilMs) || untilMs <= 0) return '';
const locale = language() === 'fa' ? 'fa-IR' : undefined;
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
let formatted = '';
try {
formatted = new Intl.DateTimeFormat(locale, {
dateStyle: 'medium',
timeStyle: 'short',
timeZone: timezone || undefined,
}).format(new Date(untilMs));
} catch (_) {
formatted = new Date(untilMs).toLocaleString(locale);
}
const suffix = timezone ? ` (${timezone})` : '';
return t(`پایان به وقت شما: ${formatted}${suffix}`, `Ends in your local time: ${formatted}${suffix}`);
}
function restrictionRemainingText(restriction = chatState.serverRestriction) {
if (chatState.profile.showSuspensionCountdown === false) return '';
if (!restriction?.until || restriction.permanent) return '';
const remainingMs = restrictionUntilMs(restriction) - Date.now();
if (!Number.isFinite(remainingMs) || remainingMs <= 0) return t('(زمان تعلیق تمام شده است.)', '(Suspension time has ended.)');
const totalSeconds = Math.ceil(remainingMs / 1000);
const days = Math.floor(totalSeconds / 86400);
const hours = Math.floor((totalSeconds % 86400) / 3600);
const minutes = Math.floor((totalSeconds % 3600) / 60);
const seconds = totalSeconds % 60;
const clock = days > 0
? `${days}d ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
return t(`زمان باقی‌مانده: ${clock}`, `Remaining: ${clock}`);
}
function clearRestrictionTimers() {
if (chatState.serverRestrictionCountdownTimer) {
clearInterval(chatState.serverRestrictionCountdownTimer);
chatState.serverRestrictionCountdownTimer = null;
}
if (chatState.serverRestrictionProbeTimer) {
clearInterval(chatState.serverRestrictionProbeTimer);
chatState.serverRestrictionProbeTimer = null;
}
}
function renderRestrictionStatus() {
if (!chatState.serverRestriction) return;
const label = restrictionStatusLabel(chatState.serverRestriction);
const detail = restrictionText(chatState.serverRestriction);
setConnectionState(false, label);

// Force status dot to orange for temporary suspension and red for kicked users.
const dot = document.getElementById('chatConnectionDot');
if (dot) {
dot.classList.remove('online');
const suspended = chatState.serverRestriction?.type === 'suspended';
dot.style.background = suspended ? '#f59e0b' : '#ef4444';
dot.style.boxShadow = suspended
? '0 0 0 6px rgba(245, 158, 11, 0.16)'
: '0 0 0 6px rgba(239, 68, 68, 0.14)';
}

const restrictionBanner = document.getElementById('chatRestrictionBanner');
if (restrictionBanner) {
restrictionBanner.textContent = detail;
restrictionBanner.classList.remove('hidden');
}
}
async function probeServerRestrictionLifted({ silent = true, reconnect = true } = {}) {
const restriction = chatState.serverRestriction;
if (!restriction) return false;
try {
const response = await fetch(`${chatServerOrigin()}/chat-health?_t=${Date.now()}`, {
cache: 'no-store',
headers: restrictionHeaders(),
});
if (response.status === 403) {
await restrictedResponseToState(response, { notifyUser: false, restartProbe: false });
return false;
}
if (!response.ok) return false;
setServerRestriction(null);
chatState.shouldReconnect = true;
if (!silent) notify(t('محدودیت سرور برداشته شد. اتصال دوباره برقرار می‌شود.', 'Server restriction was lifted. Reconnecting.'), 'success');
if (reconnect) setTimeout(() => connectChatTransport().catch(console.error), 500);
return true;
} catch (error) {
console.warn('Restriction lift probe failed:', error);
return false;
}
}
function startRestrictionWatchers(restriction) {
clearRestrictionTimers();
renderRestrictionStatus();
chatState.serverRestrictionCountdownTimer = setInterval(() => {
if (!chatState.serverRestriction) {
clearRestrictionTimers();
return;
}
if (!hasActiveServerRestriction()) {
setServerRestriction(null);
if (chatState.profile.autoConnect) connectChatTransport().catch(console.error);
return;
}
renderRestrictionStatus();
}, 1000);
const probeMs = restriction?.permanent ? 15000 : 10000;
chatState.serverRestrictionProbeTimer = setInterval(() => {
probeServerRestrictionLifted({ silent: true }).catch(console.error);
}, probeMs);
}
function hasActiveServerRestriction() {
const restriction = chatState.serverRestriction;
if (!restriction) return false;
const untilMs = restrictionUntilMs(restriction);
if (!restriction.permanent && restriction.until && (!untilMs || Date.now() > untilMs)) {
setServerRestriction(null);
return false;
}
return true;
}
let _serverRestrictionTimer = null;
function setServerRestriction(restriction = null) {
if (_serverRestrictionTimer) {
clearTimeout(_serverRestrictionTimer);
_serverRestrictionTimer = null;
}
chatState.serverRestriction = restriction;
if (restriction) {
if (!restriction.permanent && restriction.until) {
const remaining = restrictionUntilMs(restriction) - Date.now();
if (remaining > 0) {
_serverRestrictionTimer = setTimeout(() => {
setServerRestriction(null);
if (chatState.profile.autoConnect) connectChatTransport();
}, remaining + 1000);
} else {
chatState.serverRestriction = null;
if (chatState.profile.autoConnect) setTimeout(connectChatTransport, 1000);
return;
}
}
chatState.shouldReconnect = false;
clearReconnectTimer();
startRestrictionWatchers(restriction);
} else if (!chatState.connected) {
clearRestrictionTimers();
setConnectionState(false, ['آفلاین', 'Offline']);
} else {
clearRestrictionTimers();
}
renderStaticUi();
renderPeers();
renderActivePeer();
}
function isStaticDevAppOrigin(origin = chatServerOrigin()) {
try {
const candidate = new URL(origin, window.location.origin);
const appOrigin = new URL(window.location.origin);
const devPorts = new Set(['3000', '4173', '4174', '5173', '5174', '8080']);
return candidate.origin === appOrigin.origin
&& devPorts.has(candidate.port || appOrigin.port || '')
&& !chatState.profile.presenceUrl
&& !chatState.profile.peerOrigin;
} catch (_error) {
return false;
}
}
function restrictionHeaders() {
const headers = {
'X-P00RIJA-Fingerprint': chatState.identity?.fingerprint || '',
'X-P00RIJA-Peer-Id': chatState.peerId || chatState.profile.stablePeerId || '',
'X-P00RIJA-Client-Id': chatState.clientId || '',
'X-P00RIJA-Username': chatState.profile.name || '',
};
const encoded = {};
Object.entries(headers).forEach(([key, val]) => {
try {
// Use a safe ASCII-only encoding for headers to avoid browser blocks
encoded[key] = btoa(unescape(encodeURIComponent(String(val))));
} catch (e) {
encoded[key] = '';
}
});
return encoded;
}
async function restrictedResponseToState(response, { notifyUser = true, restartProbe = true } = {}) {
if (!response || response.status !== 403) return false;
const data = await response.json().catch(() => ({}));
if (!data?.restricted) return false;
setServerRestriction({
type: data.restrictionType || 'restricted',
message: data.message || t('اتصال شما با این سرور محدود شده است، لطفاً با ادمین تماس بگیرید.', 'Your connection to this server is restricted. Contact the admin.'),
until: data.until || null,
permanent: Boolean(data.permanent),
});
if (!restartProbe && chatState.serverRestriction) renderRestrictionStatus();
if (notifyUser) notifyRestrictionOnce();
return true;
}
function wsUrl() {
const appendIdentityParams = (rawUrl) => {
try {
const url = new URL(rawUrl, window.location.origin);
const identity = chatState.identity || {};
if (identity.fingerprint) url.searchParams.set('fingerprint', identity.fingerprint);
const peerId = chatState.peerId || chatState.pendingPeerId || chatState.profile.stablePeerId || '';
if (peerId) url.searchParams.set('peerId', peerId);
if (chatState.clientId) url.searchParams.set('clientId', chatState.clientId);
if (chatState.profile.name) url.searchParams.set('username', chatState.profile.name);
return url.toString();
} catch (_error) {
return rawUrl;
}
};
const origin = new URL(chatServerOrigin());
const protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
/* A cached presence endpoint is honored only while it belongs to the server
 * the user actually has configured. An endpoint saved under an older setup
 * must never outlive the address in the box — this exact mismatch is what let
 * a build show "connected" while its own server box pointed at a dead local
 * address. */
if (chatState.profile.presenceUrl) {
try {
if (new URL(chatState.profile.presenceUrl).origin === origin.origin) {
return appendIdentityParams(String(chatState.profile.presenceUrl));
}
} catch (_error) {
/* malformed cache — fall through and derive */
}
}
return appendIdentityParams(`${protocol}//${origin.host}/chat-signal`);
}
function peerTransportOrigin() {
const expected = chatServerOrigin();
const configured = String(chatState.profile.peerOrigin || '').trim();
if (configured) {
try {
const origin = new URL(configured, window.location.origin).origin;
/* Same rule as the presence endpoint: a cached peer origin from another
   setup never speaks for the server currently in the box. */
if (origin === new URL(expected).origin) return origin;
} catch (_error) {
/* noop */
}
}
return expected;
}
function normalizeIceServerUrls(value = '') {
if (Array.isArray(value)) {
return value.map((entry) => String(entry || '').trim()).filter(Boolean);
}
return String(value || '')
.split(/[,\n\r]+/)
.map((entry) => entry.trim())
.filter(Boolean);
}
function formatIceServerUrlsForInput(value = '') {
return normalizeIceServerUrls(value).join(',');
}
/* Public STUN servers are third parties, and a STUN binding request tells them
   this device's public address and that a call is starting right now. Google's
   and Twilio's used to be in this list unconditionally — on every call, even
   for someone running their own relay and TURN precisely so that nothing else
   would see their traffic.

   The list is now built the other way round: your own TURN first, and the
   public servers only as the fallback for someone who has not configured one,
   because without any STUN a call across two NATs simply will not connect. The
   toggle in Connection settings forces it either way. */
const PUBLIC_STUN_SERVERS = [
{ urls: 'stun:stun.l.google.com:19302' },
{ urls: 'stun:global.stun.twilio.com:3478' },
];
function shouldUsePublicStun(turnUrlCount) {
const preference = chatState.profile.publicStun;
if (preference === true || preference === false) return preference;
return turnUrlCount === 0;
}
function peerOptions() {
const origin = new URL(peerTransportOrigin());
const iceServers = [];
const configuredUrls = normalizeIceServerUrls(chatState.profile.turnUrl);
/* A turn: or turns: entry without BOTH a username and a credential does not
   merely fail to relay — Chrome refuses to construct the RTCPeerConnection at
   all, so the peer object never comes up and nothing connects, P2P calls and
   file transfers included. The relay hands out a TURN URL with an empty
   password whenever CHAT_TURN_CREDENTIAL is unset, which is easy to do, so the
   incomplete entry is dropped here rather than passed on. Any stun: URLs in
   the same list need no credentials and are kept. */
const turnUsername = chatState.profile.turnUsername || '';
const turnCredential = chatState.profile.turnCredential || '';
const stunUrls = configuredUrls.filter((url) => /^stuns?:/i.test(url));
const turnUrls = configuredUrls.filter((url) => /^turns?:/i.test(url));
const turnUsable = turnUrls.length > 0 && Boolean(turnUsername) && Boolean(turnCredential);
if (turnUsable) {
iceServers.push({ urls: turnUrls, username: turnUsername, credential: turnCredential });
} else if (turnUrls.length) {
console.warn('[Chat] the TURN server was ignored: it needs both a username and a credential.');
}
if (stunUrls.length) iceServers.push({ urls: stunUrls });
if (shouldUsePublicStun(turnUsable ? turnUrls.length : 0)) {
iceServers.push(...PUBLIC_STUN_SERVERS);
}
return {
host: origin.hostname,
port: origin.port || (origin.protocol === 'https:' ? '443' : '80'),
path: '/peerjs',
secure: origin.protocol === 'https:',
debug: 1,
config: {
iceServers,
/* Everything below was left at the browser default until now, which for a
   call means the slowest of the standard paths.

   max-bundle puts audio, video and data on ONE transport instead of one per
   media section. That is one ICE negotiation rather than three, one set of
   candidates to gather and one hole to punch — faster to connect, and far
   likelier to connect at all through a restrictive NAT, because the firewall
   only has to permit a single flow. The fallback when a peer cannot bundle is
   part of the spec, so an old client still connects.

   rtcpMuxPolicy require goes with it: RTP and RTCP share the one port rather
   than asking for a second. Every engine this app runs on has muxed for years;
   what the default buys is compatibility with endpoints that are not in play
   here, at the cost of another candidate to gather.

   iceCandidatePoolSize starts gathering before there is anything to offer, so
   the candidates are ready when the call is placed instead of being collected
   while the other person's phone is already ringing. Two is the usual figure —
   it covers the host and reflexive candidates without holding TURN
   allocations open for calls that never happen. */
bundlePolicy: 'max-bundle',
rtcpMuxPolicy: 'require',
iceCandidatePoolSize: 2,
/* Behind the native proxy (53-native-proxy.js) nothing may take a direct
   UDP path the proxy cannot carry — relay candidates only, and none at all
   when there is no TURN: a connection that fails is the price, a leaked
   address is not. */
...(chatState.nativeProxyActive ? { iceTransportPolicy: 'relay' } : {}),
},
};
}
function isPrivateIpv4(hostname) {
const match = String(hostname || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
if (!match) return false;
const [first, second] = [Number(match[1]), Number(match[2])];
return first === 10
|| (first === 172 && second >= 16 && second <= 31)
|| (first === 192 && second === 168);
}
async function fetchRelayJson(url, timeoutMs = 2500) {
const controller = new AbortController();
const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
const isHttpsApp = window.location.protocol === 'https:';
const targetUrl = new URL(url);

// Browsers block HTTP from HTTPS unless the target is a local IP.
if (isHttpsApp && targetUrl.protocol === 'http:' && !isLocalRelayHostname(targetUrl.hostname) && !isPrivateIpv4(targetUrl.hostname)) {
console.log(`[Fetch] Skipping insecure HTTP request from HTTPS origin to avoid block: ${url}`);
return { ok: false, status: 0, statusText: 'Blocked (Mixed Content)' };
}

console.log(`[Fetch] Requesting: ${url}`);
try {
const response = await fetch(url, {
mode: 'cors',
cache: 'no-store',
headers: restrictionHeaders(),
signal: controller.signal,
});
console.log(`[Fetch] Response from ${url}: ${response.status} ${response.statusText}`);
return response;
} catch (error) {
if (error.name === 'AbortError') {
console.log(`[Fetch] Timeout (${timeoutMs}ms) for ${url}`);
} else {
console.log(`[Fetch] Error for ${url}:`, error.message || error);
}
return { ok: false, status: 0, statusText: error.name || 'Error' };
} finally {
clearTimeout(timeout);
}
}
/* The missing half of the relay probe.
 *
 * probeRelayOrigin() has always fallen back to this when its own fetch throws,
 * but the function was never written: every failed probe raised
 * "probeRelayOriginNatively is not defined" instead of returning null, and the
 * discovery loop died on the first candidate that was not listening — which is
 * most of them, since it walks a list of guesses.
 *
 * In the native shell the fallback is real work, not just a null: the page is
 * served from tauri://localhost, so a plain-http relay on the LAN is mixed
 * content and the webview refuses the request before it leaves the process.
 * Rust is not bound by the page's origin, so desktop_probe_relay_origin can
 * reach it. In a browser there is nothing to fall back to, and null correctly
 * means "this origin is not a relay we can use".
 */
async function probeRelayOriginNatively(origin) {
const desktop = window.PoorijaDesktop;
if (!desktop?.available) return null;
try {
const result = await desktop.probeRelayOrigin(origin);
if (!result?.origin || !result?.health) return null;
console.log(`[Discovery] Native probe found a relay at ${result.origin}`);
return {
origin: result.origin,
health: result.health,
turnConfig: result.turnConfig || null
};
} catch (error) {
console.log(`[Discovery] Native probe failed for ${origin}:`, error?.message || error);
return null;
}
}
/* One probe per relay at a time, and its answer reused for a few seconds. Saving an
   address, pressing Connect and the unlock sequence each asked for the same three
   documents, one after the other, so a first connect on a phone waited for two or
   three identical probes in a row. */
const relayProbeInFlight = new Map();
const relayProbeRecent = new Map();
const RELAY_PROBE_REUSE_MS = 5000;
function probeRelayOrigin(origin) {
const key = normalizeRelayOrigin(origin);
const recent = relayProbeRecent.get(key);
if (recent && Date.now() - recent.at < RELAY_PROBE_REUSE_MS) return Promise.resolve(recent.result);
if (relayProbeInFlight.has(key)) return relayProbeInFlight.get(key);
const running = probeRelayOriginOnce(origin).then((result) => {
if (result) relayProbeRecent.set(key, { at: Date.now(), result });
return result;
}).finally(() => relayProbeInFlight.delete(key));
relayProbeInFlight.set(key, running);
return running;
}
async function probeRelayOriginOnce(origin) {
const normalizedOrigin = normalizeRelayOrigin(origin);
console.log(`[Discovery] Probing: ${normalizedOrigin}`);
try {
const healthUrl = new URL('/chat-health', normalizedOrigin);
/* The three documents are asked for together, not one after the other: on a
   mobile link each round trip is hundreds of milliseconds and a timeout was 4 s,
   so the serial chain alone could cost twelve seconds before the socket opened. */
const turnEarly = fetchRelayJson(new URL('/turn-config', normalizedOrigin), 4000).catch((error) => ({ ok: false, status: 0, error }));
const identityEarly = fetchRelayJson(new URL('/relay-identity', normalizedOrigin), 4000).catch((error) => ({ ok: false, status: 0, error }));
const healthResponse = await fetchRelayJson(healthUrl, 4000);
if (!healthResponse.ok && healthResponse.status === 0) return null; // Blocked or failed
if (await restrictedResponseToState(healthResponse)) {
console.warn(`[Discovery] Access restricted for ${normalizedOrigin}`);
return null;
}
if (!healthResponse.ok) {
console.log(`[Discovery] Health check failed for ${normalizedOrigin} (Status: ${healthResponse.status})`);
return null;
}
const health = await healthResponse.json();
if (!health?.ok || !String(health.service || '').includes('poorija-chat-signal')) {
console.log(`[Discovery] Invalid service at ${normalizedOrigin}`);
return null;
}
console.log(`[Discovery] Found Poorija Relay at ${normalizedOrigin}`);
let turnConfig = null;
try {
const turnResponse = await turnEarly;
if (turnResponse.error) throw turnResponse.error;
if (turnResponse.ok) {
turnConfig = await turnResponse.json();
console.log(`[Discovery] TURN configuration loaded from ${normalizedOrigin}`);
} else {
console.log(`[Discovery] TURN config endpoint failed for ${normalizedOrigin} (Status: ${turnResponse.status})`);
}
} catch (error) {
console.log(`[Discovery] TURN config fetch failed for ${normalizedOrigin}:`, error.message);
const nativeResult = await probeRelayOriginNatively(normalizedOrigin);
if (nativeResult?.turnConfig) return nativeResult;
}
/* Asked for separately from the health check although the health check
   already carries the id, because the id alone cannot be verified -- the
   key it is the hash of is what makes it checkable, and only this endpoint
   has the key. A relay that predates this answers 404 and the probe
   carries on without one: an older relay is not a broken relay. */
let relayIdentity = null;
try {
const identityResponse = await identityEarly;
if (identityResponse.ok) {
relayIdentity = await verifiedRelayIdentity(await identityResponse.json(), health);
}
} catch (error) {
console.log(`[Discovery] Relay identity unavailable at ${normalizedOrigin}:`, error.message);
}
return { origin: normalizedOrigin, health, turnConfig, relayIdentity };
} catch (error) {
console.log(`[Discovery] Probe failed for ${normalizedOrigin}:`, error.message);
return probeRelayOriginNatively(normalizedOrigin);
}
}
/* Whether a relay address is on this machine or this network. Only those may
   be spoken to in plain HTTP: anything else carries the relay's traffic —
   TURN credentials, presence, the sealed envelopes' metadata — across the
   internet, where plain HTTP hides none of it. */
function isLocalRelayOrigin(origin) {
try {
const host = new URL(origin).hostname;
return isLocalRelayHostname(host) || isPrivateIpv4(host);
} catch (_error) {
return false;
}
}
function isPlaintextPublicRelay(origin) {
return /^http:\/\//i.test(String(origin || '')) && !isLocalRelayOrigin(origin);
}
/* The addresses discovery tries, best first.
 *
 * The scheme comes from the relay's address, never from the page's. It used to
 * be the page's: in a browser that is https and right, but the native shells
 * load the app from their own origin — tauri:// on macOS and iOS, which turned
 * every candidate into the shell's own origin and so into 127.0.0.1, and
 * http:// on Android and Windows, which turned an https relay into its plain
 * port: «کشف محلی» on Android set http://<relay>:11220 and the chat then ran
 * unencrypted across the internet. Now an internet relay is only ever tried
 * over https (its own port, 1122, 443), and plain http is tried only on this
 * machine and the local network. */
function localDiscoveryCandidates(fullScan = false) {
const origins = [];
const fallbackOrigin = defaultRelayFallbackOrigin();
const seedInputs = [
chatState.profile.serverUrl,
...relayHintOrigins(),
fallbackOrigin,
window.location.origin,
];
const pushOrigin = (host, port, protocol) => {
if (!host || !protocol) return;
const defaultPort = (protocol === 'https:' && port === '443') || (protocol === 'http:' && port === '80');
let origin;
try {
origin = new URL(`${protocol}//${host}${port && !defaultPort ? `:${port}` : ''}`).origin;
} catch (_error) {
return;
}
if (!origins.includes(origin)) origins.push(origin);
};
const expandSeed = (rawSeed) => {
if (isInternalShellOrigin(String(rawSeed || ''))) return;
const normalized = normalizeRelayOrigin(rawSeed, fallbackOrigin);
let seedOrigin;
try {
seedOrigin = new URL(normalized);
} catch (_error) {
return;
}
const hostname = seedOrigin.hostname;
const isLocal = isLocalRelayHostname(hostname) || isPrivateIpv4(hostname);
if (!isLocal) {
const ports = Array.from(new Set([
seedOrigin.protocol === 'https:' ? seedOrigin.port : '',
'1122',
'443',
].filter(Boolean)));
ports.forEach((port) => pushOrigin(hostname, port, 'https:'));
return;
}
const protocols = seedOrigin.protocol === 'https:' ? ['https:', 'http:'] : ['http:', 'https:'];
const ports = Array.from(new Set([seedOrigin.port, '11220', '1122', '80', '443'])).filter(Boolean);
protocols.forEach((protocol) => {
ports.forEach((port) => {
if (protocol === 'https:' && port === '80') return;
pushOrigin(hostname, port, protocol);
});
});
['127.0.0.1', 'localhost'].forEach((host) => {
protocols.forEach((protocol) => {
ports.forEach((port) => {
if (protocol === 'https:' && port === '80') return;
pushOrigin(host, port, protocol);
});
});
});
};
seedInputs.filter(Boolean).forEach(expandSeed);
return origins;
}
/* Probes every candidate at once, a few at a time, and returns the first that
   answers in the order the candidates were given — so a preferred address
   still wins over a later one, but a relay whose TLS is filtered (the
   handshake completes and then nothing comes back) costs one timeout rather
   than one timeout per guess. */
async function firstAnsweringRelay(candidates, concurrency = 6) {
const results = new Array(candidates.length);
let next = 0;
let settledUpTo = 0;
let done = false;
let resolveWinner;
const winner = new Promise((resolve) => { resolveWinner = (value) => { done = true; resolve(value); }; });
const settle = () => {
while (settledUpTo < candidates.length && results[settledUpTo] !== undefined) {
if (results[settledUpTo]) { resolveWinner(results[settledUpTo]); return; }
settledUpTo += 1;
}
if (settledUpTo >= candidates.length) resolveWinner(null);
};
const worker = async () => {
while (!done && next < candidates.length) {
const index = next;
next += 1;
let result = null;
try { result = await probeRelayOrigin(candidates[index]); } catch (_error) { result = null; }
results[index] = result || null;
settle();
}
};
if (!candidates.length) return null;
for (let i = 0; i < Math.min(concurrency, candidates.length); i += 1) worker();
return winner;
}
/* After an internet relay did not answer over https: does it answer in plain
   HTTP on its relay port? Only the native shell can ask (a browser refuses
   http from an https page). A yes means the server is up and TLS to it is
   being blocked on the way — which is what a filter that lets the handshake
   through and drops what follows looks like — so the person is told that,
   rather than "nothing found", and the plain address is still not taken. */
async function plaintextOnlyRelayHost() {
if (!window.PoorijaDesktop?.available) return '';
const hosts = [];
[chatState.profile.serverUrl, ...relayHintOrigins()].forEach((value) => {
try {
const host = new URL(normalizeRelayOrigin(value)).hostname;
if (host && !isLocalRelayHostname(host) && !isPrivateIpv4(host) && !hosts.includes(host)) hosts.push(host);
} catch (_error) { /* not an address */ }
});
for (const host of hosts.slice(0, 3)) {
const found = await probeRelayOriginNatively(`http://${host}:11220`);
if (found) return host;
}
return '';
}
async function discoverLocalRelayServer({ fullScan = false, silent = false, allowOverwrite = false } = {}) {
if (hasActiveServerRestriction()) {
if (!silent) notifyRestrictionOnce();
return null;
}
/* Silent auto-discovery runs on every connect. It exists to fill a blank, and
 * must never override an address the user has configured and can reach: on a
 * machine with any relay-like service on localhost (a leftover dev relay,
 * another self-hosted install) the scan finds it and — unchecked — it used to
 * stomp the configured address with its own. The explicit «کشف محلی» button
 * stays allowed to overwrite: there the user asked for it. */
if (silent && !allowOverwrite && isUsableRelayOrigin(chatState.profile.serverUrl) && !isPlaintextPublicRelay(chatState.profile.serverUrl)) {
return null;
}
const candidates = localDiscoveryCandidates(fullScan);
const result = await firstAnsweringRelay(candidates);
if (result) {
chatState.profile.serverUrl = result.origin;
chatState.profile.presenceUrl = String(result.health?.presenceUrl || chatState.profile.presenceUrl || '');
chatState.profile.peerOrigin = String(result.health?.peerOrigin || chatState.profile.peerOrigin || result.origin);
if (result.turnConfig?.enabled) adoptRelayTurnConfig(result.turnConfig, result.origin);
applyRelayIdentity(result.origin, result.relayIdentity);
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
renderStaticUi();
if (!silent) {
notify(t(`سرور پیدا شد: ${result.origin}`, `Relay found: ${result.origin}`), 'success');
}
return result;
}
/* The configured relay may still be reachable through a door another relay
   keeps for it (js/chat/52-relay-mirrors.js) — the relay inside Iran, from
   outside, is reached that way. Proven before it is used. */
if (!silent && typeof attemptRelayFailover === 'function' && isUsableRelayOrigin(chatState.profile.serverUrl)) {
if (await attemptRelayFailover()) {
return { origin: chatServerOrigin(), viaFrontDoor: true };
}
}
if (!silent) {
const plainHost = await plaintextOnlyRelayHost();
if (plainHost) {
notify(t(`سرور ${plainHost} روشن است ولی فقط بدون رمزنگاری (HTTP) جواب می‌دهد؛ اتصال امن به آن از شبکهٔ شما مسدود است. برای امنیت، آدرس بدون رمزنگاری انتخاب نشد. از رلهٔ دیگری که در دسترس است استفاده کنید.`,
`${plainHost} is up but answers only without encryption (HTTP): a secure connection to it is blocked from your network. For your safety the unencrypted address was not chosen. Use another relay you can reach.`), 'warning');
} else {
notify(t('هیچ رله‌ای با اتصال امن پیدا نشد. اگر سرور در کشور دیگری است، ممکن است اتصال امن به آن در مسیر مسدود باشد؛ رلهٔ دیگری را امتحان کنید.',
'No relay answered over a secure connection. If the server is in another country, secure connections to it may be blocked on the way; try another relay.'), 'warning');
}
}
return null;
}
/* A relay saved under its plain-HTTP port — what «کشف محلی» used to pick on
   Android — is moved to the same server's https address the moment that
   answers. Only the same host: silently swapping someone's relay for a
   different server would change their address under them. When https does
   not answer, the plain address is kept (the person chose it, or kept it)
   but they are told once per session that the connection is unencrypted. */
async function upgradePlaintextRelay() {
const current = chatState.profile.serverUrl;
if (!isPlaintextPublicRelay(current)) return false;
let host = '';
try { host = new URL(current).hostname; } catch (_error) { return false; }
/* Every connect would otherwise wait out the https timeout again. */
if (Date.now() - (chatState.plaintextUpgradeTriedAt || 0) < 10 * 60 * 1000) return false;
chatState.plaintextUpgradeTriedAt = Date.now();
const result = await firstAnsweringRelay([`https://${host}:1122`, `https://${host}`]);
if (!result) {
if (!chatState.plaintextRelayWarned) {
chatState.plaintextRelayWarned = true;
notify(t(`اتصال به رلهٔ ${host} بدون رمزنگاری (HTTP) است: پیام‌ها همچنان سرتاسری رمز می‌شوند، ولی اطلاعات اتصال، حضور آنلاین و رمز TURN در مسیر خوانا هستند. آدرس https همین سرور از شبکهٔ شما در دسترس نیست.`,
`The connection to ${host} is unencrypted (HTTP): messages are still end-to-end encrypted, but connection details, presence and the TURN password can be read on the way. This server's https address cannot be reached from your network.`), 'warning');
}
return false;
}
chatState.profile.serverUrl = result.origin;
chatState.profile.presenceUrl = String(result.health?.presenceUrl || '');
chatState.profile.peerOrigin = String(result.health?.peerOrigin || result.origin);
if (result.turnConfig?.enabled) adoptRelayTurnConfig(result.turnConfig, result.origin);
applyRelayIdentity(result.origin, result.relayIdentity);
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
renderStaticUi();
return true;
}
/* ===================== هویت رله ===================== */
/* A relay's own name, checked rather than believed.
 *
 * Every other address in this app is self-certifying: a contact is the hash
 * of its public key, so the name carries its own proof. A relay was an origin
 * -- a hostname, a certificate, a DNS record, all of them things somebody
 * else can be made to hand over -- and there was no way to ask whether the
 * server answering today is the one that answered yesterday.
 *
 * The relay now publishes an X25519 key and is named by its hash. Two things
 * follow, and the second is the reason for the first:
 *
 *   - a change of identity at an origin somebody has used before is worth
 *     showing. It is not proof of an attack: a reinstall that lost the data
 *     directory produces exactly the same signal. It is worth a person's
 *     attention either way, which is why it is shown and not acted on.
 *   - a transit envelope has to be sealed TO a relay, and sealing to a
 *     hostname seals to whoever holds the hostname. The pin is what a seal
 *     will be built on, so it is collected now, before anything depends on
 *     it.
 *
 * The id is recomputed here rather than taken from the relay. An id the
 * server merely asserts is a label; an id the client derives from the key it
 * was given is a name the server cannot lie about — which is the only
 * property that makes any of this worth doing. */
async function relayIdFromPublicKey(publicKeyData) {
let raw;
try {
raw = Uint8Array.from(atob(String(publicKeyData || '')), (character) => character.charCodeAt(0));
} catch (_error) {
return '';
}
if (!raw.length) return '';
const digest = await crypto.subtle.digest('SHA-256', raw);
return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
/* Sixteen groups of four: the form somebody can read down a telephone, which
   is the only way two people ever compare one of these. */
function formatRelayId(id) {
return String(id || '').replace(/(.{4})(?=.)/g, '$1 ').trim();
}
/* Returns the bundle only if it is internally consistent. A relay whose id is
   not the hash of the key it published has either been tampered with or is
   broken; both mean the bundle cannot be pinned, so nothing is. */
async function verifiedRelayIdentity(bundle, health) {
const publicKey = String(bundle?.publicKey || '');
const claimed = String(bundle?.id || '');
if (!publicKey || !claimed) return null;
const derived = await relayIdFromPublicKey(publicKey);
if (!derived || derived !== claimed) {
console.warn('[Relay] The relay published an id that is not the hash of its own key; ignoring it.');
return null;
}
/* The health endpoint carries the same id, and the two are fetched
   separately. Disagreement means something is rewriting one of them. */
const fromHealth = String(health?.relayId || '');
if (fromHealth && fromHealth !== derived) {
console.warn('[Relay] Two endpoints of the same relay gave different identities; ignoring both.');
return null;
}
return {
id: derived,
publicKey,
algorithm: String(bundle?.algorithm || 'x25519'),
createdAt: String(bundle?.createdAt || ''),
};
}
function relayPinFor(origin) {
return (chatState.profile.relayPins || {})[String(origin || '')] || null;
}
/* 'new' on first sight, 'same' when it matches, 'changed' when it does not --
   and 'changed' deliberately does NOT overwrite. Silently adopting whatever
   answered most recently is the same as having no pin at all. */
function recordRelayPin(origin, identity) {
if (!identity?.id) return 'unknown';
const key = String(origin || '');
if (!key) return 'unknown';
if (!chatState.profile.relayPins || typeof chatState.profile.relayPins !== 'object') {
chatState.profile.relayPins = {};
}
const existing = chatState.profile.relayPins[key];
if (!existing?.id) {
chatState.profile.relayPins[key] = {
id: identity.id,
publicKey: identity.publicKey,
algorithm: identity.algorithm,
pinnedAt: new Date().toISOString(),
};
return 'new';
}
if (existing.id === identity.id) {
/* The key travels with the id so that a pin made by an older build, which
   stored only what it needed then, can still be sealed to later. */
if (!existing.publicKey && identity.publicKey) existing.publicKey = identity.publicKey;
return 'same';
}
return 'changed';
}
/* Replaces a pin, and only ever from a deliberate answer to the question
   below. Nothing calls this on its own. */
function acceptRelayPin(origin, identity) {
const key = String(origin || '');
if (!key || !identity?.id) return false;
if (!chatState.profile.relayPins || typeof chatState.profile.relayPins !== 'object') {
chatState.profile.relayPins = {};
}
chatState.profile.relayPins[key] = {
id: identity.id,
publicKey: identity.publicKey,
algorithm: identity.algorithm,
pinnedAt: new Date().toISOString(),
replaced: true,
};
chatState.relayPinAlert = null;
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
renderStaticUi();
return true;
}
/* Applied where a probe result is ACCEPTED, never where one is merely taken:
   scanning a range of addresses must not pin everything that answers. */
function applyRelayIdentity(origin, identity) {
const verdict = recordRelayPin(origin, identity);
if (verdict === 'changed') {
const pinned = relayPinFor(origin);
chatState.relayPinAlert = { origin: String(origin || ''), expected: pinned?.id || '', seen: identity.id, identity };
/* Loud, and repeated on every connect until it is answered. Messages stay
   end-to-end encrypted through all of this -- a relay cannot read them
   whoever it is -- so this does not stop the connection. What it stops is
   the change going unnoticed, and once transit seals envelopes to this key
   a changed pin will stop that separately. */
notify(t(
`هویت رمزنگاشتی سرور رله عوض شده است. ممکن است سرور دوباره نصب شده باشد — یا سرور دیگری باشد.`,
'The relay server\'s cryptographic identity has changed. It may have been reinstalled — or it may be a different server.'), 'warning');
promptRelayPinChange().catch(console.error);
} else if (verdict !== 'unknown') {
chatState.relayPinAlert = null;
}
return verdict;
}
async function promptRelayPinChange() {
const alertState = chatState.relayPinAlert;
if (!alertState || chatState.relayPinPromptOpen) return;
chatState.relayPinPromptOpen = true;
try {
const question = t(
`سرور رله ${alertState.origin} با هویت دیگری پاسخ می‌دهد.\n\nهویت پین‌شده:\n${formatRelayId(alertState.expected)}\n\nهویت فعلی:\n${formatRelayId(alertState.seen)}\n\nاگر خودتان سرور را دوباره نصب کرده‌اید، این طبیعی است. در غیر این صورت پیش از پذیرفتن، اثر انگشت را از راه دیگری با مدیر سرور بررسی کنید.\n\nهویت جدید پذیرفته شود؟`,
`The relay at ${alertState.origin} is answering with a different identity.\n\nPinned:\n${formatRelayId(alertState.expected)}\n\nNow:\n${formatRelayId(alertState.seen)}\n\nIf you reinstalled the server yourself, this is expected. Otherwise check the fingerprint with whoever runs it, by some other route, before accepting.\n\nAccept the new identity?`);
if (await PoorijaDialogs.confirm(question)) acceptRelayPin(alertState.origin, alertState.identity);
} finally {
chatState.relayPinPromptOpen = false;
}
}
/* The row in the connection sheet. Three states and nothing in between:
   nothing pinned yet, a pin that matches, and a pin that does not. */
function renderRelayIdentityRow() {
const row = document.getElementById('chatRelayIdentityRow');
if (!row) return;
const title = document.getElementById('chatRelayIdentityTitle');
const value = document.getElementById('chatRelayIdentityValue');
const note = document.getElementById('chatRelayIdentityNote');
const accept = document.getElementById('chatRelayIdentityAcceptBtn');
const origin = chatServerOrigin();
const pinned = relayPinFor(origin);
const alertState = chatState.relayPinAlert;
const changed = Boolean(alertState && alertState.origin === origin);
if (!pinned && !changed) {
row.classList.add('hidden');
return;
}
row.classList.remove('hidden');
row.classList.toggle('is-changed', changed);
if (title) {
title.textContent = changed
? t('اثر انگشت رله عوض شده است', 'The relay fingerprint has changed')
: t('اثر انگشت رله', 'Relay fingerprint');
}
if (value) value.textContent = formatRelayId(changed ? alertState.seen : pinned?.id);
if (note) {
note.textContent = changed
? t(`اثر انگشت پین‌شده: ${formatRelayId(alertState.expected)} — پیش از پذیرفتن، آن را از راهی غیر از خود همین سرور بررسی کنید.`,
`Pinned: ${formatRelayId(alertState.expected)} — check the new one by some route other than this server before accepting.`)
: t('این اثر انگشت از کلید عمومی رله ساخته می‌شود، نه از آدرس آن. اگر عوض شود، این‌جا گفته می‌شود.',
'Derived from the relay\'s public key rather than its address. If it changes, you are told here.');
}
if (accept) {
accept.classList.toggle('hidden', !changed);
accept.textContent = t('پذیرفتن هویت جدید', 'Accept the new identity');
}
}
/* This device's own home relay, as it goes onto an identity card.
   The pinned id travels with the origin because the origin alone is worth
   nothing to seal to: a hostname is whoever holds the hostname today, which
   is the reason relays were given identities in the first place. A relay too
   old to have one yields an origin with no id, and step five will decline to
   route to it rather than seal to a name it cannot check. */
function myHomeRelay() {
/* During a guest stay this is still home: a card naming the guest relay would
   move every contact's route there, at the strongest rank there is. */
const guestStay = chatState.profile.activeGuest && chatState.profile.activeGuest.homeOrigin === configuredRelayOrigin();
const origin = guestStay ? configuredRelayOrigin() : chatServerOrigin();
if (!isUsableRelayOrigin(origin)) return null;
const pinned = relayPinFor(origin);
return {
origin,
id: pinned?.id || '',
/* The key as well as the id, so somebody who scans this card can seal to
   this relay without having to reach it first — which, in the case transit
   exists for, they cannot. */
key: pinned?.publicKey || '',
updatedAt: new Date().toISOString(),
};
}
/* ===================== مهر ترانزیت ===================== */
/* Sealing an envelope to a relay that is not the one this device talks to.
 *
 * The carrying relay must not learn the recipient — that is the entire point
 * — so the real envelope is sealed to the RECIPIENT'S relay before it is
 * handed over. What the carrying relay gets is a relay id, some bytes, and a
 * length that has been rounded off.
 *
 * This is the same construction as scripts/lib/relay-transit.js and has to
 * stay byte for byte identical to it, because that is the code at the other
 * end that opens the result. Two implementations of one format is where the
 * difference between them becomes the bug, so tests/e2e/transitseal.mjs seals
 * with each and opens with the other rather than trusting that they match.
 *
 * P-256 is why the relay identity is P-256: see scripts/lib/relay-identity.js.
 * The client is the half of this that runs in a browser. */
const TRANSIT_VERSION = 1;
const TRANSIT_AAD = 'poorija-transit-v1';
const TRANSIT_PAD_BUCKET = 512;
const TRANSIT_LENGTH_PREFIX = 4;
const TRANSIT_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TRANSIT_SEAL_INFO = 'poorija-relay-seal-v1';
const TRANSIT_MAX_INNER_BYTES = 24 * 1024 * 1024;

function transitAadFor(relayId) {
return `${TRANSIT_AAD}|${String(relayId || '').toLowerCase()}`;
}
/* [4-byte big-endian length][json][zeros to the next 512]. The prefix is what
   makes the padding removable without guessing. */
function padTransitBody(json) {
const body = new TextEncoder().encode(json);
if (body.length > TRANSIT_MAX_INNER_BYTES) throw new Error('transit payload is too large');
const total = Math.ceil((TRANSIT_LENGTH_PREFIX + body.length) / TRANSIT_PAD_BUCKET) * TRANSIT_PAD_BUCKET;
const out = new Uint8Array(total);
new DataView(out.buffer).setUint32(0, body.length, false);
out.set(body, TRANSIT_LENGTH_PREFIX);
return out;
}
function unpadTransitBody(bytes) {
if (bytes.length < TRANSIT_LENGTH_PREFIX) throw new Error('transit payload is truncated');
const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
if (length > TRANSIT_MAX_INNER_BYTES || TRANSIT_LENGTH_PREFIX + length > bytes.length) {
throw new Error('transit payload claims a length it does not have');
}
return new TextDecoder().decode(bytes.subarray(TRANSIT_LENGTH_PREFIX, TRANSIT_LENGTH_PREFIX + length));
}
async function transitSealKey(sharedBits, ephemeralPublicData) {
const material = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
return crypto.subtle.deriveKey(
{
name: 'HKDF',
hash: 'SHA-256',
/* The ephemeral public key is the salt, matching the relay side exactly. */
salt: base64ToBytes(ephemeralPublicData),
info: new TextEncoder().encode(TRANSIT_SEAL_INFO),
},
material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
);
}
/* The id is the hash of the key, so a key that does not hash to the id this
   device was given out of band is not that relay's key — whoever handed it
   over. Checked here rather than where the key is stored, because this is the
   moment it is about to be used for something. */
async function relayKeyMatchesId(publicKeyData, relayId) {
if (!publicKeyData || !/^[a-f0-9]{64}$/i.test(String(relayId || ''))) return false;
return (await relayIdFromPublicKey(publicKeyData)) === String(relayId).toLowerCase();
}
/** Seals `inner` for the relay named by `relayId`. Refuses rather than
    sealing to a key that is not that relay's. */
async function sealTransitEnvelope(relayId, relayPublicKeyData, inner, { ttlMs = TRANSIT_DEFAULT_TTL_MS } = {}) {
const id = String(relayId || '').toLowerCase();
if (!await relayKeyMatchesId(relayPublicKeyData, id)) {
throw new Error('that key is not the key of the relay it claims to be');
}
const recipient = await crypto.subtle.importKey('spki', base64ToBytes(relayPublicKeyData),
{ name: 'ECDH', namedCurve: 'P-256' }, true, []);
const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const ephemeralPublic = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey('spki', ephemeral.publicKey)));
const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: recipient }, ephemeral.privateKey, 256);
const key = await transitSealKey(shared, ephemeralPublic);
const iv = crypto.getRandomValues(new Uint8Array(12));
const body = padTransitBody(JSON.stringify({ exp: Date.now() + ttlMs, inner }));
const sealed = new Uint8Array(await crypto.subtle.encrypt(
{ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(transitAadFor(id)) }, key, body));
return {
type: 'transit',
v: TRANSIT_VERSION,
toRelay: id,
eph: ephemeralPublic,
iv: bytesToBase64(iv),
ct: bytesToBase64(sealed),
};
}
/* The other direction. This device is not a relay and will never open an
   envelope in anger; it exists so the format can be exercised from both ends
   in one place, which is how the two implementations are kept honest. */
async function openTransitEnvelope(privateKeyData, relayId, envelope) {
if (Number(envelope?.v) !== TRANSIT_VERSION) throw new Error('unsupported transit version');
const id = String(relayId || '').toLowerCase();
if (String(envelope?.toRelay || '').toLowerCase() !== id) {
throw new Error('transit envelope is addressed elsewhere');
}
const privateKey = await crypto.subtle.importKey('pkcs8', base64ToBytes(privateKeyData),
{ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const ephemeral = await crypto.subtle.importKey('spki', base64ToBytes(envelope.eph),
{ name: 'ECDH', namedCurve: 'P-256' }, true, []);
const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: ephemeral }, privateKey, 256);
const key = await transitSealKey(shared, String(envelope.eph));
const plain = new Uint8Array(await crypto.subtle.decrypt(
{ name: 'AES-GCM', iv: base64ToBytes(envelope.iv), additionalData: new TextEncoder().encode(transitAadFor(id)) },
key, base64ToBytes(envelope.ct)));
const parsed = JSON.parse(unpadTransitBody(plain));
if (!Number.isFinite(parsed?.exp)) throw new Error('transit envelope has no expiry');
if (parsed.exp < Date.now()) throw new Error('transit envelope has expired');
if (!parsed.inner || typeof parsed.inner !== 'object') throw new Error('transit envelope is empty');
return parsed.inner;
}
const TURN_ORIGIN_MANUAL = 'manual';
/* A TURN triple the user typed in full is theirs and is never overwritten.
   An incomplete one is not: peerOptions() drops a turn: entry that is missing
   a username or a credential, so keeping it would only mean no TURN at all --
   emptying the fields is how somebody asks for the relay's own back. */
function turnConfigIsUserOwned() {
return chatState.profile.turnOrigin === TURN_ORIGIN_MANUAL
&& Boolean(chatState.profile.turnUrl)
&& Boolean(chatState.profile.turnUsername)
&& Boolean(chatState.profile.turnCredential);
}
/* The one place TURN credentials arrive from a relay. Records WHICH relay
   alongside them, which is what lets the refresh below notice that the
   credentials belong to somewhere the client is no longer talking to. */
function adoptRelayTurnConfig(turnConfig, origin) {
if (!turnConfig?.urls || turnConfigIsUserOwned()) return false;
const urls = formatIceServerUrlsForInput(turnConfig.urls || '');
if (!urls) return false;
chatState.profile.turnUrl = urls;
chatState.profile.turnUsername = String(turnConfig.username || '');
chatState.profile.turnCredential = String(turnConfig.credential || '');
chatState.profile.turnOrigin = String(origin || '');
/* TURN REST credentials expire; the stamp is what ensureFreshTurnCredentials
   reads to fetch new ones before a call needs them. 0 means a static pair. */
chatState.profile.turnExpiresAt = Number.isFinite(Number(turnConfig.expiresAt)) ? Number(turnConfig.expiresAt) : 0;
chatState.profile.turnCheckedAt = Date.now();
return true;
}
/* Where the TURN inside an imported config file came from, decided by
   comparing it against what the relay in the same file serves.

   The two are usually identical and recording the relay is right: a rotated
   password then reaches everyone who imported the file.

   They are deliberately different in the case this is most useful for -- a
   TURN nearer the user than the relay is, so the media takes the short path
   while the signalling stays wherever every contact already is. That is a
   choice, not a leftover, and filing it under the relay would let the
   background refresh replace it with the relay's own within minutes. */
function importedTurnOrigin(fileTurnUrl, relayTurnConfig, relayOrigin) {
const relayOwnTurn = formatIceServerUrlsForInput(relayTurnConfig?.urls || '');
const importedTurn = formatIceServerUrlsForInput(fileTurnUrl || '');
return (relayOwnTurn && relayOwnTurn === importedTurn) ? relayOrigin : TURN_ORIGIN_MANUAL;
}
/* True when the credentials in hand came from a relay that is not the one
   being connected to now. Deliberately not treated as "missing": they work,
   they are simply in the wrong place, and the call still connects while the
   fresh ones are fetched. */
function turnConfigIsForAnotherRelay() {
if (turnConfigIsUserOwned()) return false;
if (!chatState.profile.turnUrl) return false;
return chatState.profile.turnOrigin !== chatServerOrigin();
}
/* A forced refresh costs two small requests, so it is rate limited rather than
   run on every reconnect: a flaky link produces a burst of them and none of
   the answers would differ. */
const TURN_REFRESH_MIN_MS = 300000;
let lastForcedTurnRefresh = 0;
async function hydrateRelayTurnConfig({ force = false } = {}) {
if (hasActiveServerRestriction()) return;
const needsTurn = !chatState.profile.turnUrl || !chatState.profile.turnUsername
|| !chatState.profile.turnCredential || turnConfigIsForAnotherRelay();
const needsPresence = !chatState.profile.presenceUrl;
const needsPeerOrigin = !chatState.profile.peerOrigin;
if (force) {
if (turnConfigIsUserOwned()) return;
const now = Date.now();
if (now - lastForcedTurnRefresh < TURN_REFRESH_MIN_MS) return;
lastForcedTurnRefresh = now;
} else if (!needsTurn && !needsPresence && !needsPeerOrigin) return;
if (isStaticDevAppOrigin() && !window.__POORIJA_DESKTOP__) return;
try {
const asked = chatServerOrigin();
const result = await probeRelayOrigin(asked);
if (result) {
applyRelayDiscoveryResult(result, asked);
}
} catch (error) {
console.warn('Relay config hydration failed:', error);
}
}
/* `asked` is the address the question went to, read before it went. The relay in
   use can change while the answer is on its way: a guest stay begins, moves on
   or ends, a mirror is taken or left. What the relay left behind says is
   dropped. Applied, its address took the place of the configured one, and the
   device went to live on a relay that had only sheltered it, or had refused it. */
function applyRelayDiscoveryResult(result, asked) {
if (!result?.origin || !result?.health) return false;
if (asked !== chatServerOrigin()) return false;
console.log(`[Discovery] Applying results from ${result.origin}`);
/* A mirror in use is a detour (52-relay-mirrors.js), not the address the
   person configured: what it says about itself is applied, the configured
   address is not replaced by it. */
const onMirror = Boolean(chatState.profile.activeMirror && result.origin === chatState.profile.activeMirror.origin)
  || Boolean(chatState.profile.activeGuest && result.origin === chatState.profile.activeGuest.origin)
  || Boolean(chatState.pendingDirectMove && result.origin === chatState.pendingDirectMove.origin);
if (!onMirror) chatState.profile.serverUrl = result.origin;
chatState.profile.presenceUrl = String(result.health?.presenceUrl || chatState.profile.presenceUrl || '');
chatState.profile.peerOrigin = String(result.health?.peerOrigin || chatState.profile.peerOrigin || result.origin);
if (result.turnConfig) {
if (adoptRelayTurnConfig(result.turnConfig, result.origin)) {
console.log(`[Discovery] TURN fields populated from ${result.origin}.`);
} else if (!result.turnConfig.urls) {
console.warn('[Discovery] TURN config received but no URLs found.');
}
} else {
console.warn('[Discovery] No TURN configuration received from relay.');
}
applyRelayIdentity(result.origin, result.relayIdentity);
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
renderStaticUi();
return Boolean(chatState.profile.presenceUrl || chatState.profile.peerOrigin);
}
/* Dialling a known relay again while it does not answer: 5, 10, 20, 40, then
   every 60 seconds, for as long as chat is on and the person has not chosen to
   be offline. A connection that comes up resets the pace. */
let relayRedialTimer = null;
let relayRedialStep = 0;
function scheduleRelayRedial() {
if (relayRedialTimer) return;
const delay = Math.min(60000, 5000 * (2 ** Math.min(relayRedialStep, 4)));
relayRedialStep += 1;
relayRedialTimer = setTimeout(() => {
relayRedialTimer = null;
if (!chatState.shouldReconnect || chatState.manualOffline || chatState.profile.chatEnabled === false) return;
if (typeof isUnlocked === 'function' && !isUnlocked()) return;
if (chatState.connected && chatState.ws?.readyState === WebSocket.OPEN) { relayRedialStep = 0; return; }
connectChatTransport().catch(() => {});
}, delay);
}
async function ensureRelayTransportReady() {
if (hasActiveServerRestriction()) {
notifyRestrictionOnce();
return false;
}
await upgradePlaintextRelay();
/* The cached presence/peer pair counts as ready only while it belongs to the
 * server currently configured. Trusting a pair saved under an older setup is
 * what produced "connected to the relay" while the server box pointed at a
 * dead local address. */
const cachedEndpointsUsable = (() => {
if (!chatState.profile.presenceUrl || !chatState.profile.peerOrigin) return false;
try {
return new URL(chatState.profile.presenceUrl).origin === new URL(chatServerOrigin()).origin;
} catch (_error) {
return false;
}
})();
if (cachedEndpointsUsable) { relayRedialStep = 0; return true; }
if (!isStaticDevAppOrigin() || window.__POORIJA_DESKTOP__) {
const asked = chatServerOrigin();
const result = await probeRelayOrigin(asked);
/* The relay in use changed meanwhile: the answer, or the lack of one, is about
   the one left behind. The one in use now is asked. */
if (asked !== chatServerOrigin()) return ensureRelayTransportReady();
if (applyRelayDiscoveryResult(result, asked)) { relayRedialStep = 0; return true; }
}
// If configured server fails, try automatic discovery
const discoveryResult = await discoverLocalRelayServer({ fullScan: false, silent: true });
if (discoveryResult) { relayRedialStep = 0; return true; }

/* Auto-retry: the configured relay is valid (the user's settings say so) —
   a momentary network hiccup or a relay restart must not surface as
   "enter a valid address" when nothing is wrong with the address. The
   entire probe-and-discover cycle runs three times before the message. */
/* The counter is checked, not its truthiness: `if (!counter)` let exactly one
   retry through, so the "three times" never happened. */
if ((ensureChatTransportRetried || 0) < 3) {
  ensureChatTransportRetried = (ensureChatTransportRetried || 0) + 1;
  {
    console.log(`[Transport] relay probe failed (attempt ${ensureChatTransportRetried}/3) — retrying in 1.5s`);
    relayProbeRecent.delete(normalizeRelayOrigin(chatServerOrigin()));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    /* By name: arguments.callee is a TypeError in a module (strict mode). */
    return await ensureRelayTransportReady(...arguments);
  }
}
ensureChatTransportRetried = 0;
/* An address this device has already pinned is a relay that worked: down for
   a while — restarting, cut off, overloaded — not a wrong setting. It is
   dialled again, further apart each time, until it answers, and the person is
   told it is being retried rather than that the address is invalid. Only an
   address that never answered gets the message below. */
if (relayPinFor(chatServerOrigin()) || relayPinFor(configuredRelayOrigin())) {
setConnectionState(false, ['سرور رله در دسترس نیست؛ دوباره امتحان می‌شود', 'The relay is unreachable; trying again']);
renderStaticUi();
scheduleRelayRedial();
return false;
}
chatState.shouldReconnect = false;
setConnectionState(false, ['سرور رله تنظیم نشده', 'Relay server is not configured']);
notify(
t('برای چت و تماس، آدرس رله/TURN معتبر وارد کنید یا دکمه کشف محلی را بزنید.', 'Enter a valid relay/TURN server or use local discovery before starting chat/calls.'),
'warning'
);
renderStaticUi();
maybeAskRelayOnboarding({ invalid: true });
return false;
}
function registerChatPush(promptForAccess = false) {
const fingerprint = chatState.identity?.fingerprint;
if (!fingerprint) return Promise.resolve({ ok: false, reason: 'missing-fingerprint' });
return app()?.registerWebPushSubscription?.(fingerprint, chatServerOrigin(), promptForAccess)
|| Promise.resolve({ ok: false, reason: 'unsupported' });
}
/* The same identity must produce the same card every time it is asked for.
 *
 * `createdAt` used to be `new Date()` evaluated at call time, so every render
 * produced a different string: the QR changed on each open and on each redraw,
 * a photograph taken a second ago no longer matched what was on screen, and
 * the payload was needlessly larger for a field the reader never uses —
 * parseIdentityText only looks at peerId and the key.
 *
 * It is kept, because a card that says when it was made is useful to a person
 * reading it, but it is stamped once for the identity rather than once per
 * call. chatState.profile carries it so it survives a reload; failing that it
 * is frozen for the session. */
function identityCreatedAt() {
  if (chatState.profile && !chatState.profile.identityCreatedAt) {
    chatState.profile.identityCreatedAt = new Date().toISOString();
    try { saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile); }
    catch (error) { /* the session-lifetime value below still holds */ }
  }
  if (!identityCreatedAt.fallback) identityCreatedAt.fallback = new Date().toISOString();
  return chatState.profile?.identityCreatedAt || identityCreatedAt.fallback;
}

function identityPayload() {
return {
app: 'P00RIJA Cryptography',
type: 'poorija-chat-identity',
version: 1,
name: chatState.profile.name || t('کاربر P00RIJA', 'P00RIJA User'),
peerId: chatState.peerId || chatState.profile.stablePeerId || chatState.clientId || '',
fingerprint: chatState.identity?.fingerprint || '',
publicKeyData: chatState.identity?.publicKeyData || '',
/* Identity v4: the X25519 agreement key and the signing key's signature
   over it. Only on a moved account; a reader before 2.7b ignores both. */
...(chatState.identity?.v === 4 ? { agreeKey: chatState.identity.ak || '', agreeKeySig: chatState.identity.akSig || '' } : {}),
/* Where to reach this person, on the same out-of-band channel that carries
   the key. Anything less trustworthy than the key cannot be used to route
   to them; see the trust ladder in 18-file-manager-2.js. */
homeRelay: myHomeRelay(),
createdAt: identityCreatedAt(),
};
}
function utf8_to_b64(str) {
return window.btoa(unescape(encodeURIComponent(str)));
}
function b64_to_utf8(str) {
return decodeURIComponent(escape(window.atob(str)));
}
function identityText() {
return 'poorija-chat-v1:' + utf8_to_b64(JSON.stringify(identityPayload()));
}

/* The same identity, sized for a camera.
 *
 * A QR has a hard size limit and the clipboard does not, so the two should not
 * carry the same bytes. Measured on a real identity, with a real RSA key:
 *
 *     v1, as pasted        1148 chars   129 modules
 *     v3, for the camera    700 chars    97 modules
 *
 * and 129 modules is why a phone struggled with this code while the Local Link
 * one at 93 read fine.
 *
 * The saving is not compression. v1 base64-encodes a JSON document that itself
 * contains a base64 public key, so the key is encoded TWICE — 423 bytes become
 * 564 characters become 752. Encoding the fields as bytes and base64-ing the
 * result once removes that, and it beats deflating the JSON (808 chars) while
 * needing no decompressor at all: parseIdentityText stays synchronous, which
 * matters because a dozen callers treat it as a pure parse.
 *
 * identityText above is untouched, so anything copied, pasted or exported is
 * byte-for-byte what it always was and every build can still read it. Only the
 * QR is compact, and parseIdentityText understands both. */
const IDENTITY_QR_PREFIX = 'poorija-chat-v3:';

function identityQrText() {
  try {
    const full = identityPayload();
    const encoder = new TextEncoder();
    const fields = [
      encoder.encode(String(full.name || '')),
      encoder.encode(String(full.peerId || '')),
      hexToBytes(full.fingerprint || ''),
      base64ToBytes(full.publicKeyData || ''),
      encoder.encode(String(full.createdAt || '')),
      /* Appended rather than inserted: an older reader stops after the fifth
         field and ignores what follows, so a new card still scans on a build
         that predates home relays. */
      encoder.encode(String(full.homeRelay?.origin || '')),
      hexToBytes(full.homeRelay?.id || ''),
      base64ToBytes(full.homeRelay?.key || ''),
      /* Identity v4's agreement key and its signature, appended for the same
         reason: a reader that stops at eight still has the account. */
      ...(full.agreeKey ? [base64ToBytes(full.agreeKey), base64ToBytes(full.agreeKeySig || '')] : []),
    ];
    let total = 0;
    fields.forEach((field) => { total += 2 + field.length; });
    const out = new Uint8Array(total);
    let at = 0;
    for (const field of fields) {
      /* Two-byte big-endian length: an RSA-4096 key is over 512 bytes, so one
         byte would silently truncate exactly the field that matters most. */
      out[at] = (field.length >> 8) & 0xff;
      out[at + 1] = field.length & 0xff;
      out.set(field, at + 2);
      at += 2 + field.length;
    }
    let binary = '';
    out.forEach((byte) => { binary += String.fromCharCode(byte); });
    const packed = IDENTITY_QR_PREFIX + window.btoa(binary);
    /* Only if it is actually smaller. An identity with a short key could come
       out longer this way, and a bigger code is the problem, not the fix. */
    return packed.length < identityText().length ? packed : identityText();
  } catch (error) {
    return identityText();
  }
}

function hexToBytes(hex) {
  const clean = String(hex || '').replace(/[^0-9a-f]/gi, '');
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}
    /* base64ToBytes / bytesToBase64 live in js/chat/02-media-vault.js and are
       global to this payload. The copies that stood here silently replaced
       them for every earlier file — see the note there. */

function parseIdentityQrText(packed) {
  try {
    const bytes = base64ToBytes(String(packed).slice(IDENTITY_QR_PREFIX.length));
    const decoder = new TextDecoder();
    const fields = [];
    let at = 0;
    while (at + 2 <= bytes.length && fields.length < 10) {
      const length = (bytes[at] << 8) | bytes[at + 1];
      if (at + 2 + length > bytes.length) return null;
      fields.push(bytes.subarray(at + 2, at + 2 + length));
      at += 2 + length;
    }
    if (fields.length < 4) return null;
    return JSON.stringify({
      app: 'P00RIJA Cryptography',
      type: 'poorija-chat-identity',
      version: 1,
      name: decoder.decode(fields[0]),
      peerId: decoder.decode(fields[1]),
      fingerprint: bytesToHex(fields[2]),
      publicKeyData: bytesToBase64(fields[3]),
      createdAt: fields[4] ? decoder.decode(fields[4]) : '',
      homeRelay: fields[5] && fields[5].length
        ? {
          origin: decoder.decode(fields[5]),
          id: fields[6] ? bytesToHex(fields[6]) : '',
          key: fields[7] && fields[7].length ? bytesToBase64(fields[7]) : '',
        }
        : null,
      ...(fields[8] && fields[8].length === 32 ? { agreeKey: bytesToBase64(fields[8]), agreeKeySig: fields[9] ? bytesToBase64(fields[9]) : '' } : {}),
    });
  } catch (error) {
    return null;
  }
}

function parseIdentityText(raw = '') {
let text = String(raw || '').trim();
if (!text) return null;
if (text.startsWith('poorija-chat-v1:')) {
try {
text = b64_to_utf8(text.substring(16));
} catch (_e) {}
}
/* v3 is the camera-sized card: the same identity with its fields as bytes,
   base64-encoded once instead of twice. Synchronous, so this function keeps
   the signature every caller already treats as a pure parse. */
if (text.startsWith(IDENTITY_QR_PREFIX)) {
const expanded = parseIdentityQrText(text);
if (expanded) text = expanded;
}
try {
const parsed = JSON.parse(text);
/* Marked here, where the channel is known. normalizeHomeRelay drops a value
   whose source is not stated, so a claim that reached the record by some
   other route is discarded rather than quietly trusted. */
if (parsed?.peerId && (parsed.fingerprint || parsed.publicKeyData)) {
return parsed.homeRelay ? { ...parsed, homeRelaySource: 'card' } : parsed;
}
} catch (_error) {}
const peerMatch = text.match(/Peer:\s*"?([^"\n]+)"?/i) || text.match(/peerId["\s:]+([^",\n]+)/i);
const keyMatch = text.match(/Security Key:\s*"?([^"\n]+)"?/i) || text.match(/fingerprint["\s:]+([^",\n]+)/i);
const nameMatch = text.match(/Name of User:\s*"?([^"\n]+)"?/i) || text.match(/name["\s:]+([^",\n]+)/i);
if (!peerMatch && !keyMatch) return null;
return {
type: 'poorija-chat-identity',
name: nameMatch?.[1]?.trim() || '',
peerId: peerMatch?.[1]?.trim() || '',
fingerprint: keyMatch?.[1]?.trim() || '',
publicKeyData: '',
};
}
function generateId(prefix) {
/* Math.random is predictable: its output can be reconstructed from a few
   samples, and these ids name messages, transfers and peer registrations.
   Eight bytes from the platform CSPRNG, hex-encoded, keeps the same
   `prefix-<digits>-<random>` shape every reader already expects. */
const bytes = new Uint8Array(8);
crypto.getRandomValues(bytes);
const random = Array.from(bytes).map((byte) => byte.toString(16).padStart(2, '0')).join('');
return `${prefix}-${Date.now()}-${random}`;
}
function getConversationKey(record) {
if (!record) return '';
if (record.conversationId) return record.conversationId;
return record.fingerprint || record.peerId || record.clientId || '';
}
function isSelfPeerRecord(record) {
if (!record) return false;
return Boolean(
(record.clientId && record.clientId === chatState.clientId)
|| (record.peerId && record.peerId === chatState.peerId)
|| (record.fingerprint && chatState.identity?.fingerprint && record.fingerprint === chatState.identity.fingerprint)
);
}
function getPeerHistoryKey(peerRecord, session = null) {
if (peerRecord) return getConversationKey(peerRecord);
return session?.conversationId || session?.remoteFingerprint || session?.peerId || '';
}
function findPeerByConversationKey(conversationId) {
if (!conversationId) return null;
return chatState.peers.find((peer) => (
getConversationKey(peer) === conversationId
|| peer.peerId === conversationId
|| peer.fingerprint === conversationId
|| peer.clientId === conversationId
)) || null;
}
function buildProfileDraft() {
/* The shell's hinted relay (or nothing), never the webview's internal origin —
   in the browser this is the page origin, which is right there. */
const defaultServerUrl = defaultRelayOriginForShell();
return {
name: document.getElementById('chatProfileName')?.value.trim() || chatState.profile.name,
serverUrl: document.getElementById('chatServerUrl')?.value.trim() || chatState.profile.serverUrl || defaultServerUrl,
autoConnect: Boolean(document.getElementById('chatAutoConnect')?.checked),
/* Cross-relay communication: on by default, a decision the person makes once.
   Off means everything goes through the relay they are connected to, which
   can then see who they talk to (never the contents). */
crossRelayComm: document.getElementById('chatCrossRelayComm')?.checked ?? chatState.profile.crossRelayComm ?? true,
/* Guest mode (62-guest-mode.js): on by default, idle until a relay of the
   family takes guests. */
useGuestRelays: document.getElementById('chatUseGuestRelays')?.checked ?? chatState.profile.useGuestRelays ?? true,
allowVideo: Boolean(document.getElementById('chatAllowVideo')?.checked),
autoDiscovery: Boolean(document.getElementById('chatAutoDiscovery')?.checked),
showSuspensionCountdown: Boolean(document.getElementById('chatShowSuspensionCountdown')?.checked),
avatarData: chatState.profile.avatarData || '',
/* Your own words for what you are doing — "busy", "on shift", anything. It
   rides with the profile and goes out with hello, so contacts see it beside
   your name in their chat header. */
mood: String(chatState.profile.mood || '').slice(0, 40),
presenceUrl: chatState.profile.presenceUrl || '',
peerOrigin: chatState.profile.peerOrigin || '',
stablePeerId: chatState.profile.stablePeerId || generateId('poorija-peer').replace(/[^a-zA-Z0-9_-]/g, '-'),
turnUrl: document.getElementById('chatTurnUrl')?.value.trim() || '',
turnUsername: document.getElementById('chatTurnUsername')?.value.trim() || '',
turnCredential: document.getElementById('chatTurnCredential')?.value || '',
publicStun: document.getElementById('chatPublicStun')?.checked ?? chatState.profile.publicStun ?? null,
ringtoneId: document.getElementById('chatRingtoneSelect')?.value || chatState.profile.ringtoneId || 'classic',
messageToneId: document.getElementById('chatMessageToneSelect')?.value || chatState.profile.messageToneId || 'chime',
};
}
/* The address field emptied by hand takes the relay away in an app of its own,
   where having none is a state (it asks for one at the next start). A browser is
   served by its relay, so there the saved address stays, as before. */
function takeRelayAway() {
if (!window.PoorijaDesktop?.available || !isUnlocked()) return false;
const field = document.getElementById('chatServerUrl');
if (!field || field.value.trim() || !chatState.profile.serverUrl) return false;
disconnectChat();
chatState.profile.serverUrl = '';
chatState.profile.presenceUrl = '';
chatState.profile.peerOrigin = '';
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
setConnectionState(false, ['سرور رله تنظیم نشده', 'Relay server is not configured']);
renderStaticUi();
return true;
}
function syncProfileDraftFromInputs() {
const draft = buildProfileDraft();
const serverUrlChanged = draft.serverUrl !== chatState.profile.serverUrl;
/* Editing any of the three TURN fields claims the triple. Guarded on the
   input existing, because this runs from screens that do not render the
   connection sheet and would otherwise read three blanks as a deliberate
   edit. */
const turnEdited = Boolean(document.getElementById('chatTurnUrl'))
&& (draft.turnUrl !== (chatState.profile.turnUrl || '')
|| draft.turnUsername !== (chatState.profile.turnUsername || '')
|| draft.turnCredential !== (chatState.profile.turnCredential || ''));
chatState.profile = {
...chatState.profile,
...draft,
};
if (turnEdited) chatState.profile.turnOrigin = TURN_ORIGIN_MANUAL;
if (serverUrlChanged && chatState.profile.serverUrl) {
/* Entering and saving a relay address is the person asking to use it. A fresh
   native profile starts with the messenger OFF (no relay yet), and nothing ever
   turned it on again: the address was stored, the relay's settings were fetched,
   and the app went on saying "Secure chat is off" with Connect greyed out. */
if (chatState.profile.chatEnabled !== true && isUsableRelayOrigin(chatState.profile.serverUrl)
&& typeof isUnlocked === 'function' && isUnlocked()) {
applyChatEnabled(true, { silent: true });
} else {
hydrateRelayTurnConfig().catch(console.error);
}
}
}
function syncChatToggleStates() {
const toggleMeta = {
chatAutoConnect: ['اتصال خودکار روشن است', 'Auto connect is on', 'اتصال خودکار خاموش است', 'Auto connect is off'],
chatAllowVideo: ['تماس تصویری فعال است', 'Video calls are on', 'تماس تصویری غیرفعال است', 'Video calls are off'],
chatAutoDiscovery: ['دیسکاوری محلی فعال است', 'Local discovery is on', 'دیسکاوری محلی غیرفعال است', 'Local discovery is off'],
chatShowSuspensionCountdown: ['شمارش معکوس تعلیق روشن است', 'Suspension countdown is on', 'شمارش معکوس تعلیق خاموش است', 'Suspension countdown is off'],
chatNoticeShowSender: ['نام فرستنده در اعلان نشان داده می‌شود', 'The sender\'s name is shown in notifications', 'اعلان نام فرستنده را نشان نمی‌دهد', 'Notifications do not show the sender\'s name'],
chatNoticeShowPreview: ['متن یا نوع پیام در اعلان نشان داده می‌شود', 'The message or its kind is shown in notifications', 'اعلان هیچ محتوایی ندارد', 'Notifications carry no content'],
chatSendReceipts: ['رسید خواندن فرستاده می‌شود', 'Read receipts are sent', 'رسید خواندن فرستاده نمی‌شود — طرف مقابل تیک دوم را نمی‌بیند', 'Read receipts are not sent — the other side does not see the second tick'],
chatPublicStun: ['STUN عمومی روشن است — آی‌پی شما به گوگل/توییلیو دیده می‌شود', 'Public STUN is on — Google/Twilio see your address', 'فقط رله و TURN خودتان استفاده می‌شود', 'Only your own relay and TURN are used'],
/* The master switch and the cross-relay switch were missing from this list,
   and the list is not decoration: it is what puts is-active on the row, and
   the row's is-active is the panel's whole "this one is on" signal — the
   accent-tinted background the other switches' rows carry. Without it the
   two switches worked but their rows sat in the off-colour permanently,
   which read as "these two are different from the rest" on every device. */
chatEnabledToggle: ['چت امن روشن است', 'Secure chat is on', 'چت امن خاموش است', 'Secure chat is off'],
chatUseGuestRelays: ['اگر رلهٔ خانه در دسترس نباشد، موقتاً از رلهٔ دیگری از همین خانواده استفاده می‌شود', 'If your home relay is unreachable, another relay of the family is used for a while', 'رلهٔ مهمان استفاده نمی‌شود؛ اگر رلهٔ خانه در دسترس نباشد، برنامه منتظر می‌ماند', 'No guest relay; if your home relay is unreachable, the app waits'],
chatCrossRelayComm: ['ارتباط بین رله‌ها روشن است؛ پیام و تماس از مسیر رمزنگاری‌شدهٔ میان دو رله می‌رود', 'Cross-relay transit is on; messages and calls ride the encrypted link between the relays', 'ارتباط بین رله‌ها خاموش است؛ همه‌چیز از رلهٔ خودتان می‌رود', 'Cross-relay transit is off; everything goes through your own relay'],
/* Added with their features and forgotten here, so their rows never took the
   on-colour — only the knob moved, which read as a different kind of switch. */
chatLinkPreviews: ['پیش‌نمایش لینک روشن است', 'Link previews are on', 'پیش‌نمایش لینک خاموش است — هیچ صفحه‌ای باز نمی‌شود', 'Link previews are off — no page is opened'],
chatStripMetadataToggle: ['متادیتای فایل‌ها پیش از ارسال پاک می‌شود', 'File metadata is removed before sending', 'فایل‌ها با متادیتای خودشان فرستاده می‌شوند', 'Files are sent with their metadata'],
chatCallNoiseToggle: ['نویز محیط در تماس حذف می‌شود', 'Background noise is removed in calls', 'صدای تماس بدون حذف نویز فرستاده می‌شود (فقط کاهش نویز خود مرورگر)', 'Calls go without noise removal (only the browser\'s own reduction)'],
chatConvertHeicToggle: ['پیش از ارسال عکس HEIC پرسیده می‌شود', 'You are asked before a HEIC photo is sent', 'عکس‌های HEIC همان‌طور که هستند فرستاده می‌شوند', 'HEIC photos are sent as they are'],
};
Object.entries(toggleMeta).forEach(([id, labels]) => {
const input = document.getElementById(id);
const label = input?.closest('.chat-toggle');
if (!input || !label) return;
const checked = Boolean(input.checked);
const title = checked ? t(labels[0], labels[1]) : t(labels[2], labels[3]);
label.classList.toggle('is-active', checked);
label.setAttribute('role', 'switch');
label.setAttribute('aria-checked', checked ? 'true' : 'false');
label.setAttribute('title', title);
label.dataset.state = checked ? 'on' : 'off';
input.setAttribute('aria-checked', checked ? 'true' : 'false');
});
}
function handleConnectionToggleChange(event) {
syncProfileDraftFromInputs();
saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
syncChatToggleStates();
refreshCallControls();
renderActivePeer();
if (chatState.serverRestriction) renderRestrictionStatus();
const id = event?.target?.id || '';
if (id === 'chatAutoConnect' && chatState.profile.autoConnect && isUnlocked() && appState()?.activeTab === 'chat' && !chatState.connected) {
connectChatTransport();
}
if (id === 'chatAutoDiscovery' && chatState.profile.autoDiscovery && isUnlocked()) {
discoverLocalRelayServer({ fullScan: false, silent: true })
.then((result) => {
if (result && !chatState.connected) return connectChatTransport();
return null;
})
.catch(console.error);
}
}

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "ensureChatTransportRetried": { get() { return ensureChatTransportRetried; }, set(value) { ensureChatTransportRetried = value; }, configurable: true },
  "FILE_CATEGORIES": { get() { return FILE_CATEGORIES; }, set() { throw new TypeError('Assignment to constant variable FILE_CATEGORIES.'); }, configurable: true },
  "fileCategoryOf": { get() { return fileCategoryOf; }, set(value) { fileCategoryOf = value; }, configurable: true },
  "mediaVaultIndex": { get() { return mediaVaultIndex; }, set(value) { mediaVaultIndex = value; }, configurable: true },
  "stickerPackEntries": { get() { return stickerPackEntries; }, set(value) { stickerPackEntries = value; }, configurable: true },
  "customSoundEntries": { get() { return customSoundEntries; }, set(value) { customSoundEntries = value; }, configurable: true },
  "vaultSourcesReady": { get() { return vaultSourcesReady; }, set(value) { vaultSourcesReady = value; }, configurable: true },
  "ensureVaultSources": { get() { return ensureVaultSources; }, set(value) { ensureVaultSources = value; }, configurable: true },
  "collectLocalFiles": { get() { return collectLocalFiles; }, set(value) { collectLocalFiles = value; }, configurable: true },
  "conversationLabelFor": { get() { return conversationLabelFor; }, set(value) { conversationLabelFor = value; }, configurable: true },
  "usageDonut": { get() { return usageDonut; }, set(value) { usageDonut = value; }, configurable: true },
  "localFileHidden": { get() { return localFileHidden; }, set(value) { localFileHidden = value; }, configurable: true },
  "findLocalFile": { get() { return findLocalFile; }, set(value) { findLocalFile = value; }, configurable: true },
  "chatIsAppleMobile": { get() { return chatIsAppleMobile; }, set(value) { chatIsAppleMobile = value; }, configurable: true },
  "saveFilesToDevice": { get() { return saveFilesToDevice; }, set(value) { saveFilesToDevice = value; }, configurable: true },
  "chatDownloadBlob": { get() { return chatDownloadBlob; }, set(value) { chatDownloadBlob = value; }, configurable: true },
  "saveLocalFile": { get() { return saveLocalFile; }, set(value) { saveLocalFile = value; }, configurable: true },
  "openLocalFile": { get() { return openLocalFile; }, set(value) { openLocalFile = value; }, configurable: true },
  "deleteLocalFile": { get() { return deleteLocalFile; }, set(value) { deleteLocalFile = value; }, configurable: true },
  "clearFileCategory": { get() { return clearFileCategory; }, set(value) { clearFileCategory = value; }, configurable: true },
  "loadCustomSounds": { get() { return loadCustomSounds; }, set(value) { loadCustomSounds = value; }, configurable: true },
  "importCustomSound": { get() { return importCustomSound; }, set(value) { importCustomSound = value; }, configurable: true },
  "findCustomSound": { get() { return findCustomSound; }, set(value) { findCustomSound = value; }, configurable: true },
  "customSoundUrl": { get() { return customSoundUrl; }, set(value) { customSoundUrl = value; }, configurable: true },
  "deleteCustomSound": { get() { return deleteCustomSound; }, set(value) { deleteCustomSound = value; }, configurable: true },
  "chatState": { get() { return chatState; }, set() { throw new TypeError('Assignment to constant variable chatState.'); }, configurable: true },
  "app": { get() { return app; }, set(value) { app = value; }, configurable: true },
  "appState": { get() { return appState; }, set(value) { appState = value; }, configurable: true },
  "isUnlocked": { get() { return isUnlocked; }, set(value) { isUnlocked = value; }, configurable: true },
  "transportMayRun": { get() { return transportMayRun; }, set(value) { transportMayRun = value; }, configurable: true },
  "language": { get() { return language; }, set(value) { language = value; }, configurable: true },
  "notify": { get() { return notify; }, set(value) { notify = value; }, configurable: true },
  "t": { get() { return t; }, set(value) { t = value; }, configurable: true },
  "unreadableChatStores": { get() { return unreadableChatStores; }, set() { throw new TypeError('Assignment to constant variable unreadableChatStores.'); }, configurable: true },
  "encryptedStoreCache": { get() { return encryptedStoreCache; }, set() { throw new TypeError('Assignment to constant variable encryptedStoreCache.'); }, configurable: true },
  "chatStorageAddress": { get() { return chatStorageAddress; }, set(value) { chatStorageAddress = value; }, configurable: true },
  "reportChatStorageFailure": { get() { return reportChatStorageFailure; }, set(value) { reportChatStorageFailure = value; }, configurable: true },
  "vaultCanWrite": { get() { return vaultCanWrite; }, set(value) { vaultCanWrite = value; }, configurable: true },
  "isStorageQuotaError": { get() { return isStorageQuotaError; }, set(value) { isStorageQuotaError = value; }, configurable: true },
  "saveEncrypted": { get() { return saveEncrypted; }, set(value) { saveEncrypted = value; }, configurable: true },
  "forgetEncrypted": { get() { return forgetEncrypted; }, set(value) { forgetEncrypted = value; }, configurable: true },
  "loadEncrypted": { get() { return loadEncrypted; }, set(value) { loadEncrypted = value; }, configurable: true },
  "flushEncryptedStoreCache": { get() { return flushEncryptedStoreCache; }, set(value) { flushEncryptedStoreCache = value; }, configurable: true },
  "configuredRelayOrigin": { get() { return configuredRelayOrigin; }, set(value) { configuredRelayOrigin = value; }, configurable: true },
  "chatServerOrigin": { get() { return chatServerOrigin; }, set(value) { chatServerOrigin = value; }, configurable: true },
  "chatAutoDownloadLimitBytes": { get() { return chatAutoDownloadLimitBytes; }, set(value) { chatAutoDownloadLimitBytes = value; }, configurable: true },
  "receiptsEnabled": { get() { return receiptsEnabled; }, set(value) { receiptsEnabled = value; }, configurable: true },
  "saveChatPrefs": { get() { return saveChatPrefs; }, set(value) { saveChatPrefs = value; }, configurable: true },
  "isInternalShellOrigin": { get() { return isInternalShellOrigin; }, set(value) { isInternalShellOrigin = value; }, configurable: true },
  "isUsableRelayOrigin": { get() { return isUsableRelayOrigin; }, set(value) { isUsableRelayOrigin = value; }, configurable: true },
  "webRTCSupported": { get() { return webRTCSupported; }, set(value) { webRTCSupported = value; }, configurable: true },
  "defaultRelayFallbackOrigin": { get() { return defaultRelayFallbackOrigin; }, set(value) { defaultRelayFallbackOrigin = value; }, configurable: true },
  "isLocalRelayHostname": { get() { return isLocalRelayHostname; }, set(value) { isLocalRelayHostname = value; }, configurable: true },
  "relayHostnameFromInput": { get() { return relayHostnameFromInput; }, set(value) { relayHostnameFromInput = value; }, configurable: true },
  "normalizeRelayOrigin": { get() { return normalizeRelayOrigin; }, set(value) { normalizeRelayOrigin = value; }, configurable: true },
  "relayHintOrigins": { get() { return relayHintOrigins; }, set(value) { relayHintOrigins = value; }, configurable: true },
  "defaultRelayOriginForShell": { get() { return defaultRelayOriginForShell; }, set(value) { defaultRelayOriginForShell = value; }, configurable: true },
  "chatEnabled": { get() { return chatEnabled; }, set(value) { chatEnabled = value; }, configurable: true },
  "applyChatEnabled": { get() { return applyChatEnabled; }, set(value) { applyChatEnabled = value; }, configurable: true },
  "relayAskedAbout": { get() { return relayAskedAbout; }, set() { throw new TypeError('Assignment to constant variable relayAskedAbout.'); }, configurable: true },
  "maybeAskRelayOnboarding": { get() { return maybeAskRelayOnboarding; }, set(value) { maybeAskRelayOnboarding = value; }, configurable: true },
  "RELAY_CONFIG_TYPE": { get() { return RELAY_CONFIG_TYPE; }, set() { throw new TypeError('Assignment to constant variable RELAY_CONFIG_TYPE.'); }, configurable: true },
  "buildRelayConfigPayload": { get() { return buildRelayConfigPayload; }, set(value) { buildRelayConfigPayload = value; }, configurable: true },
  "exportRelayConfigFile": { get() { return exportRelayConfigFile; }, set(value) { exportRelayConfigFile = value; }, configurable: true },
  "importRelayConfigFile": { get() { return importRelayConfigFile; }, set(value) { importRelayConfigFile = value; }, configurable: true },
  "getrandom": { get() { return getrandom; }, set(value) { getrandom = value; }, configurable: true },
  "PORTABLE_PROFILE_TYPE": { get() { return PORTABLE_PROFILE_TYPE; }, set() { throw new TypeError('Assignment to constant variable PORTABLE_PROFILE_TYPE.'); }, configurable: true },
  "portableIdentityFields": { get() { return portableIdentityFields; }, set(value) { portableIdentityFields = value; }, configurable: true },
  "buildPortableProfilePayload": { get() { return buildPortableProfilePayload; }, set(value) { buildPortableProfilePayload = value; }, configurable: true },
  "exportPortableProfileFile": { get() { return exportPortableProfileFile; }, set(value) { exportPortableProfileFile = value; }, configurable: true },
  "importPortableProfileFile": { get() { return importPortableProfileFile; }, set(value) { importPortableProfileFile = value; }, configurable: true },
  "applyPortableProfilePayload": { get() { return applyPortableProfilePayload; }, set(value) { applyPortableProfilePayload = value; }, configurable: true },
  "restrictionText": { get() { return restrictionText; }, set(value) { restrictionText = value; }, configurable: true },
  "restrictionStatusLabel": { get() { return restrictionStatusLabel; }, set(value) { restrictionStatusLabel = value; }, configurable: true },
  "notifyRestrictionOnce": { get() { return notifyRestrictionOnce; }, set(value) { notifyRestrictionOnce = value; }, configurable: true },
  "restrictionUntilMs": { get() { return restrictionUntilMs; }, set(value) { restrictionUntilMs = value; }, configurable: true },
  "restrictionLocalUntilText": { get() { return restrictionLocalUntilText; }, set(value) { restrictionLocalUntilText = value; }, configurable: true },
  "restrictionRemainingText": { get() { return restrictionRemainingText; }, set(value) { restrictionRemainingText = value; }, configurable: true },
  "clearRestrictionTimers": { get() { return clearRestrictionTimers; }, set(value) { clearRestrictionTimers = value; }, configurable: true },
  "renderRestrictionStatus": { get() { return renderRestrictionStatus; }, set(value) { renderRestrictionStatus = value; }, configurable: true },
  "probeServerRestrictionLifted": { get() { return probeServerRestrictionLifted; }, set(value) { probeServerRestrictionLifted = value; }, configurable: true },
  "startRestrictionWatchers": { get() { return startRestrictionWatchers; }, set(value) { startRestrictionWatchers = value; }, configurable: true },
  "hasActiveServerRestriction": { get() { return hasActiveServerRestriction; }, set(value) { hasActiveServerRestriction = value; }, configurable: true },
  "_serverRestrictionTimer": { get() { return _serverRestrictionTimer; }, set(value) { _serverRestrictionTimer = value; }, configurable: true },
  "setServerRestriction": { get() { return setServerRestriction; }, set(value) { setServerRestriction = value; }, configurable: true },
  "isStaticDevAppOrigin": { get() { return isStaticDevAppOrigin; }, set(value) { isStaticDevAppOrigin = value; }, configurable: true },
  "restrictionHeaders": { get() { return restrictionHeaders; }, set(value) { restrictionHeaders = value; }, configurable: true },
  "restrictedResponseToState": { get() { return restrictedResponseToState; }, set(value) { restrictedResponseToState = value; }, configurable: true },
  "wsUrl": { get() { return wsUrl; }, set(value) { wsUrl = value; }, configurable: true },
  "peerTransportOrigin": { get() { return peerTransportOrigin; }, set(value) { peerTransportOrigin = value; }, configurable: true },
  "normalizeIceServerUrls": { get() { return normalizeIceServerUrls; }, set(value) { normalizeIceServerUrls = value; }, configurable: true },
  "formatIceServerUrlsForInput": { get() { return formatIceServerUrlsForInput; }, set(value) { formatIceServerUrlsForInput = value; }, configurable: true },
  "PUBLIC_STUN_SERVERS": { get() { return PUBLIC_STUN_SERVERS; }, set() { throw new TypeError('Assignment to constant variable PUBLIC_STUN_SERVERS.'); }, configurable: true },
  "shouldUsePublicStun": { get() { return shouldUsePublicStun; }, set(value) { shouldUsePublicStun = value; }, configurable: true },
  "peerOptions": { get() { return peerOptions; }, set(value) { peerOptions = value; }, configurable: true },
  "isPrivateIpv4": { get() { return isPrivateIpv4; }, set(value) { isPrivateIpv4 = value; }, configurable: true },
  "fetchRelayJson": { get() { return fetchRelayJson; }, set(value) { fetchRelayJson = value; }, configurable: true },
  "probeRelayOriginNatively": { get() { return probeRelayOriginNatively; }, set(value) { probeRelayOriginNatively = value; }, configurable: true },
  "relayProbeInFlight": { get() { return relayProbeInFlight; }, set() { throw new TypeError('Assignment to constant variable relayProbeInFlight.'); }, configurable: true },
  "relayProbeRecent": { get() { return relayProbeRecent; }, set() { throw new TypeError('Assignment to constant variable relayProbeRecent.'); }, configurable: true },
  "RELAY_PROBE_REUSE_MS": { get() { return RELAY_PROBE_REUSE_MS; }, set() { throw new TypeError('Assignment to constant variable RELAY_PROBE_REUSE_MS.'); }, configurable: true },
  "probeRelayOrigin": { get() { return probeRelayOrigin; }, set(value) { probeRelayOrigin = value; }, configurable: true },
  "probeRelayOriginOnce": { get() { return probeRelayOriginOnce; }, set(value) { probeRelayOriginOnce = value; }, configurable: true },
  "isLocalRelayOrigin": { get() { return isLocalRelayOrigin; }, set(value) { isLocalRelayOrigin = value; }, configurable: true },
  "isPlaintextPublicRelay": { get() { return isPlaintextPublicRelay; }, set(value) { isPlaintextPublicRelay = value; }, configurable: true },
  "localDiscoveryCandidates": { get() { return localDiscoveryCandidates; }, set(value) { localDiscoveryCandidates = value; }, configurable: true },
  "firstAnsweringRelay": { get() { return firstAnsweringRelay; }, set(value) { firstAnsweringRelay = value; }, configurable: true },
  "plaintextOnlyRelayHost": { get() { return plaintextOnlyRelayHost; }, set(value) { plaintextOnlyRelayHost = value; }, configurable: true },
  "discoverLocalRelayServer": { get() { return discoverLocalRelayServer; }, set(value) { discoverLocalRelayServer = value; }, configurable: true },
  "upgradePlaintextRelay": { get() { return upgradePlaintextRelay; }, set(value) { upgradePlaintextRelay = value; }, configurable: true },
  "relayIdFromPublicKey": { get() { return relayIdFromPublicKey; }, set(value) { relayIdFromPublicKey = value; }, configurable: true },
  "formatRelayId": { get() { return formatRelayId; }, set(value) { formatRelayId = value; }, configurable: true },
  "verifiedRelayIdentity": { get() { return verifiedRelayIdentity; }, set(value) { verifiedRelayIdentity = value; }, configurable: true },
  "relayPinFor": { get() { return relayPinFor; }, set(value) { relayPinFor = value; }, configurable: true },
  "recordRelayPin": { get() { return recordRelayPin; }, set(value) { recordRelayPin = value; }, configurable: true },
  "acceptRelayPin": { get() { return acceptRelayPin; }, set(value) { acceptRelayPin = value; }, configurable: true },
  "applyRelayIdentity": { get() { return applyRelayIdentity; }, set(value) { applyRelayIdentity = value; }, configurable: true },
  "promptRelayPinChange": { get() { return promptRelayPinChange; }, set(value) { promptRelayPinChange = value; }, configurable: true },
  "renderRelayIdentityRow": { get() { return renderRelayIdentityRow; }, set(value) { renderRelayIdentityRow = value; }, configurable: true },
  "myHomeRelay": { get() { return myHomeRelay; }, set(value) { myHomeRelay = value; }, configurable: true },
  "TRANSIT_VERSION": { get() { return TRANSIT_VERSION; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_VERSION.'); }, configurable: true },
  "TRANSIT_AAD": { get() { return TRANSIT_AAD; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_AAD.'); }, configurable: true },
  "TRANSIT_PAD_BUCKET": { get() { return TRANSIT_PAD_BUCKET; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_PAD_BUCKET.'); }, configurable: true },
  "TRANSIT_LENGTH_PREFIX": { get() { return TRANSIT_LENGTH_PREFIX; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_LENGTH_PREFIX.'); }, configurable: true },
  "TRANSIT_DEFAULT_TTL_MS": { get() { return TRANSIT_DEFAULT_TTL_MS; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_DEFAULT_TTL_MS.'); }, configurable: true },
  "TRANSIT_SEAL_INFO": { get() { return TRANSIT_SEAL_INFO; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_SEAL_INFO.'); }, configurable: true },
  "TRANSIT_MAX_INNER_BYTES": { get() { return TRANSIT_MAX_INNER_BYTES; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_MAX_INNER_BYTES.'); }, configurable: true },
  "transitAadFor": { get() { return transitAadFor; }, set(value) { transitAadFor = value; }, configurable: true },
  "padTransitBody": { get() { return padTransitBody; }, set(value) { padTransitBody = value; }, configurable: true },
  "unpadTransitBody": { get() { return unpadTransitBody; }, set(value) { unpadTransitBody = value; }, configurable: true },
  "transitSealKey": { get() { return transitSealKey; }, set(value) { transitSealKey = value; }, configurable: true },
  "relayKeyMatchesId": { get() { return relayKeyMatchesId; }, set(value) { relayKeyMatchesId = value; }, configurable: true },
  "sealTransitEnvelope": { get() { return sealTransitEnvelope; }, set(value) { sealTransitEnvelope = value; }, configurable: true },
  "openTransitEnvelope": { get() { return openTransitEnvelope; }, set(value) { openTransitEnvelope = value; }, configurable: true },
  "TURN_ORIGIN_MANUAL": { get() { return TURN_ORIGIN_MANUAL; }, set() { throw new TypeError('Assignment to constant variable TURN_ORIGIN_MANUAL.'); }, configurable: true },
  "turnConfigIsUserOwned": { get() { return turnConfigIsUserOwned; }, set(value) { turnConfigIsUserOwned = value; }, configurable: true },
  "adoptRelayTurnConfig": { get() { return adoptRelayTurnConfig; }, set(value) { adoptRelayTurnConfig = value; }, configurable: true },
  "importedTurnOrigin": { get() { return importedTurnOrigin; }, set(value) { importedTurnOrigin = value; }, configurable: true },
  "turnConfigIsForAnotherRelay": { get() { return turnConfigIsForAnotherRelay; }, set(value) { turnConfigIsForAnotherRelay = value; }, configurable: true },
  "TURN_REFRESH_MIN_MS": { get() { return TURN_REFRESH_MIN_MS; }, set() { throw new TypeError('Assignment to constant variable TURN_REFRESH_MIN_MS.'); }, configurable: true },
  "lastForcedTurnRefresh": { get() { return lastForcedTurnRefresh; }, set(value) { lastForcedTurnRefresh = value; }, configurable: true },
  "hydrateRelayTurnConfig": { get() { return hydrateRelayTurnConfig; }, set(value) { hydrateRelayTurnConfig = value; }, configurable: true },
  "applyRelayDiscoveryResult": { get() { return applyRelayDiscoveryResult; }, set(value) { applyRelayDiscoveryResult = value; }, configurable: true },
  "relayRedialTimer": { get() { return relayRedialTimer; }, set(value) { relayRedialTimer = value; }, configurable: true },
  "relayRedialStep": { get() { return relayRedialStep; }, set(value) { relayRedialStep = value; }, configurable: true },
  "scheduleRelayRedial": { get() { return scheduleRelayRedial; }, set(value) { scheduleRelayRedial = value; }, configurable: true },
  "ensureRelayTransportReady": { get() { return ensureRelayTransportReady; }, set(value) { ensureRelayTransportReady = value; }, configurable: true },
  "registerChatPush": { get() { return registerChatPush; }, set(value) { registerChatPush = value; }, configurable: true },
  "identityCreatedAt": { get() { return identityCreatedAt; }, set(value) { identityCreatedAt = value; }, configurable: true },
  "identityPayload": { get() { return identityPayload; }, set(value) { identityPayload = value; }, configurable: true },
  "utf8_to_b64": { get() { return utf8_to_b64; }, set(value) { utf8_to_b64 = value; }, configurable: true },
  "b64_to_utf8": { get() { return b64_to_utf8; }, set(value) { b64_to_utf8 = value; }, configurable: true },
  "identityText": { get() { return identityText; }, set(value) { identityText = value; }, configurable: true },
  "IDENTITY_QR_PREFIX": { get() { return IDENTITY_QR_PREFIX; }, set() { throw new TypeError('Assignment to constant variable IDENTITY_QR_PREFIX.'); }, configurable: true },
  "identityQrText": { get() { return identityQrText; }, set(value) { identityQrText = value; }, configurable: true },
  "hexToBytes": { get() { return hexToBytes; }, set(value) { hexToBytes = value; }, configurable: true },
  "bytesToHex": { get() { return bytesToHex; }, set(value) { bytesToHex = value; }, configurable: true },
  "parseIdentityQrText": { get() { return parseIdentityQrText; }, set(value) { parseIdentityQrText = value; }, configurable: true },
  "parseIdentityText": { get() { return parseIdentityText; }, set(value) { parseIdentityText = value; }, configurable: true },
  "generateId": { get() { return generateId; }, set(value) { generateId = value; }, configurable: true },
  "getConversationKey": { get() { return getConversationKey; }, set(value) { getConversationKey = value; }, configurable: true },
  "isSelfPeerRecord": { get() { return isSelfPeerRecord; }, set(value) { isSelfPeerRecord = value; }, configurable: true },
  "getPeerHistoryKey": { get() { return getPeerHistoryKey; }, set(value) { getPeerHistoryKey = value; }, configurable: true },
  "findPeerByConversationKey": { get() { return findPeerByConversationKey; }, set(value) { findPeerByConversationKey = value; }, configurable: true },
  "buildProfileDraft": { get() { return buildProfileDraft; }, set(value) { buildProfileDraft = value; }, configurable: true },
  "takeRelayAway": { get() { return takeRelayAway; }, set(value) { takeRelayAway = value; }, configurable: true },
  "syncProfileDraftFromInputs": { get() { return syncProfileDraftFromInputs; }, set(value) { syncProfileDraftFromInputs = value; }, configurable: true },
  "syncChatToggleStates": { get() { return syncChatToggleStates; }, set(value) { syncChatToggleStates = value; }, configurable: true },
  "handleConnectionToggleChange": { get() { return handleConnectionToggleChange; }, set(value) { handleConnectionToggleChange = value; }, configurable: true },
});
