/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A conversation's own page, opened by tapping who it is with: the picture and
 * status, what can be done, everything that was shared in it sorted by kind,
 * the space it takes on this device, its own colours and sounds, and who the
 * other side is.
 *
 * The colours and the sounds are this device's choices about a contact or a
 * group. They are kept on the contact (or group) record, so they are backed up,
 * wiped and separated by profile with it, and are never sent to anybody. */

const CONVERSATION_PREF_FIELDS = ['chatThemeId', 'messageToneId', 'ringtoneId'];
const INFO_BATCH = 90;
const INFO_CATEGORIES = [
  /* Every photo and video together, newest first; a tap opens the viewer,
     which moves through them in the order they were sent. */
  { id: 'media', fa: 'مدیا', en: 'Media', icon: 'fas fa-images', grid: true },
  { id: 'photos', fa: 'عکس‌ها', en: 'Photos', icon: 'fas fa-image', grid: true },
  { id: 'videos', fa: 'ویدیوها', en: 'Videos', icon: 'fas fa-film', grid: true },
  { id: 'music', fa: 'موسیقی', en: 'Music', icon: 'fas fa-music' },
  { id: 'voice', fa: 'پیام‌های صوتی', en: 'Voice', icon: 'fas fa-microphone' },
  { id: 'links', fa: 'لینک‌ها', en: 'Links', icon: 'fas fa-link' },
  { id: 'gifs', fa: 'گیف‌ها', en: 'GIFs', icon: 'fas fa-photo-film', grid: true },
  { id: 'stickers', fa: 'استیکرها', en: 'Stickers', icon: 'fas fa-face-smile', grid: true },
  { id: 'files', fa: 'فایل‌ها', en: 'Files', icon: 'fas fa-file-lines' },
];
const INFO_LINK_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/gi;

const conversationInfo = { id: '', view: '', shown: INFO_BATCH, items: null, watcher: null };

/* ---- the two preferences ----------------------------------------------- */

function conversationSoundId(record, slot) {
  const id = String((slot === 'message' ? record?.messageToneId : record?.ringtoneId) || '');
  if (!id) return '';
  const builtIn = (slot === 'message' ? CHAT_MESSAGE_TONE_OPTIONS : CHAT_RINGTONE_OPTIONS).some((option) => option.id === id);
  /* A sound of one's own that has since been deleted leaves the app's. */
  return builtIn || findCustomSound(id)?.slot === slot ? id : '';
}

/* This conversation's colours, laid on the thread only: the app-wide choice
   stays where Settings put it. */
function applyConversationLook(record) {
  const thread = document.querySelector('#content-chat .chat-thread');
  if (!thread) return;
  const theme = record?.chatThemeId ? CHAT_THEMES.find((item) => item.id === record.chatThemeId && item.id !== 'theme') : null;
  const values = {
    '--ap-bubble-me': theme?.bubbleMe,
    '--ap-bubble-them': theme?.bubbleThem,
    '--ap-text-me': theme?.textMe,
    '--ap-text-them': theme?.textThem,
    '--ap-bg': theme?.background,
    /* A picture chosen for every chat does not cover this chat's own. */
    '--ap-image': theme ? 'none' : '',
  };
  Object.entries(values).forEach(([name, value]) => {
    if (value) thread.style.setProperty(name, value);
    else thread.style.removeProperty(name);
  });
}

/* Saved Messages has no contact record: its colours sit with the profile. */
function infoRecord(id) {
  if (!id) return null;
  return id === SAVED_CONVERSATION_KEY ? savedMessagesRecord() : conversationRecordById(id);
}
function setConversationPreference(id, field, value) {
  const record = infoRecord(id);
  if (!record || !CONVERSATION_PREF_FIELDS.includes(field)) return;
  if (id === SAVED_CONVERSATION_KEY) {
    if (field !== 'chatThemeId') return;
    chatState.profile.savedChatThemeId = value || '';
    saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
  } else {
    record[field] = value || '';
    saveContacts();
    saveSpaces();
  }
  if (id === chatState.activeConversationId) applyConversationLook(infoRecord(id));
}
/* Called as the thread's header is drawn: the colours of what is open, and the
   page kept to it. */
function syncConversationPage(record) {
  applyConversationLook(record);
  if (!conversationInfo.id) return;
  if (!record || getConversationKey(record) !== conversationInfo.id || conversationLocked(conversationInfo.id)) closeConversationInfo();
  else syncConversationInfoHero();
}

/* ---- what the conversation holds --------------------------------------- */

