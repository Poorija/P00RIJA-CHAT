/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The file manager: everything the app keeps on this device, on one page of its
 * own. Each item with a small picture of what it is and whom it was sent to or
 * came from; looked at, saved or deleted one at a time, or ticked and handled
 * together - saved, deleted, or packed into one .zip. By file, or by person.
 *
 * The rows are drawn a batch at a time as the page is scrolled, so a phone with
 * thousands of files lists every one of them. */

const FILES_BATCH = 60;
/* Above this, packing on a phone is likely to run the page out of memory. */
const FILES_ZIP_WARN = 300 * 1024 * 1024;
const fileThumbs = new Map();
let fileThumbWatcher = null;
let fileMoreWatcher = null;

function fileManagerState() {
  chatState.fileManager = chatState.fileManager || {};
  const state = chatState.fileManager;
  state.category = state.category || 'all';
  state.query = state.query || '';
  state.sort = state.sort || 'recent';
  state.view = state.view || 'files';
  state.person = state.person || '';
  state.shown = state.shown || FILES_BATCH;
  if (!(state.selected instanceof Set)) state.selected = new Set();
  return state;
}

/* Who each stored file went to or came from, read from the conversations. */
function fileOwners() {
  const owners = new Map();
  Object.entries(chatState.history || {}).forEach(([conversationId, list]) => {
    (list || []).forEach((entry) => {
      if (entry?.id && isMediaEntry(entry)) owners.set(entry.id, { conversationId, entry });
    });
  });
  return owners;
}
function fileConversation(conversationId) {
  const record = allConversationRecords().find((item) => getConversationKey(item) === conversationId) || null;
  const name = record?.name || record?.username || conversationLabelFor(conversationId) || t('گفتگوی حذف‌شده', 'Deleted chat');
  return { id: conversationId, record, name, avatar: record?.avatarData || '', group: record?.type === 'group' };
}
function fileAvatarHtml(who, size = '') {
  return `<span class="fm-avatar ${size}">${who.avatar
    ? `<img src="${app().escapeHTML(safeMediaUrl(who.avatar) || '')}" alt="">`
    : app().escapeHTML(initials(who.name))}</span>`;
}
/* "To Sara", "From Sara", or, in a group, "From Ali · Friends". */
function fileWhoText(file, owners) {
  if (!file.conversationId) return '';
  const owner = owners.get(file.id) || (file.usedBy ? owners.get(file.usedBy) : null);
  const where = fileConversation(file.conversationId);
  if (!owner) return where.name;
  if (owner.entry.direction === 'out') return t(`ارسال‌شده به ${where.name}`, `Sent to ${where.name}`);
  const sender = where.group ? (messageSenderLabel(owner.entry, where.record) || where.name) : where.name;
  return where.group
    ? t(`دریافت‌شده از ${sender} · ${where.name}`, `From ${sender} · ${where.name}`)
    : t(`دریافت‌شده از ${sender}`, `From ${sender}`);
}
const fileCategory = (file) => FILE_CATEGORIES.find((item) => item.id === file.category) || FILE_CATEGORIES[3];
const fileDate = (file) => (file.createdAt ? new Date(file.createdAt).toLocaleDateString(language() === 'fa' ? 'fa-IR' : 'en-GB') : '');

function filesShown(files) {
  const state = fileManagerState();
  const query = state.query.trim().toLowerCase();
  const owners = chatState.fileOwners || new Map();
  return files
    .filter((file) => !state.person || file.conversationId === state.person)
    .filter((file) => state.category === 'all' || file.category === state.category)
    .filter((file) => !query || file.name.toLowerCase().includes(query) || fileWhoText(file, owners).toLowerCase().includes(query))
    .sort((a, b) => (state.sort === 'size' ? b.size - a.size : b.createdAt - a.createdAt));
}

function fileRowHtml(file, owners) {
  const state = fileManagerState();
  const category = fileCategory(file);
  const who = fileWhoText(file, owners);
  const owner = file.conversationId ? fileConversation(file.conversationId) : null;
  const id = app().escapeHTML(file.id);
  const thumb = fileThumbs.get(file.id);
  return `<div class="chat-files-row fm-row ${state.selected.has(file.id) ? 'is-picked' : ''}" data-file-id="${id}" data-file-source="${file.source}">
    <label class="fm-check"><input type="checkbox" data-file-pick="${id}" ${state.selected.has(file.id) ? 'checked' : ''} aria-label="${app().escapeHTML(t(`انتخاب ${file.name}`, `Select ${file.name}`))}"></label>
    <button type="button" class="fm-thumb" data-file-open="${id}" aria-label="${app().escapeHTML(t('دیدن', 'View'))}" style="--fm-kind:${category.color}" ${thumb === undefined ? `data-file-thumb="${id}"` : ''}>
      ${thumb ? `<img src="${thumb}" alt="">` : `<i class="fas ${category.icon}"></i>`}
      ${file.category === 'video' ? '<i class="fas fa-play fm-thumb-play"></i>' : ''}
    </button>
    <span class="chat-files-meta fm-meta">
      <b dir="auto">${app().escapeHTML(file.name)}${file.count ? ` · ${file.count} ${app().escapeHTML(t('استیکر', 'stickers'))}` : ''}</b>
      <i>${app().escapeHTML([formatVaultBytes(file.size), fileDate(file)].filter(Boolean).join(' · '))}</i>
      ${who ? `<span class="fm-who">${fileAvatarHtml(owner, 'is-tiny')}<span dir="auto">${app().escapeHTML(who)}</span></span>` : ''}
    </span>
    <span class="fm-actions">
      <button type="button" data-file-open="${id}" title="${app().escapeHTML(t('دیدن', 'View'))}"><i class="fas fa-eye"></i></button>
      <button type="button" data-file-save="${id}" title="${app().escapeHTML(t('ذخیره روی دستگاه', 'Save to device'))}"><i class="fas fa-download"></i></button>
      <button type="button" class="is-danger" data-file-delete="${id}" title="${app().escapeHTML(t('حذف', 'Delete'))}"><i class="fas fa-trash"></i></button>
    </span>
  </div>`;
}

