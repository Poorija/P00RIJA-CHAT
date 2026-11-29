/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A message's menu: the reactions, and reply, copy, forward, pin, delete.
 *
 * A finger held on a message selects it (as in Telegram, and never the page's
 * own text) and opens this; more messages are picked by tapping them, which
 * puts the menu away. A right click opens it without selecting. In an album,
 * the reaction and the action are for the picture pressed or for the whole
 * album, chosen at the top. */

let messageMenu = null;
/* The click that ends a press belongs to the press. */
let messageHeldUntil = 0;

function albumIdsOf(bubble) {
  const album = bubble?.closest('.chat-album');
  return album ? Array.from(album.querySelectorAll(':scope > .chat-message-bubble[data-id]'), (node) => node.dataset.id) : [];
}
function threadEntry(entryId) {
  return (chatState.history[chatState.activeConversationId] || []).find((entry) => entry.id === entryId) || null;
}
const liveBubble = (entryId) => document.querySelector(`#chatMessages .chat-message-bubble[data-id="${CSS.escape(entryId)}"]`);

/* ---- reactions to a whole album ----------------------------------------- */

/* Kept on the album's first message, apart from that picture's own. */
function applyAlbumReaction(entry, reaction, reactorId = currentReactorId()) {
  if (!entry || !reactorId) return;
  const reactions = entry.albumReactions && typeof entry.albumReactions === 'object' ? { ...entry.albumReactions } : {};
  if (!reaction) delete reactions[reactorId];
  else reactions[reactorId] = reaction;
  entry.albumReactions = reactions;
}
function reactToAlbum(entryId, emoji) {
  const conversation = getActiveConversation();
  const entry = threadEntry(entryId);
  if (!entry) return;
  const reactorId = currentReactorId();
  const next = (entry.albumReactions || {})[reactorId] === emoji ? '' : emoji;
  if (next) spawnReactionAnimation(next, entryId);
  applyAlbumReaction(entry, next, reactorId);
  if (conversation && !conversation.type) {
    relaySessionEvent(conversation, {
      type: 'reaction',
      messageId: entryId,
      album: true,
      reaction: next,
      reactorId,
      clientId: chatState.clientId || '',
      peerId: chatState.peerId || '',
      fingerprint: chatState.identity?.fingerprint || '',
      createdAt: new Date().toISOString(),
    });
  }
  storeHistory();
  renderPeers();
  renderMessages();
}
/* Called as an album is put together (64-photos.js groupAlbumBubbles). */
function appendAlbumReactions(album) {
  const first = album.querySelector(':scope > .chat-message-bubble[data-id]');
  const entry = first ? threadEntry(first.dataset.id) : null;
  const tally = new Map();
  Object.values(entry?.albumReactions || {}).forEach((emoji) => { if (emoji) tally.set(emoji, (tally.get(emoji) || 0) + 1); });
  if (!tally.size) return;
  const mine = entry.albumReactions[currentReactorId()] || '';
  const row = document.createElement('div');
  row.className = 'chat-album-reactions';
  row.innerHTML = Array.from(tally, ([emoji, count]) => `<button type="button" class="chat-reaction-chip ${mine === emoji ? 'active' : ''}" data-chat-album-reaction="${app().escapeHTML(entry.id)}" data-reaction="${app().escapeHTML(emoji)}"><span>${app().escapeHTML(emoji)}</span>${count > 1 ? `<span class="chat-reaction-count">${count}</span>` : ''}</button>`).join('');
  album.appendChild(row);
}
document.addEventListener('click', (event) => {
  const chip = event.target.closest?.('[data-chat-album-reaction]');
  if (!chip) return;
  event.preventDefault();
  event.stopPropagation();
  if (!chatState.selectionMode) reactToAlbum(chip.dataset.chatAlbumReaction, chip.dataset.reaction);
}, true);

/* ---- the menu ----------------------------------------------------------- */