function infoKindOf(entry) {
  if (!entry) return '';
  if (entry.type === 'voice') return 'voice';
  if (entry.type === 'sticker') return 'stickers';
  if (entry.type !== 'file') return entry.type === 'stickerpack' ? 'files' : '';
  const name = String(entry.name || '').toLowerCase();
  const mime = String(entry.mime || '').toLowerCase();
  if (mime === 'image/gif' || (!mime && name.endsWith('.gif'))) return 'gifs';
  if (entry.video || mime.startsWith('video/')) return 'videos';
  if (entry.photo || /^image\/(png|jpe?g|webp|avif|heic|heif|bmp)$/.test(mime)) return 'photos';
  if (mime.startsWith('audio/') || /\.(mp3|m4a|flac|wav|ogg|opus|aac)$/.test(name)) return 'music';
  return 'files';
}
/* Not shown here: what the thread itself keeps back. */
function infoEntryListed(entry) {
  if (!entry?.id || entry.viewOnce || isMessageHidden(entry)) return false;
  return !(entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now());
}
function collectConversationItems(id) {
  const items = Object.fromEntries(INFO_CATEGORIES.map((category) => [category.id, []]));
  const list = chatState.history[id] || [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    if (!infoEntryListed(entry)) continue;
    const kind = infoKindOf(entry);
    if (kind) items[kind].push({ entry });
    if (kind === 'photos' || kind === 'videos') items.media.push({ entry });
    const text = [entry.type === 'text' || !entry.type ? entry.text : '', entry.caption].filter(Boolean).join(' ');
    if (!text) continue;
    new Set(text.match(INFO_LINK_PATTERN) || []).forEach((found) => {
      const url = found.replace(/[)\]}.,;:!?»،؛]+$/, '');
      items.links.push({ entry, url });
    });
  }
  return items;
}

/* ---- the page ----------------------------------------------------------- */

const infoEsc = (value) => app().escapeHTML(String(value ?? ''));
const infoDate = (value) => (value ? new Date(value).toLocaleDateString(language() === 'fa' ? 'fa-IR' : 'en-GB') : '');
function infoBody() {
  return document.querySelector('#chatFullSheet:not(.hidden) .ci');
}
function conversationInfoOpen() {
  return Boolean(conversationInfo.id && infoBody());
}