function filePeopleHtml(files) {
  const people = new Map();
  files.forEach((file) => {
    if (!file.conversationId) return;
    const row = people.get(file.conversationId) || { count: 0, size: 0, latest: 0 };
    row.count += 1;
    row.size += file.size;
    row.latest = Math.max(row.latest, file.createdAt);
    people.set(file.conversationId, row);
  });
  const query = fileManagerState().query.trim().toLowerCase();
  const list = Array.from(people, ([id, row]) => ({ ...fileConversation(id), ...row }))
    .filter((person) => !query || person.name.toLowerCase().includes(query))
    .sort((a, b) => (fileManagerState().sort === 'size' ? b.size - a.size : b.latest - a.latest));
  if (!list.length) return `<div class="chat-files-empty">${app().escapeHTML(t('هنوز فایلی در گفتگوها نیست.', 'No files in any chat yet.'))}</div>`;
  return list.map((person) => `<button type="button" class="fm-person" data-files-person="${app().escapeHTML(person.id)}">
    ${fileAvatarHtml(person)}
    <span class="fm-person-meta"><b dir="auto">${app().escapeHTML(person.name)}</b><i>${app().escapeHTML(t(`${person.count} فایل`, `${person.count} files`))} · ${app().escapeHTML(formatVaultBytes(person.size))}</i></span>
    <i class="fas fa-chevron-left fm-person-go" aria-hidden="true"></i>
  </button>`).join('');
}

function fileSelectionBarHtml(visible) {
  const state = fileManagerState();
  const picked = (chatState.fileManagerCache || []).filter((file) => state.selected.has(file.id));
  const size = picked.reduce((sum, file) => sum + file.size, 0);
  const all = visible.length > 0 && visible.every((file) => state.selected.has(file.id));
  return `<div class="fm-selection ${picked.length ? 'is-on' : ''}">
    <label class="fm-all"><input type="checkbox" data-files-all ${all ? 'checked' : ''} ${visible.length ? '' : 'disabled'}> <span>${app().escapeHTML(t('انتخاب همه', 'Select all'))}</span></label>
    <span class="fm-selected-count">${picked.length ? app().escapeHTML(t(`${picked.length} مورد · ${formatVaultBytes(size)}`, `${picked.length} selected · ${formatVaultBytes(size)}`)) : ''}</span>
    <span class="fm-selection-actions">
      <button type="button" data-files-bulk="save" ${picked.length ? '' : 'disabled'}><i class="fas fa-download"></i> <span>${app().escapeHTML(t('ذخیره', 'Save'))}</span></button>
      <button type="button" data-files-bulk="zip" ${picked.length ? '' : 'disabled'}><i class="fas fa-file-zipper"></i> <span>ZIP</span></button>
      <button type="button" class="is-danger" data-files-bulk="delete" ${picked.length ? '' : 'disabled'}><i class="fas fa-trash"></i> <span>${app().escapeHTML(t('حذف', 'Delete'))}</span></button>
    </span>
  </div>`;
}

