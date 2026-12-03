/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Conversations for the decoy profile.
 *
 * The decoy (the alternate profile, opened by its own password) was created at
 * setup with contacts, notes, logins and keys (js/vault-profiles.js
 * generateDecoyContent) but no messages: a messenger with names in it and not
 * one word ever said looks like what it is. The first time the decoy opens, its
 * contacts are given ordinary conversations: everyday lines in Persian or
 * English, a few photographs and stickers drawn here on the device, spread over
 * the past weeks. Everything is written into the decoy's own storage, under its
 * own key, exactly as real conversations are; nothing of the real profile is
 * read. Done once per profile, and never in the primary profile. */

/* Named for what every profile records (it is set in the primary profile too,
   without seeding anything), so the key's presence says nothing about which
   profile is which. */
const DECOY_SEED_FLAG = 'poorija_chat_welcome_done';

const DECOY_LINES_FA = [
  'سلام، خوبی؟', 'ممنون، تو چطوری؟', 'فردا ساعت چند می‌بینیمت؟', 'ساعت ۵ خوبه؟', 'باشه، می‌بینمت',
  'رسیدی خونه؟', 'آره، مرسی', 'عکس‌ها رو دیدی؟', 'خیلی قشنگ بود', 'شام چی بگیریم؟', 'پیتزا؟',
  'من امروز خیلی خسته‌ام', 'استراحت کن', 'قبض برق رو پرداخت کردی؟', 'آره دیروز', 'تولدت مبارک! 🎉',
  'دستت درد نکنه', 'جلسه به سه‌شنبه موکول شد', 'خبرم کن', 'کجایی؟', 'تو ترافیکم', 'ده دقیقه دیگه می‌رسم',
  'فیلم دیشب رو دیدی؟', 'نه هنوز', 'آخر هفته میای کوه؟', 'اگه هوا خوب باشه حتماً', 'نون یادت نره',
  'کتابی که گفتی رو خریدم', 'چه خوب، خوندی بگو', 'مامان سلام رسوند', 'سلام برسون', 'شب بخیر',
];
const DECOY_LINES_EN = [
  'Hey, how are you?', 'Good, thanks. You?', 'Are we still on for tomorrow?', 'Yes, 5 pm works', 'See you then',
  'Did you get home ok?', 'Yep, thanks', 'Did you see the photos?', 'They look great', 'What should we get for dinner?',
  'Pizza?', 'Long day today', 'Get some rest', 'Meeting moved to Tuesday', 'Let me know', 'Running 10 min late',
  'No worries', 'Happy birthday! 🎉', 'Thank you!', 'Hiking this weekend?', 'If the weather holds', 'Good night',
];
const DECOY_STICKER_FACES = ['😂', '😍', '👍', '🙏', '😎', '🥳', '😴', '❤️', '😅', '🤔', '🌸', '☕'];

function decoyRandom(n) { return crypto.getRandomValues(new Uint32Array(1))[0] % n; }
function decoyPick(list) { return list[decoyRandom(list.length)]; }