function infoSubject(record) {
  const saved = record?.type === 'saved';
  const group = record?.type === 'group';
  const name = saved ? t('پیام‌های ذخیره‌شده', 'Saved Messages') : (record?.name && group ? record.name : (record?.username || record?.name || record?.peerId || t('کاربر', 'User')));
  return { saved, group, direct: !saved && !group, name };
}
function infoStatus(record) {
  const { saved, group } = infoSubject(record);
  if (saved) return { dot: '', text: t('فقط روی این دستگاه', 'Only on this device') };
  if (group) {
    const presence = typeof groupPresence === 'function' ? groupPresence(record) : null;
    const members = spaceMemberRecords(record).length;
    return { dot: presence?.all ? 'online' : (presence?.some ? 'away' : 'offline'), text: t(`${members} عضو`, `${members} members`) };
  }
  if (peerLooksOnline(record)) return { dot: 'online', text: t('آنلاین', 'Online') };
  if (typeof peerLooksAway === 'function' && peerLooksAway(record)) return { dot: 'away', text: t('اخیراً آنلاین', 'Last seen recently') };
  const at = Date.parse(record?.lastSeenAt || '');
  return { dot: 'offline', text: at ? lastSeenText(at) : t('آفلاین', 'Offline') };
}
function infoHeroHtml(record) {
  const { saved, name } = infoSubject(record);
  const status = infoStatus(record);
  const photo = sanitizeAvatarData(record.avatarData);
  const mood = String(record.mood || record.description || '').trim();
  return `<button type="button" class="ci-avatar" data-ci-photo ${saved || record.type === 'group' ? 'disabled' : ''} aria-label="${infoEsc(t('تصویر پروفایل', 'Profile photo'))}">
      <span class="ci-avatar-face">${saved ? '<i class="fas fa-bookmark" aria-hidden="true"></i>' : (photo ? `<img src="${photo}" alt="">` : infoEsc(initials(name)))}</span>
      ${status.dot ? `<span class="ci-dot is-${status.dot}" aria-hidden="true"></span>` : ''}
    </button>
    <h2 class="ci-name" dir="auto">${infoEsc(name)}</h2>
    <p class="ci-status" data-ci-status>${infoEsc(status.text)}</p>
    ${mood ? `<p class="ci-mood" dir="auto">${infoEsc(mood)}</p>` : ''}`;
}
function infoActionsHtml(record) {
  const { saved, direct } = infoSubject(record);
  const button = (id, icon, label) => `<button type="button" data-ci-do="${id}"><i class="${icon}" aria-hidden="true"></i><span>${infoEsc(label)}</span></button>`;
  return button('message', 'fas fa-comment', t('پیام', 'Chat'))
    + (saved ? '' : button('voice', 'fas fa-phone', t('تماس', 'Call')) + button('video', 'fas fa-video', t('تصویری', 'Video'))
      + button('mute', record.muted ? 'fas fa-bell-slash' : 'fas fa-bell', record.muted ? t('بی‌صدا', 'Muted') : t('اعلان', 'Alerts')))
    + button('search', 'fas fa-magnifying-glass', t('جستجو', 'Search'))
    + (direct ? button('verify', 'fas fa-user-shield', t('تأیید کلید', 'Verify')) : '');
}
function infoCategoriesHtml() {
  const items = conversationInfo.items;
  return INFO_CATEGORIES.map((category) => `<button type="button" class="ci-row" data-ci-category="${category.id}">
      <i class="${category.icon} ci-row-icon" aria-hidden="true"></i><span class="ci-row-label">${infoEsc(t(category.fa, category.en))}</span>
      <b class="ci-row-value" data-ci-count="${category.id}">${items ? items[category.id].length : '…'}</b>
    </button>`).join('');
}
function infoThemeHtml(record) {
  const current = record.chatThemeId || 'theme';
  return CHAT_THEMES.map((theme) => `<button type="button" class="ci-theme ${current === theme.id ? 'is-on' : ''}" data-ci-theme="${theme.id}" aria-pressed="${current === theme.id}">
      <span class="ci-theme-preview" data-theme-preview="${theme.id}"><i></i><i></i></span>
      <span>${infoEsc(theme.id === 'theme' ? t('تم برنامه', 'App theme') : t(theme.fa, theme.en))}</span>
    </button>`).join('');
}
function infoSoundHtml(record, slot, label) {
  const builtIns = slot === 'message' ? CHAT_MESSAGE_TONE_OPTIONS : CHAT_RINGTONE_OPTIONS;
  const customs = chatState.customSounds.filter((sound) => sound.slot === slot);
  const current = conversationSoundId(record, slot);
  return `<label class="ci-row ci-sound"><span class="ci-row-label">${infoEsc(label)}</span>
      <select data-ci-sound="${slot}"><option value="">${infoEsc(t('مثل بقیه', 'Same as others'))}</option>${soundSelectMarkup(builtIns, customs, current)}</select>
      <button type="button" data-ci-play="${slot}" aria-label="${infoEsc(t('شنیدن', 'Play'))}"><i class="fas fa-play" aria-hidden="true"></i></button>
    </label>`;
}
function infoDetailRow(label, value, { copy = false, ltr = false } = {}) {
  if (!value) return '';
  return `<div class="ci-row ci-detail"><span class="ci-detail-text"><i>${infoEsc(label)}</i><b ${ltr ? 'dir="ltr"' : 'dir="auto"'}>${infoEsc(value)}</b></span>
      ${copy ? `<button type="button" data-ci-copy="${infoEsc(value)}" aria-label="${infoEsc(t('کپی', 'Copy'))}"><i class="far fa-copy" aria-hidden="true"></i></button>` : ''}</div>`;
}
function infoActionRow(id, icon, label, danger = false) {
  return `<button type="button" class="ci-row ${danger ? 'is-danger' : ''}" data-ci-do="${id}"><i class="${icon} ci-row-icon" aria-hidden="true"></i><span class="ci-row-label">${infoEsc(label)}</span></button>`;
}
function infoDetailsHtml(record) {
  const { saved, group, direct } = infoSubject(record);
  const list = chatState.history[conversationInfo.id] || [];
  const first = list[0]?.createdAt;
  const fingerprint = String(record.fingerprint || '');
  const verified = direct && typeof isPeerVerified === 'function' && isPeerVerified(fingerprint);
  const relay = record.homeRelay?.origin || record.homeRelay?.url || (typeof record.homeRelay === 'string' ? record.homeRelay : '');
  return (direct ? infoDetailRow(t('نام کاربری', 'Username'), record.username || record.name)
      + infoDetailRow(t('شناسه', 'ID'), record.peerId, { copy: true, ltr: true })
      + infoDetailRow(t('اثر انگشت کلید', 'Key fingerprint'), (fingerprint.match(/.{1,4}/g) || []).join(' '), { copy: true, ltr: true })
      + infoDetailRow(t('وضعیت کلید', 'Key'), record.keyChangedAt ? t('کلید عوض شده — دوباره بررسی کنید', 'The key changed — check it again') : (verified ? t('تأییدشده', 'Verified') : t('هنوز تأیید نشده', 'Not verified yet')))
      + infoDetailRow(t('سرور (رله)', 'Relay'), relay, { ltr: true }) : '')
    + (group ? infoDetailRow(t('توضیحات', 'Description'), record.description) : '')
    + infoDetailRow(t('پیام‌ها', 'Messages'), String(list.length))
    + infoDetailRow(t('از تاریخ', 'Since'), infoDate(first))
    + (group ? infoActionRow('members', 'fas fa-users-gear', t('اعضا و تنظیمات گروه', 'Members and group settings')) : '')
    + (conversationHasLock(conversationInfo.id) ? infoActionRow('lock', 'fas fa-lock', t('قفل کردن این گفتگو', 'Lock this chat')) : '')
    + (direct ? infoActionRow('block', 'fas fa-ban', record.blocked ? t('رفع مسدودی', 'Unblock') : t('مسدود کردن', 'Block'), true) : '')
    + (saved ? '' : infoActionRow('delete', 'fas fa-trash', t('حذف گفتگو', 'Delete chat'), true));
}
function infoSection(title, body, extra = '') {
  return `<section class="ci-section ${extra}"><h4>${infoEsc(title)}</h4><div class="ci-card">${body}</div></section>`;
}
function infoMainHtml(record) {
  const { saved } = infoSubject(record);
  return `<div class="ci-hero" data-ci-hero>${infoHeroHtml(record)}</div>
    <div class="ci-actions" data-ci-actions>${infoActionsHtml(record)}</div>
    ${infoSection(t('رسانه‌ها و فایل‌ها', 'Shared media and files'), infoCategoriesHtml(), 'ci-media')}
    ${infoSection(t('فضای اشغال‌شده روی این دستگاه', 'Storage used on this device'), `<div class="ci-storage" data-ci-storage><div class="ci-row"><span class="ci-row-label">…</span></div></div>${infoActionRow('files', 'fas fa-folder-open', t('مدیریت فایل‌های این گفتگو', 'Manage this chat’s files'))}`)}
    ${infoSection(t('ظاهر این گفتگو', 'This chat’s look'), `<div class="ci-themes">${infoThemeHtml(record)}</div>`)}
    ${saved ? '' : infoSection(t('صدا و اعلان', 'Sounds and alerts'), infoSoundHtml(record, 'message', t('صدای پیام', 'Message sound'))
      + (record.type === 'group' ? infoSoundHtml(record, 'call', t('زنگ تماس گروهی', 'Group call ringtone')) : infoSoundHtml(record, 'call', t('زنگ تماس', 'Ringtone')))
      + `<p class="ci-hint">${infoEsc(t('وقتی برنامه باز است اجرا می‌شود؛ صدای اعلان سیستم را گوشی تعیین می‌کند.', 'Played while the app is open; a system notification’s sound is the phone’s.'))}</p>`)}
    ${infoSection(t('مشخصات', 'Details'), infoDetailsHtml(record))}`;
}