function fileManagerMarkup(files, quota) {
  const state = fileManagerState();
  const owners = chatState.fileOwners;
  const scope = state.person ? files.filter((file) => file.conversationId === state.person) : files;
  const totals = new Map(FILE_CATEGORIES.map((category) => [category.id, { bytes: 0, count: 0 }]));
  scope.forEach((file) => {
    const bucket = totals.get(file.category);
    if (bucket) { bucket.bytes += file.size; bucket.count += 1; }
  });
  const total = [...totals.values()].reduce((sum, bucket) => sum + bucket.bytes, 0);
  const slices = FILE_CATEGORIES.map((category) => ({ ...category, ...totals.get(category.id) }));
  const visible = filesShown(files);
  const chips = [
    { id: 'all', label: t('همه', 'All'), count: scope.length },
    ...slices.filter((slice) => slice.count > 0).map((slice) => ({ id: slice.id, label: t(slice.fa, slice.en), count: slice.count })),
  ];
  const people = state.view === 'people' && !state.person;
  const person = state.person ? fileConversation(state.person) : null;
  return `
    ${person ? `<div class="fm-person-head">
        <button type="button" class="fm-back" data-files-person="" aria-label="${app().escapeHTML(t('بازگشت', 'Back'))}"><i class="fas fa-arrow-right"></i></button>
        ${fileAvatarHtml(person, 'is-big')}
        <span class="fm-person-meta"><b dir="auto">${app().escapeHTML(person.name)}</b><i>${app().escapeHTML(t(`${scope.length} فایل`, `${scope.length} files`))} · ${app().escapeHTML(formatVaultBytes(total))}</i></span>
      </div>` : `<div class="fm-views" role="tablist">
        <button type="button" role="tab" data-files-view="files" class="${people ? '' : 'is-on'}" aria-selected="${!people}"><i class="fas fa-folder-open"></i> ${app().escapeHTML(t('همهٔ فایل‌ها', 'All files'))}</button>
        <button type="button" role="tab" data-files-view="people" class="${people ? 'is-on' : ''}" aria-selected="${people}"><i class="fas fa-user-group"></i> ${app().escapeHTML(t('بر اساس مخاطب', 'By person'))}</button>
        <button type="button" data-files-refresh class="chat-storage-refresh" title="${app().escapeHTML(t('بازخوانی', 'Refresh'))}"><i class="fas fa-rotate"></i></button>
      </div>`}
    ${people ? '' : `<details class="fm-usage" ${state.usageOpen === false ? '' : 'open'}><summary>${app().escapeHTML(t(`فضای اشغال‌شده: ${formatVaultBytes(total)}`, `Space used: ${formatVaultBytes(total)}`))}</summary>
    <div class="chat-files-summary">
      ${usageDonut(slices, total)}
      <div class="chat-files-legend">
        ${slices.map((slice) => `
          <button type="button" class="chat-files-legend-row ${state.category === slice.id ? 'is-on' : ''}" data-files-category="${slice.id}">
            <span class="chat-files-dot" style="background:${slice.color}"></span>
            <span class="chat-files-legend-name"><i class="fas ${slice.icon}"></i> ${app().escapeHTML(t(slice.fa, slice.en))}</span>
            <span class="chat-files-legend-size">${app().escapeHTML(formatVaultBytes(slice.bytes))}</span>
            <span class="chat-files-legend-share">${total ? Math.round((slice.bytes / total) * 100) : 0}%</span>
          </button>`).join('')}
      </div>
    </div>
    ${quota && !state.person ? `
      <div class="chat-files-quota">
        <div class="chat-files-quota-bar"><span style="width:${Math.min(100, Math.round(((quota.usage || 0) / quota.quota) * 100))}%"></span></div>
        <span>${app().escapeHTML(t(
          `${formatVaultBytes(quota.usage || 0)} از ${formatVaultBytes(quota.quota)} سهمیهٔ مرورگر`,
          `${formatVaultBytes(quota.usage || 0)} of ${formatVaultBytes(quota.quota)} browser quota`,
        ))}</span>
      </div>` : ''}
    </details>`}
    <div class="chat-files-controls">
      ${people ? '' : `<div class="chat-files-chips">
        ${chips.map((chip) => `<button type="button" class="chat-files-chip ${state.category === chip.id ? 'is-on' : ''}" data-files-category="${chip.id}">${app().escapeHTML(chip.label)} <b>${chip.count}</b></button>`).join('')}
      </div>`}
      <div class="chat-files-tools">
        <input type="search" data-files-search value="${app().escapeHTML(state.query)}" placeholder="${app().escapeHTML(people ? t('جستجوی نام', 'Search names') : t('جستجوی فایل یا نام', 'Search files or names'))}">
        <button type="button" data-files-sort="${state.sort === 'size' ? 'recent' : 'size'}" class="chat-soft-btn">
          <i class="fas ${state.sort === 'size' ? 'fa-arrow-down-wide-short' : 'fa-clock'}"></i>
          ${app().escapeHTML(state.sort === 'size' ? t('بزرگ‌ترین', 'Largest') : t('تازه‌ترین', 'Newest'))}
        </button>
        ${!people && state.category !== 'all' && !state.person ? `<button type="button" data-files-clear-category="${state.category}" class="chat-soft-btn danger">${app().escapeHTML(t('حذف این دسته', 'Delete this group'))}</button>` : ''}
      </div>
    </div>
    ${chatState.fileManagerHidden ? `<p class="fm-more" data-files-locked><i class="fas fa-lock" aria-hidden="true"></i> ${app().escapeHTML(t(`${chatState.fileManagerHidden} فایل از گفتگوهای قفل‌شده نشان داده نمی‌شود.`, `${chatState.fileManagerHidden} files of locked chats are not shown.`))}</p>` : ''}
    ${people ? `<div class="fm-people">${filePeopleHtml(files)}</div>` : `
    ${fileSelectionBarHtml(visible)}
    <div class="fm-list">
      ${visible.length ? visible.slice(0, state.shown).map((file) => fileRowHtml(file, owners)).join('')
        : `<div class="chat-files-empty">${app().escapeHTML(t('چیزی در این دسته نیست.', 'Nothing in this group.'))}</div>`}
    </div>
    ${visible.length > state.shown ? `<div class="fm-more" data-files-more><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i> ${app().escapeHTML(t(`${visible.length - state.shown} مورد دیگر…`, `${visible.length - state.shown} more…`))}</div>` : ''}`}`;
}

