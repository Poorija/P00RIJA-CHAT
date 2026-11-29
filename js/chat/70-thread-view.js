/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* What of a conversation is on the screen.
 *
 * Three things live here, and they are one subject. Which messages are drawn:
 * the newest screenfuls, more as the reader scrolls up, and no more than a
 * fixed number at once, so a conversation of any length costs what a short one
 * does. How they are redrawn: only what changed is replaced, and a picture, a
 * video or a moving sticker that is still the same one is carried across, so it
 * goes on playing. And what is let go: the pictures of messages far from the
 * screen are given back, and read from this device again when they return. */

/* ---- 1. which messages ------------------------------------------------- */

const THREAD_STEP = 40;
/* Distance from an edge, in pixels, at which the next batch is drawn. */
const THREAD_LOAD_EDGE_PX = 900;
const threadInitialSize = () => (isCompactChatLayout() ? 60 : 100);
const threadMaxSize = () => (isCompactChatLayout() ? 240 : 480);

/* `startId` and `endId` name the first and last message drawn, so the window
   stays on the same messages while others arrive or are deleted. No `endId`:
   the window ends at the newest message and follows it. */
const threadView = { key: '', size: 0, startId: '', endId: '', start: 0, end: 0, ids: [], focus: '' };

function resetThreadView(key) {
  Object.assign(threadView, { key, size: threadInitialSize(), startId: '', endId: '', start: 0, end: 0, ids: [], focus: '' });
}

/* The part of `history` to draw. `atBottom`: the reader is at the newest
   message; `ownNewest`: a message of theirs has just been added. */
function threadSlice(key, history, { atBottom = true, ownNewest = false, trim = false, query = '' } = {}) {
  if (threadView.key !== key) resetThreadView(key);
  const total = history.length;
  const initial = threadInitialSize();
  const max = threadMaxSize();
  if (query) {
    /* A search shows the neighbourhood of what it found; a short thread whole. */
    if (total <= max) return history;
    const hit = history.findIndex((entry) => messageMatchesSearch(entry, query));
    const from = Math.max(0, (hit < 0 ? total - max : hit - THREAD_STEP));
    return history.slice(from, from + max);
  }
  if (ownNewest) threadView.endId = '';
  let end = total;
  if (threadView.endId) {
    const at = history.findIndex((entry) => entry.id === threadView.endId);
    if (at >= 0) end = at + 1; else threadView.endId = '';
  }
  let size = threadView.size || initial;
  if (!threadView.endId) {
    /* Back at the newest message after reading far up: what was loaded for the
       reading is let go. */
    if (atBottom && trim && size > initial) size = initial;
    else if (!atBottom && threadView.startId) {
      /* Reading higher up while messages arrive: the first one drawn stays. */
      const first = history.findIndex((entry) => entry.id === threadView.startId);
      if (first >= 0) size = Math.max(size, end - first);
    }
  }
  size = Math.max(initial, Math.min(size, max));
  const start = Math.max(0, end - size);
  threadView.size = size;
  threadView.start = start;
  threadView.end = end;
  threadView.startId = history[start]?.id || '';
  threadView.ids = history.map((entry) => entry.id);
  return history.slice(start, end);
}

/* Older messages: the window grows upward, and past its limit slides. */
function loadOlderMessages() {
  if (threadView.start <= 0) return false;
  const max = threadMaxSize();
  if (threadView.size + THREAD_STEP <= max) {
    threadView.size += THREAD_STEP;
    threadView.startId = '';
  } else {
    const end = Math.max(max, threadView.end - THREAD_STEP);
    threadView.size = max;
    threadView.endId = end >= threadView.ids.length ? '' : threadView.ids[end - 1];
    threadView.startId = '';
  }
  return true;
}
function loadNewerMessages() {
  if (!threadView.endId) return false;
  const end = threadView.end + THREAD_STEP;
  threadView.endId = end >= threadView.ids.length ? '' : threadView.ids[end - 1];
  threadView.startId = '';
  return true;
}