/* ---- one kind of thing --------------------------------------------------- */

function infoItemName(item) {
  return item.entry.name || (item.entry.type === 'voice' ? t('پیام صوتی', 'Voice message') : t('فایل', 'File'));
}
function infoJumpButton(id) {
  return `<button type="button" data-ci-jump="${infoEsc(id)}" aria-label="${infoEsc(t('نمایش در گفتگو', 'Show in chat'))}" title="${infoEsc(t('نمایش در گفتگو', 'Show in chat'))}"><i class="fas fa-comment-dots" aria-hidden="true"></i></button>`;
}
function infoItemHtml(category, item) {
  const { entry } = item;
  const who = entry.direction === 'out' ? t('شما', 'You') : (entry.senderName || '');
  const meta = [who, infoDate(entry.createdAt), entry.size ? formatVaultBytes(entry.size) : ''].filter(Boolean).join(' · ');
  if (category.grid) {
    const thumb = fileThumbs.get(entry.id);
    return `<button type="button" class="ci-tile" data-ci-open="${infoEsc(entry.id)}" ${thumb ? '' : `data-ci-thumb="${infoEsc(entry.id)}"`} aria-label="${infoEsc(`${infoItemName(item)} · ${meta}`)}">
        ${thumb ? `<img src="${thumb}" alt="">` : `<i class="${category.icon}" aria-hidden="true"></i>`}
        ${category.id === 'videos' || (category.id === 'media' && infoKindOf(entry) === 'videos') ? '<span class="ci-tile-play" aria-hidden="true"><i class="fas fa-play"></i></span>' : ''}
      </button>`;
  }
  if (category.id === 'links') {
    return `<div class="ci-row ci-item"><i class="${category.icon} ci-row-icon" aria-hidden="true"></i>
        <span class="ci-detail-text"><a href="${infoEsc(item.url)}" target="_blank" rel="noopener noreferrer" dir="ltr">${infoEsc(item.url)}</a><i>${infoEsc([who, infoDate(entry.createdAt)].filter(Boolean).join(' · '))}</i></span>
        ${infoJumpButton(entry.id)}</div>`;
  }
  return `<div class="ci-row ci-item"><button type="button" class="ci-item-open" data-ci-open="${infoEsc(entry.id)}"><i class="${category.icon} ci-row-icon" aria-hidden="true"></i>
      <span class="ci-detail-text"><b dir="auto">${infoEsc(infoItemName(item))}</b><i>${infoEsc(meta)}</i></span></button>
      ${infoJumpButton(entry.id)}</div>`;
}
function infoCategoryHtml(categoryId) {
  const category = INFO_CATEGORIES.find((item) => item.id === categoryId);
  const items = conversationInfo.items?.[categoryId] || [];
  const shown = items.slice(0, conversationInfo.shown);
  return `<div class="ci-category-head"><button type="button" data-ci-back aria-label="${infoEsc(t('بازگشت', 'Back'))}"><i class="fas ${document.documentElement.dir === 'rtl' ? 'fa-arrow-right' : 'fa-arrow-left'}" aria-hidden="true"></i></button>
      <h3>${infoEsc(t(category.fa, category.en))} <b>${items.length}</b></h3></div>
    ${shown.length ? `<div class="${category.grid ? 'ci-grid' : 'ci-card'}">${shown.map((item) => infoItemHtml(category, item)).join('')}</div>`
    : `<p class="ci-empty">${infoEsc(t('هنوز چیزی در این دسته نیست.', 'Nothing of this kind yet.'))}</p>`}
    ${items.length > shown.length ? `<button type="button" class="ci-more" data-ci-more>${infoEsc(t(`${items.length - shown.length} مورد دیگر`, `${items.length - shown.length} more`))}</button>` : ''}`;
}
/* Pictures for the tiles near the screen, one at a time (the file manager's). */
function watchInfoThumbs(body) {
  conversationInfo.watcher?.disconnect();
  conversationInfo.watcher = new IntersectionObserver((seen) => {
    seen.forEach((item) => {
      if (!item.isIntersecting) return;
      conversationInfo.watcher.unobserve(item.target);
      if (item.target.hasAttribute('data-ci-more')) { item.target.click(); return; }
      queueFileThumb(item.target.dataset.ciThumb);
    });
  }, { rootMargin: '300px' });
  body.querySelectorAll('[data-ci-thumb], [data-ci-more]').forEach((node) => conversationInfo.watcher.observe(node));
}