async function renderFileManager({ reload = true } = {}) {
  /* A mount is skipped when it is folded away itself, or when it sits on a tab
     that is not showing. Not an offsetParent test: a fold is opened by removing
     .hidden from an ancestor in the same tick. */
  const cards = [...document.querySelectorAll('[data-file-manager]')].filter((node) => {
    if (node.classList.contains('hidden')) return false;
    const tab = node.closest('.tab-content');
    return !tab || !tab.classList.contains('hidden');
  });
  if (!cards.length) return;
  const state = fileManagerState();
  if (reload || !chatState.fileManagerCache) {
    chatState.fileManagerCache = await collectLocalFiles();
    chatState.fileManagerHidden = 0;
  }
  /* A locked chat's files are not listed; opening the chat brings them back. */
  const shown = chatState.fileManagerCache.filter((file) => !localFileHidden(file));
  chatState.fileManagerHidden += chatState.fileManagerCache.length - shown.length;
  chatState.fileManagerCache = shown;
  const present = new Set(shown.map((file) => file.id));
  state.selected.forEach((id) => { if (!present.has(id)) state.selected.delete(id); });
  chatState.fileOwners = fileOwners();
  let quota = null;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota) quota = estimate;
  } catch (_error) { /* not everywhere */ }
  const markup = fileManagerMarkup(chatState.fileManagerCache, quota);
  cards.forEach((card) => {
    // A lock can close while the IndexedDB reads above are in flight.
    if (!vaultLockState().unlocked) {
      card.classList.add('hidden'); card.replaceChildren(); return;
    }
    card.classList.add('fm');
    card.innerHTML = markup;
    card.querySelector('.fm-usage')?.addEventListener('toggle', (event) => { fileManagerState().usageOpen = event.target.open; });
    watchFileRows(card);
  });
}

/* Rows near the screen get their picture; the end of the list brings more. */
function watchFileRows(card) {
  fileThumbWatcher = fileThumbWatcher || new IntersectionObserver((seen) => {
    seen.filter((item) => item.isIntersecting).forEach((item) => {
      fileThumbWatcher.unobserve(item.target);
      queueFileThumb(item.target.dataset.fileThumb);
    });
  }, { rootMargin: '300px' });
  fileMoreWatcher = fileMoreWatcher || new IntersectionObserver((seen) => {
    if (!seen.some((item) => item.isIntersecting)) return;
    seen.forEach((item) => fileMoreWatcher.unobserve(item.target));
    appendFileRows();
  }, { rootMargin: '600px' });
  card.querySelectorAll('[data-file-thumb]').forEach((node) => fileThumbWatcher.observe(node));
  const more = card.querySelector('[data-files-more]');
  if (more) fileMoreWatcher.observe(more);
}
function appendFileRows() {
  const state = fileManagerState();
  const visible = filesShown(chatState.fileManagerCache || []);
  const from = state.shown;
  state.shown += FILES_BATCH;
  document.querySelectorAll('[data-file-manager] .fm-list').forEach((list) => {
    list.insertAdjacentHTML('beforeend', visible.slice(from, state.shown).map((file) => fileRowHtml(file, chatState.fileOwners)).join(''));
    const card = list.closest('[data-file-manager]');
    const more = card.querySelector('[data-files-more]');
    if (more && visible.length <= state.shown) more.remove();
    watchFileRows(card);
  });
}

/* ---- small pictures ---------------------------------------------------- */

/* fileThumbs holds finished pictures only. A tile asked for before the file list
   had been read (which on a phone with a lot of media takes a while) used to be
   marked '' straight away; the first attempt found no file, the '' stayed, and
   every later attempt was refused because the id was "already known" — so the
   conversation's photo grid showed nothing but icons for the whole session. Now a
   picture in progress is tracked apart, and one that could not be made is tried
   once more (on the next render) before it is given up on. */