/* Before a jump to a message: draw the part of the thread it is in. */
function showInThread(entryId) {
  const panel = document.getElementById('chatMessages');
  if (!panel || !entryId) return null;
  const find = () => panel.querySelector(`.chat-message-bubble[data-id="${CSS.escape(entryId)}"]`);
  if (find()) return find();
  const history = chatState.history[chatState.activeConversationId] || [];
  const at = history.findIndex((entry) => entry.id === entryId);
  if (at < 0) return null;
  const end = Math.min(history.length, at + THREAD_STEP);
  threadView.key = chatState.activeConversationId;
  threadView.size = Math.max(threadInitialSize(), Math.min(threadMaxSize(), end - at + THREAD_STEP));
  threadView.endId = end >= history.length ? '' : history[end - 1].id;
  threadView.startId = '';
  threadView.focus = entryId;
  renderMessages();
  return find();
}

let threadEdgeQueued = false;
function checkThreadEdges(panel) {
  if (!panel || chatState.searchQuery.trim() || threadView.key !== chatState.activeConversationId) return;
  const nearTop = panel.scrollTop < THREAD_LOAD_EDGE_PX;
  const nearBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < THREAD_LOAD_EDGE_PX;
  if (nearTop && loadOlderMessages()) renderMessages();
  else if (nearBottom && loadNewerMessages()) renderMessages();
}
document.addEventListener('scroll', (event) => {
  if (event.target?.id !== 'chatMessages' || threadEdgeQueued) return;
  threadEdgeQueued = true;
  requestAnimationFrame(() => {
    threadEdgeQueued = false;
    checkThreadEdges(document.getElementById('chatMessages'));
  });
}, { capture: true, passive: true });

/* A window shorter than the pane cannot be scrolled to ask for more. */
function fillThreadPane(panel) {
  if (!panel || threadView.start <= 0 || !panel.clientHeight) return;
  if (panel.scrollHeight <= panel.clientHeight + 4 && loadOlderMessages()) window.setTimeout(renderMessages, 0);
}

/* ---- 2. redrawing ------------------------------------------------------ */

const THREAD_MEDIA = 'img, video, audio, canvas, [data-lottie-src], .modern-audio-player';
const threadMediaKey = (node) => `${node.tagName}|${node.getAttribute('data-lottie-src') || node.getAttribute('data-audio-id') || node.getAttribute('src') || node.getAttribute('data-lazy-src') || ''}|${node.getAttribute('data-audio-url') || ''}`;
const threadSignature = (node) => node.outerHTML.replace(/ is-fresh/g, '');
function threadNodeKey(node, index) {
  if (node.dataset?.id) return `m:${node.dataset.id}`;
  if (node.classList?.contains('chat-album')) return `a:${node.querySelector('[data-id]')?.dataset.id || index}`;
  return `o:${node.className}:${index}`;
}
/* The pictures of a bubble that is being replaced, moved into the new one. */
function carryThreadMedia(from, to) {
  const kept = Array.from(from.querySelectorAll(THREAD_MEDIA));
  if (!kept.length) return;
  to.querySelectorAll(THREAD_MEDIA).forEach((fresh) => {
    const key = threadMediaKey(fresh);
    const at = kept.findIndex((old) => threadMediaKey(old) === key);
    if (at < 0) return;
    const [old] = kept.splice(at, 1);
    if (old.className !== fresh.className && !old.matches('[data-lottie-src], .modern-audio-player')) old.className = fresh.className;
    fresh.replaceWith(old);
  });
}
/* Marks put on a bubble after it was drawn (its toolbar opened, picked, a
   search hit). A bubble that is kept takes them from the new drawing, as a
   replaced one does; otherwise a toolbar once opened never closes. */
const THREAD_STATE_CLASSES = ['selected', 'is-selected', 'is-selectable', 'toolbar-below'];
/* The drawing is built where nothing loads, and what goes on the page is made
   anew in the page, never moved into it: Safari on an iPhone plays a video that
   was built elsewhere and moved in, and does not paint it — every video sticker
   and every video message showed as an empty space. */