function renderConversationInfo() {
  const body = infoBody();
  const record = infoRecord(conversationInfo.id);
  if (!body || !record) return;
  if (conversationInfo.view) {
    body.innerHTML = infoCategoryHtml(conversationInfo.view);
    watchInfoThumbs(body);
    return;
  }
  body.innerHTML = infoMainHtml(record);
  body.querySelectorAll('[data-ci-sound]').forEach((select) => { select.value = conversationSoundId(record, select.dataset.ciSound); });
  renderInfoStorage();
}
function renderInfoStorage() {
  const slot = infoBody()?.querySelector('[data-ci-storage]');
  if (!slot || !chatState.fileManagerCache) return;
  const files = chatState.fileManagerCache.filter((file) => file.conversationId === conversationInfo.id);
  const media = files.reduce((sum, file) => sum + file.size, 0);
  const text = new Blob([JSON.stringify(chatState.history[conversationInfo.id] || [])]).size;
  const rows = FILE_CATEGORIES.map((category) => {
    const own = files.filter((file) => file.category === category.id);
    if (!own.length) return '';
    return `<div class="ci-row"><i class="fas ${category.icon} ci-row-icon" aria-hidden="true"></i><span class="ci-row-label">${infoEsc(t(category.fa, category.en))} (${own.length})</span><b class="ci-row-value">${infoEsc(formatVaultBytes(own.reduce((sum, file) => sum + file.size, 0)))}</b></div>`;
  }).join('');
  slot.innerHTML = `<div class="ci-row ci-total"><span class="ci-row-label">${infoEsc(t('جمع', 'Total'))}</span><b class="ci-row-value" data-ci-total="${media + text}">${infoEsc(formatVaultBytes(media + text))}</b></div>
    ${rows}
    <div class="ci-row"><i class="fas fa-comment-dots ci-row-icon" aria-hidden="true"></i><span class="ci-row-label">${infoEsc(t('متن گفتگو', 'Messages'))}</span><b class="ci-row-value">${infoEsc(formatVaultBytes(text))}</b></div>`;
}
/* Only the top of the page, when presence or the profile changes. */
function syncConversationInfoHero() {
  if (!conversationInfoOpen() || conversationInfo.view) return;
  const record = infoRecord(conversationInfo.id);
  const hero = infoBody().querySelector('[data-ci-hero]');
  if (!record || !hero) return;
  const markup = infoHeroHtml(record);
  if (hero.__html === markup) return;
  hero.__html = markup;
  hero.innerHTML = markup;
}
async function refreshConversationInfo() {
  if (!conversationInfoOpen()) return;
  const id = conversationInfo.id;
  conversationInfo.items = collectConversationItems(id);
  chatState.fileManagerCache = (await collectLocalFiles()).filter((file) => !localFileHidden(file));
  chatState.fileManagerHidden = 0;
  if (conversationInfo.id === id) renderConversationInfo();
}