let fileThumbChain = Promise.resolve();
const fileThumbPending = new Set();
const fileThumbFailures = new Map();
function queueFileThumb(id) {
  if (!id || fileThumbs.get(id) || fileThumbPending.has(id)) return;
  if ((fileThumbFailures.get(id) || 0) >= 2) return;
  fileThumbPending.add(id);
  /* One at a time: each reads and decodes a whole file. */
  fileThumbChain = fileThumbChain
    .then(() => makeFileThumb(id))
    .catch(() => '')
    .then((thumb) => {
      fileThumbPending.delete(id);
      if (!thumb) fileThumbFailures.set(id, (fileThumbFailures.get(id) || 0) + 1);
    });
}
function drawThumb(source, width, height) {
  const side = 96;
  const canvas = document.createElement('canvas');
  const scale = Math.max(side / width, side / height);
  canvas.width = side; canvas.height = side;
  canvas.getContext('2d').drawImage(source, (side - width * scale) / 2, (side - height * scale) / 2, width * scale, height * scale);
  return canvas.toDataURL('image/jpeg', 0.72);
}
function videoFrame(blob) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const done = (value) => { URL.revokeObjectURL(url); video.removeAttribute('src'); video.load(); resolve(value); };
    const timer = window.setTimeout(() => done(''), 6000);
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    video.onloadeddata = () => { video.currentTime = Math.min(0.2, (video.duration || 1) / 2); };
    video.onseeked = () => {
      window.clearTimeout(timer);
      try { done(drawThumb(video, video.videoWidth || 96, video.videoHeight || 96)); } catch (_error) { done(''); }
    };
    video.onerror = () => { window.clearTimeout(timer); done(''); };
    video.src = url;
  });
}
/* An <img> decodes what createImageBitmap will not (HEIC on Apple systems, some
   progressive JPEGs, very large photos on a phone short of memory). */
function imageElementThumb(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    const done = (value) => { URL.revokeObjectURL(url); resolve(value); };
    const timer = window.setTimeout(() => done(''), 8000);
    image.onload = () => {
      window.clearTimeout(timer);
      try { done(drawThumb(image, image.naturalWidth || 96, image.naturalHeight || 96)); } catch (_error) { done(''); }
    };
    image.onerror = () => { window.clearTimeout(timer); done(''); };
    image.decoding = 'async';
    image.src = url;
  });
}
async function imageThumb(blob) {
  if (typeof createImageBitmap === 'function') {
    /* Decoded straight to a small size where the engine allows it: a 12-megapixel
       photo decoded whole is ~48 MB of pixels for a 96-pixel square. */
    const bitmap = await createImageBitmap(blob, { resizeWidth: 192, resizeQuality: 'medium' })
      .catch(() => createImageBitmap(blob).catch(() => null));
    if (bitmap) {
      try { return drawThumb(bitmap, bitmap.width, bitmap.height); } catch (_error) { /* try the element */ } finally { bitmap.close?.(); }
    }
  }
  return imageElementThumb(blob);
}
async function makeFileThumb(id) {
  const file = findLocalFile(id);
  let blob = null;
  if (file?.source === 'pack') blob = chatState.stickerPacks.find((pack) => pack.id === id)?.stickers?.[0]?.blob || null;
  /* A message's media is kept under the message's id, so a tile does not need the
     file list to have been read to find its picture. */
  else if (!file || (file.source === 'vault' && ['image', 'video', 'sticker'].includes(file.category))) {
    blob = (await readMessageMedia(id).catch(() => null))?.blob || null;
  }
  if (!blob) return '';
  const type = String(blob.type || file?.mime || '');
  if (file === null && type && !/^(image|video)\//.test(type)) return '';
  let thumb = '';
  if (type.startsWith('video/')) thumb = await videoFrame(blob);
  else thumb = await imageThumb(blob);
  if (!thumb) return '';
  fileThumbs.set(id, thumb);
  while (fileThumbs.size > 600) fileThumbs.delete(fileThumbs.keys().next().value);
  document.querySelectorAll(`[data-ci-thumb="${CSS.escape(id)}"]`).forEach((node) => {
    node.removeAttribute('data-ci-thumb');
    node.querySelector(':scope > i')?.remove();
    node.insertAdjacentHTML('afterbegin', `<img src="${thumb}" alt="">`);
  });
  document.querySelectorAll(`[data-file-manager] .fm-row[data-file-id="${CSS.escape(id)}"] .fm-thumb`).forEach((node) => {
    node.removeAttribute('data-file-thumb');
    node.querySelector('i:not(.fm-thumb-play)')?.remove();
    if (!node.querySelector('img')) node.insertAdjacentHTML('afterbegin', `<img src="${thumb}" alt="">`);
  });
  return thumb;
}

/* ---- looking at one ---------------------------------------------------- */

function closeFileViewer() {
  const viewer = document.getElementById('fileViewer');
  if (!viewer) return;
  const url = viewer.dataset.url;
  viewer.remove();
  if (url) URL.revokeObjectURL(url);
}
async function viewLocalFile(id) {
  const file = findLocalFile(id);
  if (!file) return;
  const media = file.source === 'vault' ? await readMessageMedia(id).catch(() => null) : null;
  const blob = media?.blob || (file.source === 'sound' ? chatState.customSounds.find((item) => item.id === id)?.blob : null);
  if (file.source === 'pack') { openStickerPackManager?.(id); return; }
  if (!blob) { notify(t('این فایل روی دستگاه پیدا نشد.', 'That file is not on this device.'), 'warning'); return; }
  const type = String(blob.type || file.mime || '');
  /* Only what a page can show without running anything in it. */
  const kind = type.startsWith('video/') ? 'video' : (type.startsWith('audio/') ? 'audio' : (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(type) ? 'image' : ''));
  if (!kind) { await openLocalFile(id); return; }
  closeFileViewer();
  const url = URL.createObjectURL(blob);
  const who = fileWhoText(file, chatState.fileOwners || new Map());
  const viewer = document.createElement('div');
  viewer.id = 'fileViewer';
  viewer.className = 'fm-viewer';
  viewer.dataset.url = url;
  viewer.setAttribute('role', 'dialog');
  viewer.setAttribute('aria-modal', 'true');
  viewer.innerHTML = `<div class="fm-viewer-bar">
      <button type="button" data-viewer="close" aria-label="${app().escapeHTML(t('بستن', 'Close'))}"><i class="fas fa-xmark"></i></button>
      <span class="fm-viewer-title"><b dir="auto">${app().escapeHTML(file.name)}</b><i>${app().escapeHTML([who, formatVaultBytes(file.size), fileDate(file)].filter(Boolean).join(' · '))}</i></span>
      <button type="button" data-viewer="save" aria-label="${app().escapeHTML(t('ذخیره', 'Save'))}"><i class="fas fa-download"></i></button>
      <button type="button" class="is-danger" data-viewer="delete" aria-label="${app().escapeHTML(t('حذف', 'Delete'))}"><i class="fas fa-trash"></i></button>
    </div>
    <div class="fm-viewer-body">${kind === 'image' ? `<img src="${url}" alt="">` : (kind === 'video' ? `<video src="${url}" controls playsinline autoplay></video>` : `<audio src="${url}" controls autoplay></audio>`)}</div>`;
  viewer.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-viewer]')?.dataset.viewer;
    if (action === 'close' || event.target.classList.contains('fm-viewer-body')) { closeFileViewer(); return; }
    if (action === 'save') await saveLocalFile(id);
    if (action === 'delete') { closeFileViewer(); await deleteLocalFile(id); }
  });
  document.body.appendChild(viewer);
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeFileViewer(); });
window.addEventListener('poorija:lock', closeFileViewer);