/* A soft gradient sky over hills, drawn here: an ordinary-looking photo. */
async function decoyPhotoBlob() {
  const width = 960;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d');
  const hue = decoyRandom(360);
  const sky = g.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, `hsl(${hue}, 55%, 72%)`);
  sky.addColorStop(1, `hsl(${(hue + 40) % 360}, 45%, 88%)`);
  g.fillStyle = sky;
  g.fillRect(0, 0, width, height);
  g.fillStyle = `hsla(${(hue + 30) % 360}, 80%, 92%, 0.9)`;
  g.beginPath(); g.arc(200 + decoyRandom(560), 140 + decoyRandom(120), 50 + decoyRandom(40), 0, Math.PI * 2); g.fill();
  for (let layer = 0; layer < 3; layer += 1) {
    g.fillStyle = `hsl(${(hue + 120 + layer * 15) % 360}, ${30 + layer * 8}%, ${42 - layer * 9}%)`;
    g.beginPath();
    g.moveTo(0, height);
    const base = height * (0.55 + layer * 0.12);
    for (let x = 0; x <= width; x += 48) g.lineTo(x, base - 40 * Math.sin((x / width) * Math.PI * (2 + layer) + hue) - decoyRandom(18));
    g.lineTo(width, height);
    g.closePath();
    g.fill();
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

/* An emoji on a transparent square: what a sticker from a pack looks like. */
async function decoyStickerBlob() {
  const side = 256;
  const canvas = document.createElement('canvas');
  canvas.width = side; canvas.height = side;
  const g = canvas.getContext('2d');
  g.font = '200px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(decoyPick(DECOY_STICKER_FACES), side / 2, side / 2 + 10);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

async function seedDecoyConversations() {
  if (typeof profileIsPrimary !== 'function') return false;
  try { if (localStorage.getItem(DECOY_SEED_FLAG)) return false; } catch (_error) { return false; }
  if (profileIsPrimary()) {
    try { localStorage.setItem(DECOY_SEED_FLAG, '1'); } catch (_error) { /* next time */ }
    return false;
  }
  const contacts = (chatState.peers || []).filter((peer) => peer && !peer.type && peer.manual).slice(0, 8);
  if (!contacts.length) return false;
  if (Object.values(chatState.history || {}).some((list) => Array.isArray(list) && list.length)) {
    try { localStorage.setItem(DECOY_SEED_FLAG, '1'); } catch (_error) { /* next time */ }
    return false;
  }
  const now = Date.now();
  const DAY = 86400000;
  for (const [index, peer] of contacts.entries()) {
    const persian = /[؀-ۿ]/.test(String(peer.username || peer.name || ''));
    const lines = persian ? DECOY_LINES_FA : DECOY_LINES_EN;
    const key = getConversationKey(peer);
    const count = 8 + decoyRandom(10);
    /* Every conversation has at least one picture: a photo or a sticker. */
    const mediaAt = new Set([2 + decoyRandom(count - 3)]);
    if (decoyRandom(2) === 0) mediaAt.add(1 + decoyRandom(count - 1));
    /* The newest conversation is from today, the oldest a few weeks back. */
    let at = now - (index * 3 + 1 + decoyRandom(4)) * DAY - decoyRandom(DAY / 2);
    const list = [];
    for (let n = 0; n < count; n += 1) {
      at += 60000 * (2 + decoyRandom(240));
      if (at > now - 60000) at = now - 60000 * (count - n);
      const out = decoyRandom(2) === 0;
      const createdAt = new Date(at).toISOString();
      const base = {
        id: generateId(out ? 'msg' : 'in'),
        direction: out ? 'out' : 'in',
        status: out ? 'read' : 'delivered',
        createdAt,
        readAt: createdAt,
        senderName: out ? (chatState.profile?.name || '') : (peer.username || peer.name || ''),
      };
      const roll = mediaAt.has(n) ? decoyRandom(2) : decoyRandom(12);
      if (roll === 0) {
        const blob = await decoyPhotoBlob();
        if (!blob) continue;
        const entry = { ...base, id: generateId('file'), type: 'file', photo: true, name: `IMG_${String(1000 + decoyRandom(8999))}.jpg`, mime: 'image/jpeg', size: blob.size, mediaWidth: 960, mediaHeight: 720, downloadUrl: '' };
        await persistMessageMedia(key, { id: entry.id, type: 'file', name: entry.name, mime: entry.mime, createdAt }, blob);
        list.push(entry);
      } else if (roll === 1) {
        const blob = await decoyStickerBlob();
        if (!blob) continue;
        const entry = { ...base, id: generateId('file'), type: 'sticker', stickerKind: 'image', name: 'sticker.png', mime: 'image/png', size: blob.size, downloadUrl: '' };
        await persistMessageMedia(key, { id: entry.id, type: 'sticker', name: entry.name, mime: entry.mime, stickerKind: 'image', createdAt }, blob);
        list.push(entry);
      } else {
        list.push({ ...base, type: 'text', text: decoyPick(lines) });
      }
    }
    if (list.length) chatState.history[key] = list;
  }
  try { localStorage.setItem(DECOY_SEED_FLAG, '1'); } catch (_error) { /* seeded anyway */ }
  storeHistory();
  saveContacts();
  renderPeers();
  return true;
}

window.addEventListener('poorija:unlock', () => {
  /* After the chat has read this profile's own storage (35-…-2.js). */
  setTimeout(() => { seedDecoyConversations().catch((error) => console.warn('[Chat] could not prepare conversations:', error?.message || error)); }, 1500);
});

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "DECOY_SEED_FLAG": { get() { return DECOY_SEED_FLAG; }, set() { throw new TypeError('Assignment to constant variable DECOY_SEED_FLAG.'); }, configurable: true },
  "DECOY_LINES_FA": { get() { return DECOY_LINES_FA; }, set() { throw new TypeError('Assignment to constant variable DECOY_LINES_FA.'); }, configurable: true },
  "DECOY_LINES_EN": { get() { return DECOY_LINES_EN; }, set() { throw new TypeError('Assignment to constant variable DECOY_LINES_EN.'); }, configurable: true },
  "DECOY_STICKER_FACES": { get() { return DECOY_STICKER_FACES; }, set() { throw new TypeError('Assignment to constant variable DECOY_STICKER_FACES.'); }, configurable: true },
  "decoyRandom": { get() { return decoyRandom; }, set(value) { decoyRandom = value; }, configurable: true },
  "decoyPick": { get() { return decoyPick; }, set(value) { decoyPick = value; }, configurable: true },
  "decoyPhotoBlob": { get() { return decoyPhotoBlob; }, set(value) { decoyPhotoBlob = value; }, configurable: true },
  "decoyStickerBlob": { get() { return decoyStickerBlob; }, set(value) { decoyStickerBlob = value; }, configurable: true },
  "seedDecoyConversations": { get() { return seedDecoyConversations; }, set(value) { seedDecoyConversations = value; }, configurable: true },
});