function closeConversationInfo() {
  if (!conversationInfo.id) return;
  const open = conversationInfoOpen();
  conversationInfo.id = '';
  conversationInfo.watcher?.disconnect();
  if (open) closeFullSheet({ silent: true });
}

async function openConversationInfo(id = chatState.activeConversationId) {
  const record = infoRecord(id);
  if (!record || record.clientId === 'system' || conversationLocked(id)) return false;
  Object.assign(conversationInfo, { id, view: '', shown: INFO_BATCH, items: null });
  const sheet = openFullSheet({
    title: t('اطلاعات گفتگو', 'Chat info'),
    build: (body) => {
      const page = document.createElement('div');
      page.className = 'ci';
      page.addEventListener('click', (event) => handleInfoClick(event).catch((error) => console.warn('[Info]', error)));
      page.addEventListener('change', (event) => {
        const select = event.target.closest('[data-ci-sound]');
        if (select) setConversationPreference(conversationInfo.id, select.dataset.ciSound === 'message' ? 'messageToneId' : 'ringtoneId', select.value);
      });
      body.appendChild(page);
    },
    onClose: () => { conversationInfo.id = ''; conversationInfo.watcher?.disconnect(); stopRingtoneLoopForPreview(); },
  });
  if (!sheet) { conversationInfo.id = ''; return false; }
  renderConversationInfo();
  /* A long history is still being read back just after an unlock. */
  if (historyArchive.loading) await historyArchive.loading.catch(() => {});
  await refreshConversationInfo();
  return true;
}
function stopRingtoneLoopForPreview() {
  if (!chatState.pendingIncomingCall && !chatState.pendingIncomingInvite) stopRingtoneLoop();
}

async function openInfoItem(entryId) {
  /* From the Media tab, a photo or a video opens in the media viewer among the
     others of this conversation, when it is here to show; from Photos or
     Videos, in the file viewer, with Delete, as before. */
  if (conversationInfo.view === 'media' && typeof openMediaEntry === 'function' && openMediaEntry(entryId, conversationInfo.id)) return;
  const file = (chatState.fileManagerCache || []).find((item) => item.id === entryId);
  if (file) { await viewLocalFile(entryId); return; }
  /* Not kept on this device: the message itself says how to get it. */
  jumpToInfoMessage(entryId);
}
function jumpToInfoMessage(entryId) {
  closeConversationInfo();
  window.setTimeout(() => {
    const node = showInThread(entryId);
    if (!node) return;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.add('fsearch-ring');
    window.setTimeout(() => node.classList.remove('fsearch-ring'), 3200);
  }, 80);
}