function closeMessageMenu() {
  if (!messageMenu) return;
  messageMenu.host.remove();
  messageMenu = null;
}
function messageMenuActions(bubble, entry) {
  const actions = typeof focusActionsFor === 'function' ? focusActionsFor(bubble) : [];
  if (entry && isMediaEntry(entry) && !entry.viewOnce && entry.downloadUrl) {
    actions.unshift({ save: true, icon: 'fas fa-download', label: t('ذخیره روی دستگاه', 'Save to device') });
  }
  actions.push({ select: true, icon: 'far fa-circle-check', label: t('انتخاب پیام‌ها', 'Select messages') });
  return actions;
}
function messageMenuHtml() {
  const { entryId, album, scope, actions, more } = messageMenu;
  const entry = threadEntry(entryId);
  const wholeAlbum = scope === 'album';
  const target = wholeAlbum ? threadEntry(album[0]) : entry;
  const mine = wholeAlbum ? (target?.albumReactions || {})[currentReactorId()] || '' : normalizeMessageReactions(target)[currentReactorId()] || '';
  const canReact = ['in', 'out'].includes(entry?.direction);
  const quick = CHAT_REACTION_GROUPS[0].emojis.slice(0, 7);
  const emojis = more ? CHAT_REACTION_GROUPS.flatMap((group) => group.emojis) : quick;
  const preview = wholeAlbum
    ? t(`آلبوم ${album.length} موردی`, `Album of ${album.length}`)
    : ((typeof plainMessageText === 'function' ? plainMessageText(entry?.text || '') : entry?.text) || entry?.caption || (typeof mediaEntryLabel === 'function' ? mediaEntryLabel(entry) : '') || entry?.name || '');
  return `
    ${album.length > 1 ? `<div class="msg-menu-scope" role="tablist">
      <button type="button" role="tab" data-menu-scope="item" class="${wholeAlbum ? '' : 'is-on'}" aria-selected="${!wholeAlbum}">${app().escapeHTML(t('همین مورد', 'This one'))}</button>
      <button type="button" role="tab" data-menu-scope="album" class="${wholeAlbum ? 'is-on' : ''}" aria-selected="${wholeAlbum}">${app().escapeHTML(t('کل آلبوم', 'Whole album'))}</button>
    </div>` : ''}
    ${canReact ? `<div class="msg-menu-reactions ${more ? 'is-all' : ''}">
      ${emojis.map((emoji) => `<button type="button" data-menu-react="${app().escapeHTML(emoji)}" class="${mine === emoji ? 'is-mine' : ''}">${emoji}</button>`).join('')}
      ${more ? '' : `<button type="button" data-menu-more aria-label="${app().escapeHTML(t('ری‌اکشن‌های بیشتر', 'More reactions'))}"><i class="fas fa-plus"></i></button>`}
    </div>` : ''}
    ${preview ? `<div class="msg-menu-preview" dir="auto">${app().escapeHTML(String(preview).slice(0, 120))}</div>` : ''}
    <div class="msg-menu-actions">
      ${actions.map((action, index) => `<button type="button" data-menu-act="${index}" class="${action.danger ? 'is-danger' : ''}"><i class="${app().escapeHTML(action.icon)}" aria-hidden="true"></i><span>${app().escapeHTML(action.label)}</span></button>`).join('')}
    </div>`;
}
function placeMessageMenu(point) {
  const card = messageMenu.host.querySelector('.msg-menu-card');
  const narrow = window.innerWidth < 700;
  messageMenu.host.classList.toggle('is-sheet', narrow);
  if (narrow || !point) return;
  const width = card.offsetWidth || 300;
  const height = card.offsetHeight || 320;
  card.style.left = `${Math.max(8, Math.min(point.x, window.innerWidth - width - 8))}px`;
  card.style.top = `${Math.max(8, Math.min(point.y, window.innerHeight - height - 8))}px`;
}
async function runMessageMenuAction(index) {
  const { entryId, album, scope, actions } = messageMenu;
  const action = actions[index];
  if (!action) return;
  const wholeAlbum = scope === 'album';
  if (action.select) {
    closeMessageMenu();
    if (!chatState.selectionMode) enterSelectionMode(entryId);
    if (wholeAlbum) album.forEach((id) => { if (!chatState.selectedMessages.has(id)) toggleMessageSelected(id); });
    return;
  }
  closeMessageMenu();
  if (action.save) {
    const ids = wholeAlbum ? album : [entryId];
    const files = [];
    for (const id of ids) {
      const entry = threadEntry(id);
      // eslint-disable-next-line no-await-in-loop
      const media = await readMessageMedia(id).catch(() => null);
      // eslint-disable-next-line no-await-in-loop
      const blob = media?.blob || (entry?.downloadUrl ? await fetch(entry.downloadUrl).then((r) => r.blob()).catch(() => null) : null);
      if (blob) files.push(new File([blob], entry?.name || `file-${id}`, { type: blob.type }));
    }
    if (chatState.selectionMode) exitSelectionMode();
    if (files.length) await saveFilesToDevice(files);
    return;
  }
  const kind = action.attribute || '';
  /* The whole album is forwarded or deleted the way picked messages are. */
  if (wholeAlbum && (kind === 'data-chat-forward-message' || kind === 'data-chat-delete-message')) {
    if (!chatState.selectionMode) enterSelectionMode(album[0]);
    album.forEach((id) => { if (!chatState.selectedMessages.has(id)) toggleMessageSelected(id); });
    document.getElementById(kind === 'data-chat-forward-message' ? 'chatSelectionForwardBtn' : 'chatSelectionDeleteBtn')?.click();
    return;
  }
  if (chatState.selectionMode) exitSelectionMode();
  /* The real button, in the real toolbar, of the bubble as it is now. */
  liveBubble(wholeAlbum ? album[0] : entryId)?.querySelector(`.chat-message-toolbar [${action.attribute}="${CSS.escape(wholeAlbum ? album[0] : action.value)}"]`)?.click();
}