function threadNodeForPage(staged) {
  const node = document.importNode(staged, true);
  /* A copy takes the attribute and not the state, and only a muted video may
     start by itself. */
  const media = node.matches('video, audio') ? [node] : Array.from(node.querySelectorAll('video, audio'));
  media.filter((item) => item.hasAttribute('muted')).forEach((item) => { item.defaultMuted = true; item.muted = true; });
  return node;
}
/* Makes `parent`'s children those of `staged`, keeping every node that has not
   changed where it is. */
function patchThread(parent, staged) {
  const live = new Map();
  Array.from(parent.children).forEach((node, index) => live.set(node.__threadKey || threadNodeKey(node, index), node));
  const next = Array.from(staged.children);
  next.forEach((fresh, index) => {
    const key = threadNodeKey(fresh, index);
    const signature = threadSignature(fresh);
    const old = live.get(key);
    let node = fresh;
    if (old && old.__threadSig === signature) {
      node = old;
      THREAD_STATE_CLASSES.forEach((name) => old.classList.toggle(name, fresh.classList.contains(name)));
    } else if (old && fresh.classList.contains('chat-album') && old.classList.contains('chat-album')) {
      /* An album that gained a picture keeps the ones it had. */
      Array.from(fresh.attributes).forEach((attribute) => old.setAttribute(attribute.name, attribute.value));
      patchThread(old, fresh);
      node = old;
    } else {
      node = threadNodeForPage(fresh);
      if (old) carryThreadMedia(old, node);
    }
    node.__threadSig = signature;
    node.__threadKey = key;
    if (old) live.delete(key);
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null);
    if (old && old !== node) old.remove();
  });
  while (parent.children.length > next.length) parent.lastElementChild.remove();
  Array.from(parent.childNodes).forEach((child) => { if (child.nodeType !== Node.ELEMENT_NODE) child.remove(); });
}
function drawThread(panel, html) {
  /* Built in a document of its own, where a picture in it loads nothing. */
  const holder = document.createElement('template').content.ownerDocument.createElement('div');
  holder.innerHTML = html;
  if (typeof groupAlbumBubbles === 'function') groupAlbumBubbles(holder);
  patchThread(panel, holder);
}

/* ---- 3. what is let go -------------------------------------------------- */

/* Pictures, videos and voice notes held ready at once. Beyond it, those of
   messages that are not drawn are given back; the vault keeps the file, and it
   is read again when the message returns to the screen. */