async function handleInfoClick(event) {
  const id = conversationInfo.id;
  const record = infoRecord(id);
  if (!record) return;
  const target = (selector) => event.target.closest(selector);
  if (target('[data-ci-back]')) { conversationInfo.view = ''; renderConversationInfo(); return; }
  const category = target('[data-ci-category]');
  if (category) {
    conversationInfo.view = category.dataset.ciCategory;
    conversationInfo.shown = INFO_BATCH;
    renderConversationInfo();
    infoBody()?.closest('.chat-fullsheet-body')?.scrollTo(0, 0);
    return;
  }
  if (target('[data-ci-more]')) { conversationInfo.shown += INFO_BATCH; renderConversationInfo(); return; }
  const jump = target('[data-ci-jump]');
  if (jump) { jumpToInfoMessage(jump.dataset.ciJump); return; }
  const open = target('[data-ci-open]');
  if (open) { await openInfoItem(open.dataset.ciOpen); return; }
  if (target('[data-ci-photo]')) { openPeerPhotoCard(record); return; }
  const theme = target('[data-ci-theme]');
  if (theme) {
    setConversationPreference(id, 'chatThemeId', theme.dataset.ciTheme === 'theme' ? '' : theme.dataset.ciTheme);
    renderConversationInfo();
    return;
  }
  const play = target('[data-ci-play]');
  if (play) {
    event.preventDefault();
    const slot = play.dataset.ciPlay;
    const sound = conversationSoundId(record, slot);
    if (slot === 'message') { playMessageChime(sound || chatState.profile.messageToneId); return; }
    stopRingtoneLoop();
    chatState.ringFor = sound;
    startRingtoneLoop();
    chatState.ringtoneStopTimer = window.setTimeout(stopRingtoneLoop, 3000);
    return;
  }
  const copy = target('[data-ci-copy]');
  if (copy) {
    await navigator.clipboard?.writeText(copy.dataset.ciCopy).then(() => notify(t('کپی شد.', 'Copied.'), 'success')).catch(() => {});
    return;
  }
  const action = target('[data-ci-do]')?.dataset.ciDo;
  if (!action) return;
  const press = (buttonId) => { closeConversationInfo(); document.getElementById(buttonId)?.click(); };
  if (action === 'message') { closeConversationInfo(); document.getElementById('chatComposer')?.focus(); }
  else if (action === 'voice') press('chatVoiceCallBtn');
  else if (action === 'video') press('chatVideoCallBtn');
  else if (action === 'search') { closeConversationInfo(); window.setTimeout(() => document.getElementById('chatSearchInChatBtn')?.click(), 0); }
  else if (action === 'verify') { closeConversationInfo(); openSafetyPanel(); }
  else if (action === 'mute') { toggleConversationMute(id); renderConversationInfo(); }
  else if (action === 'block') { toggleConversationBlock(id); renderConversationInfo(); }
  else if (action === 'lock') press('chatLockNowBtn');
  else if (action === 'delete') press('chatDeleteConversationBtn');
  else if (action === 'members') { closeConversationInfo(); openSpaceInfoPanel(); }
  else if (action === 'files') {
    Object.assign(fileManagerState(), { person: id, view: 'files', category: 'all', query: '', shown: FILES_BATCH });
    closeConversationInfo();
    window.switchTab?.('vault');
    renderFileManager().catch(() => {});
  }
}