/* `select`: a finger held it, so it is picked too. */
function openMessageMenu(bubble, { select = false, point = null } = {}) {
  const entryId = bubble?.dataset?.id;
  const entry = entryId ? threadEntry(entryId) : null;
  if (!entry || !['in', 'out'].includes(entry.direction)) {
    if (select && entryId && !chatState.selectionMode) enterSelectionMode(entryId);
    return false;
  }
  closeMessageMenu();
  closeReactionPopup?.();
  const album = albumIdsOf(bubble);
  if (select && !chatState.selectionMode) enterSelectionMode(entryId);
  const current = liveBubble(entryId) || bubble;
  const host = document.createElement('div');
  host.className = 'msg-menu';
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-label', t('گزینه‌های پیام', 'Message options'));
  const card = host.appendChild(document.createElement('div'));
  card.className = 'msg-menu-card';
  messageMenu = { host, entryId, album, scope: 'item', more: false, actions: messageMenuActions(current, entry) };
  host.querySelector('.msg-menu-card').innerHTML = messageMenuHtml();
  host.addEventListener('click', (event) => {
    event.stopPropagation();
    const redraw = () => { host.querySelector('.msg-menu-card').innerHTML = messageMenuHtml(); placeMessageMenu(point); };
    const scope = event.target.closest('[data-menu-scope]');
    if (scope) { messageMenu.scope = scope.dataset.menuScope; redraw(); return; }
    if (event.target.closest('[data-menu-more]')) { messageMenu.more = true; redraw(); return; }
    const react = event.target.closest('[data-menu-react]');
    if (react) {
      const { scope: now, album: ids, entryId: id } = messageMenu;
      closeMessageMenu();
      if (chatState.selectionMode) exitSelectionMode();
      if (now === 'album') reactToAlbum(ids[0], react.dataset.menuReact);
      else applyReactionFromPicker(id, react.dataset.menuReact);
      return;
    }
    const act = event.target.closest('[data-menu-act]');
    if (act) runMessageMenuAction(Number(act.dataset.menuAct)).catch((error) => console.warn('[Menu]', error));
  });
  document.body.appendChild(host);
  placeMessageMenu(point);
  return true;
}

/* A tap anywhere else puts the menu away; in selection that tap then picks. */
document.addEventListener('pointerdown', (event) => {
  if (messageMenu && !messageMenu.host.contains(event.target)) closeMessageMenu();
}, true);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMessageMenu(); });
window.addEventListener('poorija:lock', closeMessageMenu);

/* A right click on a message (a long press on Android raises this too, and the
   press has opened the menu already). Text that is selected keeps the
   browser's own menu, to copy a part of it. */
document.addEventListener('contextmenu', (event) => {
  const bubble = event.target.closest?.('#chatMessages .chat-message-bubble[data-id]');
  if (!bubble || event.target.closest('input, textarea')) return;
  if (String(window.getSelection?.() || '').trim() && event.pointerType !== 'touch') return;
  event.preventDefault();
  if (Date.now() < messageHeldUntil || messageMenu || chatState.selectionMode) return;
  openMessageMenu(bubble, { point: { x: event.clientX, y: event.clientY } });
});
/* The small button on a picture or a video, where a tap opens the picture. */
document.addEventListener('click', (event) => {
  const more = event.target.closest?.('[data-chat-media-more]');
  if (!more || chatState.selectionMode) return;
  event.preventDefault();
  event.stopPropagation();
  openMessageMenu(more.closest('.chat-message-bubble'), { point: { x: event.clientX, y: event.clientY } });
}, true);

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "messageMenu": { get() { return messageMenu; }, set(value) { messageMenu = value; }, configurable: true },
  "messageHeldUntil": { get() { return messageHeldUntil; }, set(value) { messageHeldUntil = value; }, configurable: true },
  "albumIdsOf": { get() { return albumIdsOf; }, set(value) { albumIdsOf = value; }, configurable: true },
  "threadEntry": { get() { return threadEntry; }, set(value) { threadEntry = value; }, configurable: true },
  "liveBubble": { get() { return liveBubble; }, set() { throw new TypeError('Assignment to constant variable liveBubble.'); }, configurable: true },
  "applyAlbumReaction": { get() { return applyAlbumReaction; }, set(value) { applyAlbumReaction = value; }, configurable: true },
  "reactToAlbum": { get() { return reactToAlbum; }, set(value) { reactToAlbum = value; }, configurable: true },
  "appendAlbumReactions": { get() { return appendAlbumReactions; }, set(value) { appendAlbumReactions = value; }, configurable: true },
  "closeMessageMenu": { get() { return closeMessageMenu; }, set(value) { closeMessageMenu = value; }, configurable: true },
  "messageMenuActions": { get() { return messageMenuActions; }, set(value) { messageMenuActions = value; }, configurable: true },
  "messageMenuHtml": { get() { return messageMenuHtml; }, set(value) { messageMenuHtml = value; }, configurable: true },
  "placeMessageMenu": { get() { return placeMessageMenu; }, set(value) { placeMessageMenu = value; }, configurable: true },
  "runMessageMenuAction": { get() { return runMessageMenuAction; }, set(value) { runMessageMenuAction = value; }, configurable: true },
  "openMessageMenu": { get() { return openMessageMenu; }, set(value) { openMessageMenu = value; }, configurable: true },
});