const mediaUrlLimit = () => (isCompactChatLayout() ? 80 : 240);
let mediaReleaseTimer = null;
async function releaseOffscreenMedia() {
  if (chatState.mediaUrls.size <= mediaUrlLimit()) return 0;
  const stored = await mediaVaultIds();
  const keep = new Set();
  document.querySelectorAll('[data-id]').forEach((node) => keep.add(node.dataset.id));
  const entries = new Map();
  Object.values(chatState.history).forEach((list) => (list || []).forEach((entry) => { if (entry?.downloadUrl) entries.set(entry.id, entry); }));
  const openViewer = document.querySelector('.chat-photo-viewer:not(.hidden), .chat-media-viewer:not(.hidden)');
  let released = 0;
  for (const [id, url] of Array.from(chatState.mediaUrls)) {
    if (chatState.mediaUrls.size <= mediaUrlLimit()) break;
    /* The only copy of a file the vault does not hold is never given back. */
    if (keep.has(id) || !stored.has(id)) continue;
    if (openViewer && openViewer.querySelector(`[src="${CSS.escape(url)}"]`)) continue;
    const player = audioPlayers.get(id);
    if (player?.isPlaying) continue;
    if (player) { player.audio.removeAttribute('src'); player.audio.load(); audioPlayers.delete(id); }
    const entry = entries.get(id);
    if (entry && entry.downloadUrl === url) entry.downloadUrl = '';
    chatState.mediaUrls.delete(id);
    URL.revokeObjectURL(url);
    released += 1;
  }
  return released;
}
function scheduleMediaRelease() {
  if (mediaReleaseTimer) return;
  mediaReleaseTimer = window.setTimeout(() => {
    mediaReleaseTimer = null;
    releaseOffscreenMedia().catch((error) => console.warn('[Media] could not give pictures back:', error?.message || error));
  }, 1500);
}
/* Asked for the one just drawn: moved to the back of the queue to be let go. */
function touchThreadMedia(entries) {
  entries.forEach((entry) => {
    const url = chatState.mediaUrls.get(entry.id);
    if (!url) return;
    chatState.mediaUrls.delete(entry.id);
    chatState.mediaUrls.set(entry.id, url);
  });
}

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "THREAD_STEP": { get() { return THREAD_STEP; }, set() { throw new TypeError('Assignment to constant variable THREAD_STEP.'); }, configurable: true },
  "THREAD_LOAD_EDGE_PX": { get() { return THREAD_LOAD_EDGE_PX; }, set() { throw new TypeError('Assignment to constant variable THREAD_LOAD_EDGE_PX.'); }, configurable: true },
  "threadInitialSize": { get() { return threadInitialSize; }, set() { throw new TypeError('Assignment to constant variable threadInitialSize.'); }, configurable: true },
  "threadMaxSize": { get() { return threadMaxSize; }, set() { throw new TypeError('Assignment to constant variable threadMaxSize.'); }, configurable: true },
  "threadView": { get() { return threadView; }, set() { throw new TypeError('Assignment to constant variable threadView.'); }, configurable: true },
  "resetThreadView": { get() { return resetThreadView; }, set(value) { resetThreadView = value; }, configurable: true },
  "threadSlice": { get() { return threadSlice; }, set(value) { threadSlice = value; }, configurable: true },
  "loadOlderMessages": { get() { return loadOlderMessages; }, set(value) { loadOlderMessages = value; }, configurable: true },
  "loadNewerMessages": { get() { return loadNewerMessages; }, set(value) { loadNewerMessages = value; }, configurable: true },
  "showInThread": { get() { return showInThread; }, set(value) { showInThread = value; }, configurable: true },
  "threadEdgeQueued": { get() { return threadEdgeQueued; }, set(value) { threadEdgeQueued = value; }, configurable: true },
  "checkThreadEdges": { get() { return checkThreadEdges; }, set(value) { checkThreadEdges = value; }, configurable: true },
  "fillThreadPane": { get() { return fillThreadPane; }, set(value) { fillThreadPane = value; }, configurable: true },
  "THREAD_MEDIA": { get() { return THREAD_MEDIA; }, set() { throw new TypeError('Assignment to constant variable THREAD_MEDIA.'); }, configurable: true },
  "threadMediaKey": { get() { return threadMediaKey; }, set() { throw new TypeError('Assignment to constant variable threadMediaKey.'); }, configurable: true },
  "threadSignature": { get() { return threadSignature; }, set() { throw new TypeError('Assignment to constant variable threadSignature.'); }, configurable: true },
  "threadNodeKey": { get() { return threadNodeKey; }, set(value) { threadNodeKey = value; }, configurable: true },
  "carryThreadMedia": { get() { return carryThreadMedia; }, set(value) { carryThreadMedia = value; }, configurable: true },
  "THREAD_STATE_CLASSES": { get() { return THREAD_STATE_CLASSES; }, set() { throw new TypeError('Assignment to constant variable THREAD_STATE_CLASSES.'); }, configurable: true },
  "threadNodeForPage": { get() { return threadNodeForPage; }, set(value) { threadNodeForPage = value; }, configurable: true },
  "patchThread": { get() { return patchThread; }, set(value) { patchThread = value; }, configurable: true },
  "drawThread": { get() { return drawThread; }, set(value) { drawThread = value; }, configurable: true },
  "mediaUrlLimit": { get() { return mediaUrlLimit; }, set() { throw new TypeError('Assignment to constant variable mediaUrlLimit.'); }, configurable: true },
  "mediaReleaseTimer": { get() { return mediaReleaseTimer; }, set(value) { mediaReleaseTimer = value; }, configurable: true },
  "releaseOffscreenMedia": { get() { return releaseOffscreenMedia; }, set(value) { releaseOffscreenMedia = value; }, configurable: true },
  "scheduleMediaRelease": { get() { return scheduleMediaRelease; }, set(value) { scheduleMediaRelease = value; }, configurable: true },
  "touchThreadMedia": { get() { return touchThreadMedia; }, set(value) { touchThreadMedia = value; }, configurable: true },
});