/* ---- several at once --------------------------------------------------- */

async function localFileBlob(file) {
  if (file.source === 'vault') {
    const media = await readMessageMedia(file.id);
    return media?.blob || null;
  }
  if (file.source === 'pack') {
    const pack = chatState.stickerPacks.find((item) => item.id === file.id);
    return pack ? buildStickerPackArchive(pack) : null;
  }
  return chatState.customSounds.find((item) => item.id === file.id)?.blob || null;
}
/* A name that stays its own inside a folder, whatever the file was called. */
function archiveName(used, folder, name) {
  const clean = (value) => String(value || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
  const dot = clean(name).lastIndexOf('.');
  const stem = dot > 0 ? clean(name).slice(0, dot) : clean(name);
  const extension = dot > 0 ? clean(name).slice(dot) : '';
  let path = `${clean(folder)}/${stem}${extension}`;
  for (let n = 2; used.has(path.toLowerCase()); n += 1) path = `${clean(folder)}/${stem} (${n})${extension}`;
  used.add(path.toLowerCase());
  return path;
}
async function pickedBlobs(picked) {
  const out = [];
  for (const file of picked.filter((item) => !localFileHidden(item))) {
    // eslint-disable-next-line no-await-in-loop
    const blob = await localFileBlob(file).catch(() => null);
    if (blob) out.push({ file, blob });
  }
  return out;
}
async function zipLocalFiles(picked) {
  if (typeof window.JSZip !== 'function') { notify(t('بسته‌بندی در دسترس نیست.', 'Packing is not available.'), 'error'); return null; }
  const size = picked.reduce((sum, file) => sum + file.size, 0);
  if (size > FILES_ZIP_WARN && !await PoorijaDialogs.confirm(t(
    `بستهٔ ${formatVaultBytes(size)} ممکن است روی تلفن حافظه کم بیاورد. ادامه؟`,
    `Packing ${formatVaultBytes(size)} may run a phone out of memory. Continue?`,
  ))) return null;
  const zip = new window.JSZip();
  const used = new Set();
  const items = await pickedBlobs(picked);
  items.forEach(({ file, blob }) => {
    const folder = file.conversationId ? fileConversation(file.conversationId).name : (file.source === 'pack' ? 'stickers' : 'sounds');
    const name = file.source === 'pack' ? `${file.name}.wastickers` : file.name;
    zip.file(archiveName(used, folder, name), blob, { date: new Date(file.createdAt || Date.now()) });
  });
  if (!items.length) return null;
  /* Stored, not compressed again: pictures and videos do not get smaller. */
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  const stamp = new Date().toISOString().slice(0, 10);
  return new File([blob], `P00RIJA-files-${stamp}.zip`, { type: 'application/zip' });
}
async function runFileBulk(action) {
  const state = fileManagerState();
  const picked = (chatState.fileManagerCache || []).filter((file) => state.selected.has(file.id));
  if (!picked.length) return;
  if (action === 'delete') {
    if (!await PoorijaDialogs.confirm(t(`${picked.length} مورد انتخاب‌شده حذف شود؟`, `Delete ${picked.length} selected items?`))) return;
    for (const file of picked) {
      // eslint-disable-next-line no-await-in-loop
      if (file.source === 'vault') await dropMessageMedia(file.id);
      // eslint-disable-next-line no-await-in-loop
      else if (file.source === 'pack') await deleteStickerPack(file.id);
      // eslint-disable-next-line no-await-in-loop
      else await deleteCustomSound(file.id);
      fileThumbs.delete(file.id);
    }
    state.selected.clear();
    notify(t(`${picked.length} مورد حذف شد.`, `${picked.length} items deleted.`), 'success');
    await renderFileManager();
    renderStorageCard();
    renderMessages();
    return;
  }
  notify(t('در حال آماده‌سازی…', 'Preparing…'), 'info');
  if (action === 'zip') {
    const archive = await zipLocalFiles(picked).catch((error) => { console.warn('[Files] could not pack:', error); return null; });
    if (!archive) return;
    await saveFilesToDevice([archive]);
    notify(t('بستهٔ ZIP آماده شد.', 'The ZIP is ready.'), 'success');
    return;
  }
  const items = await pickedBlobs(picked);
  const files = items.map(({ file, blob }) => new File([blob], file.source === 'pack' ? `${file.name}.wastickers` : file.name, { type: blob.type }));
  if (files.length && await saveFilesToDevice(files)) notify(t(`${files.length} فایل ذخیره شد.`, `${files.length} files saved.`), 'success');
}

/* ---- the page's controls ----------------------------------------------- */

document.addEventListener('click', async (event) => {
  if (!event.target.closest?.('[data-file-manager]')) return;
  const state = fileManagerState();
  const pick = (selector) => event.target.closest(selector);
  const redraw = (changes = {}) => { Object.assign(state, { shown: FILES_BATCH }, changes); return renderFileManager({ reload: false }); };
  if (pick('[data-files-category]')) { await redraw({ category: pick('[data-files-category]').dataset.filesCategory }); return; }
  if (pick('[data-files-sort]')) { await redraw({ sort: pick('[data-files-sort]').dataset.filesSort }); return; }
  if (pick('[data-files-view]')) { state.selected.clear(); await redraw({ view: pick('[data-files-view]').dataset.filesView, person: '', category: 'all', query: '' }); return; }
  if (pick('[data-files-person]')) {
    const person = pick('[data-files-person]').dataset.filesPerson;
    state.selected.clear();
    await redraw({ person, view: 'people', category: 'all', query: '' });
    document.getElementById('content-vault')?.scrollIntoView({ block: 'start' });
    return;
  }
  if (pick('[data-files-refresh]')) { fileThumbs.clear(); fileThumbFailures.clear(); await renderFileManager(); return; }
  if (pick('[data-files-clear-category]')) { await clearFileCategory(pick('[data-files-clear-category]').dataset.filesClearCategory); return; }
  if (pick('[data-files-bulk]')) { await runFileBulk(pick('[data-files-bulk]').dataset.filesBulk); return; }
  if (pick('[data-file-open]')) { await viewLocalFile(pick('[data-file-open]').dataset.fileOpen); return; }
  if (pick('[data-file-save]')) { await saveLocalFile(pick('[data-file-save]').dataset.fileSave); return; }
  if (pick('[data-file-delete]')) { await deleteLocalFile(pick('[data-file-delete]').dataset.fileDelete); }
});
/* A tick changes the row and the bar, not the whole page: the list stays put. */
document.addEventListener('change', (event) => {
  const box = event.target.closest?.('[data-file-pick], [data-files-all]');
  const card = box?.closest('[data-file-manager]');
  if (!card) return;
  const state = fileManagerState();
  const visible = filesShown(chatState.fileManagerCache || []);
  if (box.matches('[data-files-all]')) {
    visible.forEach((file) => { if (box.checked) state.selected.add(file.id); else state.selected.delete(file.id); });
  } else if (box.checked) state.selected.add(box.dataset.filePick);
  else state.selected.delete(box.dataset.filePick);
  card.querySelectorAll('.fm-row').forEach((row) => {
    const on = state.selected.has(row.dataset.fileId);
    row.classList.toggle('is-picked', on);
    row.querySelector('[data-file-pick]').checked = on;
  });
  const bar = card.querySelector('.fm-selection');
  if (bar) bar.outerHTML = fileSelectionBarHtml(visible);
});
let fileSearchTimer = 0;
document.addEventListener('input', (event) => {
  const search = event.target.closest?.('[data-files-search]');
  if (!search || !search.closest('[data-file-manager]')) return;
  const mount = search.closest('[data-file-manager]');
  window.clearTimeout(fileSearchTimer);
  fileSearchTimer = window.setTimeout(() => {
    Object.assign(fileManagerState(), { query: search.value || '', shown: FILES_BATCH });
    renderFileManager({ reload: false }).then(() => {
      /* Re-rendering steals focus from the box the user is typing in. */
      const box = mount.querySelector('[data-files-search]');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    });
  }, 260);
});

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "FILES_BATCH": { get() { return FILES_BATCH; }, set() { throw new TypeError('Assignment to constant variable FILES_BATCH.'); }, configurable: true },
  "FILES_ZIP_WARN": { get() { return FILES_ZIP_WARN; }, set() { throw new TypeError('Assignment to constant variable FILES_ZIP_WARN.'); }, configurable: true },
  "fileThumbs": { get() { return fileThumbs; }, set() { throw new TypeError('Assignment to constant variable fileThumbs.'); }, configurable: true },
  "fileThumbWatcher": { get() { return fileThumbWatcher; }, set(value) { fileThumbWatcher = value; }, configurable: true },
  "fileMoreWatcher": { get() { return fileMoreWatcher; }, set(value) { fileMoreWatcher = value; }, configurable: true },
  "fileManagerState": { get() { return fileManagerState; }, set(value) { fileManagerState = value; }, configurable: true },
  "fileOwners": { get() { return fileOwners; }, set(value) { fileOwners = value; }, configurable: true },
  "fileConversation": { get() { return fileConversation; }, set(value) { fileConversation = value; }, configurable: true },
  "fileAvatarHtml": { get() { return fileAvatarHtml; }, set(value) { fileAvatarHtml = value; }, configurable: true },
  "fileWhoText": { get() { return fileWhoText; }, set(value) { fileWhoText = value; }, configurable: true },
  "fileCategory": { get() { return fileCategory; }, set() { throw new TypeError('Assignment to constant variable fileCategory.'); }, configurable: true },
  "fileDate": { get() { return fileDate; }, set() { throw new TypeError('Assignment to constant variable fileDate.'); }, configurable: true },
  "filesShown": { get() { return filesShown; }, set(value) { filesShown = value; }, configurable: true },
  "fileRowHtml": { get() { return fileRowHtml; }, set(value) { fileRowHtml = value; }, configurable: true },
  "filePeopleHtml": { get() { return filePeopleHtml; }, set(value) { filePeopleHtml = value; }, configurable: true },
  "fileSelectionBarHtml": { get() { return fileSelectionBarHtml; }, set(value) { fileSelectionBarHtml = value; }, configurable: true },
  "fileManagerMarkup": { get() { return fileManagerMarkup; }, set(value) { fileManagerMarkup = value; }, configurable: true },
  "renderFileManager": { get() { return renderFileManager; }, set(value) { renderFileManager = value; }, configurable: true },
  "watchFileRows": { get() { return watchFileRows; }, set(value) { watchFileRows = value; }, configurable: true },
  "appendFileRows": { get() { return appendFileRows; }, set(value) { appendFileRows = value; }, configurable: true },
  "fileThumbChain": { get() { return fileThumbChain; }, set(value) { fileThumbChain = value; }, configurable: true },
  "fileThumbPending": { get() { return fileThumbPending; }, set() { throw new TypeError('Assignment to constant variable fileThumbPending.'); }, configurable: true },
  "fileThumbFailures": { get() { return fileThumbFailures; }, set() { throw new TypeError('Assignment to constant variable fileThumbFailures.'); }, configurable: true },
  "queueFileThumb": { get() { return queueFileThumb; }, set(value) { queueFileThumb = value; }, configurable: true },
  "drawThumb": { get() { return drawThumb; }, set(value) { drawThumb = value; }, configurable: true },
  "videoFrame": { get() { return videoFrame; }, set(value) { videoFrame = value; }, configurable: true },
  "imageElementThumb": { get() { return imageElementThumb; }, set(value) { imageElementThumb = value; }, configurable: true },
  "imageThumb": { get() { return imageThumb; }, set(value) { imageThumb = value; }, configurable: true },
  "makeFileThumb": { get() { return makeFileThumb; }, set(value) { makeFileThumb = value; }, configurable: true },
  "closeFileViewer": { get() { return closeFileViewer; }, set(value) { closeFileViewer = value; }, configurable: true },
  "viewLocalFile": { get() { return viewLocalFile; }, set(value) { viewLocalFile = value; }, configurable: true },
  "localFileBlob": { get() { return localFileBlob; }, set(value) { localFileBlob = value; }, configurable: true },
  "archiveName": { get() { return archiveName; }, set(value) { archiveName = value; }, configurable: true },
  "pickedBlobs": { get() { return pickedBlobs; }, set(value) { pickedBlobs = value; }, configurable: true },
  "zipLocalFiles": { get() { return zipLocalFiles; }, set(value) { zipLocalFiles = value; }, configurable: true },
  "runFileBulk": { get() { return runFileBulk; }, set(value) { runFileBulk = value; }, configurable: true },
  "fileSearchTimer": { get() { return fileSearchTimer; }, set(value) { fileSearchTimer = value; }, configurable: true },
});