/* The sheet's own back arrow steps out of a category first. */
document.addEventListener('click', (event) => {
  if (!conversationInfo.view || !conversationInfoOpen() || !event.target.closest?.('#chatFullSheet [data-fullsheet-close]')) return;
  event.preventDefault();
  event.stopPropagation();
  conversationInfo.view = '';
  renderConversationInfo();
}, true);
/* Who it is with, tapped at the top of the thread. */
document.addEventListener('click', (event) => {
  if (!event.target.closest?.('#chatActiveAvatar, #chatActivePeerName, #chatActivePeerMeta, #chatActivePeerMood')) return;
  if (!getActiveConversation()) return;
  event.preventDefault();
  openConversationInfo().catch((error) => console.warn('[Info] could not open', error));
});
window.addEventListener('poorija:lock', closeConversationInfo);

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "CONVERSATION_PREF_FIELDS": { get() { return CONVERSATION_PREF_FIELDS; }, set() { throw new TypeError('Assignment to constant variable CONVERSATION_PREF_FIELDS.'); }, configurable: true },
  "INFO_BATCH": { get() { return INFO_BATCH; }, set() { throw new TypeError('Assignment to constant variable INFO_BATCH.'); }, configurable: true },
  "INFO_CATEGORIES": { get() { return INFO_CATEGORIES; }, set() { throw new TypeError('Assignment to constant variable INFO_CATEGORIES.'); }, configurable: true },
  "INFO_LINK_PATTERN": { get() { return INFO_LINK_PATTERN; }, set() { throw new TypeError('Assignment to constant variable INFO_LINK_PATTERN.'); }, configurable: true },
  "conversationInfo": { get() { return conversationInfo; }, set() { throw new TypeError('Assignment to constant variable conversationInfo.'); }, configurable: true },
  "conversationSoundId": { get() { return conversationSoundId; }, set(value) { conversationSoundId = value; }, configurable: true },
  "applyConversationLook": { get() { return applyConversationLook; }, set(value) { applyConversationLook = value; }, configurable: true },
  "infoRecord": { get() { return infoRecord; }, set(value) { infoRecord = value; }, configurable: true },
  "setConversationPreference": { get() { return setConversationPreference; }, set(value) { setConversationPreference = value; }, configurable: true },
  "syncConversationPage": { get() { return syncConversationPage; }, set(value) { syncConversationPage = value; }, configurable: true },
  "infoKindOf": { get() { return infoKindOf; }, set(value) { infoKindOf = value; }, configurable: true },
  "infoEntryListed": { get() { return infoEntryListed; }, set(value) { infoEntryListed = value; }, configurable: true },
  "collectConversationItems": { get() { return collectConversationItems; }, set(value) { collectConversationItems = value; }, configurable: true },
  "infoEsc": { get() { return infoEsc; }, set() { throw new TypeError('Assignment to constant variable infoEsc.'); }, configurable: true },
  "infoDate": { get() { return infoDate; }, set() { throw new TypeError('Assignment to constant variable infoDate.'); }, configurable: true },
  "infoBody": { get() { return infoBody; }, set(value) { infoBody = value; }, configurable: true },
  "conversationInfoOpen": { get() { return conversationInfoOpen; }, set(value) { conversationInfoOpen = value; }, configurable: true },
  "infoSubject": { get() { return infoSubject; }, set(value) { infoSubject = value; }, configurable: true },
  "infoStatus": { get() { return infoStatus; }, set(value) { infoStatus = value; }, configurable: true },
  "infoHeroHtml": { get() { return infoHeroHtml; }, set(value) { infoHeroHtml = value; }, configurable: true },
  "infoActionsHtml": { get() { return infoActionsHtml; }, set(value) { infoActionsHtml = value; }, configurable: true },
  "infoCategoriesHtml": { get() { return infoCategoriesHtml; }, set(value) { infoCategoriesHtml = value; }, configurable: true },
  "infoThemeHtml": { get() { return infoThemeHtml; }, set(value) { infoThemeHtml = value; }, configurable: true },
  "infoSoundHtml": { get() { return infoSoundHtml; }, set(value) { infoSoundHtml = value; }, configurable: true },
  "infoDetailRow": { get() { return infoDetailRow; }, set(value) { infoDetailRow = value; }, configurable: true },
  "infoActionRow": { get() { return infoActionRow; }, set(value) { infoActionRow = value; }, configurable: true },
  "infoDetailsHtml": { get() { return infoDetailsHtml; }, set(value) { infoDetailsHtml = value; }, configurable: true },
  "infoSection": { get() { return infoSection; }, set(value) { infoSection = value; }, configurable: true },
  "infoMainHtml": { get() { return infoMainHtml; }, set(value) { infoMainHtml = value; }, configurable: true },
  "infoItemName": { get() { return infoItemName; }, set(value) { infoItemName = value; }, configurable: true },
  "infoJumpButton": { get() { return infoJumpButton; }, set(value) { infoJumpButton = value; }, configurable: true },
  "infoItemHtml": { get() { return infoItemHtml; }, set(value) { infoItemHtml = value; }, configurable: true },
  "infoCategoryHtml": { get() { return infoCategoryHtml; }, set(value) { infoCategoryHtml = value; }, configurable: true },
  "watchInfoThumbs": { get() { return watchInfoThumbs; }, set(value) { watchInfoThumbs = value; }, configurable: true },
  "renderConversationInfo": { get() { return renderConversationInfo; }, set(value) { renderConversationInfo = value; }, configurable: true },
  "renderInfoStorage": { get() { return renderInfoStorage; }, set(value) { renderInfoStorage = value; }, configurable: true },
  "syncConversationInfoHero": { get() { return syncConversationInfoHero; }, set(value) { syncConversationInfoHero = value; }, configurable: true },
  "refreshConversationInfo": { get() { return refreshConversationInfo; }, set(value) { refreshConversationInfo = value; }, configurable: true },
  "closeConversationInfo": { get() { return closeConversationInfo; }, set(value) { closeConversationInfo = value; }, configurable: true },
  "openConversationInfo": { get() { return openConversationInfo; }, set(value) { openConversationInfo = value; }, configurable: true },
  "stopRingtoneLoopForPreview": { get() { return stopRingtoneLoopForPreview; }, set(value) { stopRingtoneLoopForPreview = value; }, configurable: true },
  "openInfoItem": { get() { return openInfoItem; }, set(value) { openInfoItem = value; }, configurable: true },
  "jumpToInfoMessage": { get() { return jumpToInfoMessage; }, set(value) { jumpToInfoMessage = value; }, configurable: true },
  "handleInfoClick": { get() { return handleInfoClick; }, set(value) { handleInfoClick = value; }, configurable: true },
});
