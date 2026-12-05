/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A conversation's page, opened by tapping the other side: who it is, what was
 * shared, sorted by kind, the space it takes, its own colours and sounds, and
 * that those choices stay on this device across a reload.
 *
 *   node tests/e2e/_local-stack.mjs convinfo
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs convinfo
 */
import { openApp, browser, identity, importIdentity, waitFor, ENGINE, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const open = (page, key) => page.evaluate((k) => { const peer = findPeerByAnyKey(k); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages(); }, key);
const reload = async (page) => {
  await page.reload({ waitUntil: 'load' });
  await waitFor(page, () => Boolean(document.getElementById('unlockPassword')) && typeof window.unlockApp === 'function', { timeoutMs: 60000 });
  await page.waitForTimeout(1200);
  await page.evaluate((p) => { const el = document.getElementById('unlockPassword'); el.value = p; el.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp(); }, PASS);
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && typeof openConversationInfo === 'function' && chatState.peers.length > 0, { timeoutMs: 60000 });
  await page.waitForTimeout(1500);
};
const page$ = (page) => page.evaluate(() => {
  const body = document.querySelector('#chatFullSheet:not(.hidden) .ci');
  if (!body) return null;
  const scroller = body.closest('.chat-fullsheet-body');
  return {
    name: body.querySelector('.ci-name')?.textContent.trim(),
    status: body.querySelector('[data-ci-status]')?.textContent.trim(),
    avatar: Boolean(body.querySelector('.ci-avatar')),
    actions: [...body.querySelectorAll('.ci-actions [data-ci-do]')].map((n) => n.dataset.ciDo),
    counts: Object.fromEntries([...body.querySelectorAll('[data-ci-count]')].map((n) => [n.dataset.ciCount, n.textContent])),
    total: Number(body.querySelector('[data-ci-total]')?.dataset.ciTotal || 0),
    themes: body.querySelectorAll('[data-ci-theme]').length,
    sounds: body.querySelectorAll('[data-ci-sound]').length,
    overflow: scroller.scrollWidth - scroller.clientWidth,
    wide: [...body.querySelectorAll('*')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && !n.closest('.ci-themes') && (r.right > innerWidth + 1 || r.left < -1); }).map((n) => n.className).slice(0, 4),
  };
});
const bubbleColour = (page) => page.evaluate(() => getComputedStyle(document.querySelector('#chatMessages .chat-message-bubble.them:not(.chat-photo-bubble):not(.chat-sticker-bubble)')).backgroundColor);

try {
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) };
  const A = await openApp('ARIA');
  let B = await openApp('BARAN', { context: phone });
  const cards = { ARIA: await identity(A), BARAN: await identity(B) };
  await importIdentity(A, cards.BARAN);
  await importIdentity(B, cards.ARIA);
  await open(A, fp(cards.BARAN)); await open(B, fp(cards.ARIA));
  await A.fill('#chatComposer', 'see https://example.org/page, and (https://example.com/a?b=1).');
  await A.click('#chatSendMessageBtn');
  await A.waitForTimeout(800);
  await A.evaluate(async () => {
    const png = await new Promise((resolve) => { const c = document.createElement('canvas'); c.width = 120; c.height = 90; const g = c.getContext('2d'); g.fillStyle = '#27a'; g.fillRect(0, 0, 120, 90); c.toBlob(resolve, 'image/png'); });
    const bytes = (n) => new Uint8Array(n).map((_, i) => i % 251);
    const gif = Uint8Array.from(atob('R0lGODlhCAAIAPABAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQEFAAAACwAAAAACAAIAAACB4SPqcvtD1wAIfkEBQ=='), (c) => c.charCodeAt(0));
    await sendEncryptedBlob(new File([png], 'one.png', { type: 'image/png' }), 'file', 0, { photo: true, mediaWidth: 120, mediaHeight: 90 });
    await sendEncryptedBlob(new File([png], 'two.png', { type: 'image/png' }), 'file', 0, { photo: true, mediaWidth: 120, mediaHeight: 90 });
    await sendEncryptedBlob(new File([bytes(4000)], 'clip.webm', { type: 'video/webm' }), 'file', 1000, { video: true, mediaWidth: 64, mediaHeight: 64 });
    await sendEncryptedBlob(new File([bytes(3000)], 'song.mp3', { type: 'audio/mpeg' }), 'file', 0);
    await sendEncryptedBlob(new File([bytes(2000)], 'voice.webm', { type: 'audio/webm' }), 'voice', 1500);
    await sendEncryptedBlob(new File([gif], 'fun.gif', { type: 'image/gif' }), 'file', 0);
    await sendEncryptedBlob(new File([bytes(5000)], 'paper.pdf', { type: 'application/pdf' }), 'file', 0);
    await sendEncryptedBlob(new File([png], 'st.png', { type: 'image/png' }), 'sticker', 0, { stickerKind: 'image', stickerEmoji: '' });
  });
  await waitFor(B, () => (chatState.history[chatState.activeConversationId] || []).filter((e) => e.type !== 'text').length >= 8, { timeoutMs: 90000 });
  const textArrived = await waitFor(B, () => (chatState.history[chatState.activeConversationId] || []).some((e) => String(e.text || '').includes('example.org')), { timeoutMs: 30000 });
  if (!textArrived) console.log('   text on A:', JSON.stringify(await A.evaluate(() => (chatState.history[chatState.activeConversationId] || []).map((e) => [e.type, e.status, String(e.text || '').slice(0, 40)]))), 'B:', JSON.stringify(await B.evaluate(() => (chatState.history[chatState.activeConversationId] || []).map((e) => [e.type, String(e.text || '').slice(0, 40)]))));
  await waitFor(B, async () => (await collectLocalFiles()).filter((f) => f.conversationId === chatState.activeConversationId).length >= 8, { timeoutMs: 30000 });

  await B.click('#chatActivePeerName');
  await B.waitForTimeout(1200);
  let s = await page$(B);
  const shownName = await B.evaluate(() => conversationRecordById(chatState.activeConversationId).username);
  check('tapping the name opens the page: picture, name, status', s && s.avatar && s.name === shownName && s.status.length > 2, JSON.stringify([s, shownName]));
  check('with message, call, video, alerts, search and key actions', s && ['message', 'voice', 'video', 'mute', 'search', 'verify'].every((a) => s.actions.includes(a)), JSON.stringify(s?.actions));
  const expected = { media: '3', photos: '2', videos: '1', music: '1', voice: '1', links: '2', gifs: '1', stickers: '1', files: '1' };
  check('every kind is counted: media, photos, videos, music, voice, links, GIFs, stickers, files', s && JSON.stringify(s.counts) === JSON.stringify(expected), JSON.stringify(s?.counts));
  const disk = await B.evaluate(async () => { const id = chatState.activeConversationId; return (await collectLocalFiles()).filter((f) => f.conversationId === id).reduce((n, f) => n + f.size, 0) + new Blob([JSON.stringify(chatState.history[id])]).size; });
  check('the space shown is what this chat holds on the device', s && Math.abs(s.total - disk) < 200 && disk > 14000, `${s?.total} vs ${disk}`);
  check('it has colours and two sounds, and fits a phone', s && s.themes >= 6 && s.sounds === 2 && s.overflow <= 1 && !s.wide.length, JSON.stringify(s));

  await B.click('[data-ci-category="photos"]');
  await B.waitForTimeout(2500);
  const grid = await B.evaluate(() => ({ tiles: document.querySelectorAll('.ci-tile').length, pictures: document.querySelectorAll('.ci-tile img').length }));
  check('the photos open as a grid with their pictures', grid.tiles === 2 && grid.pictures === 2, JSON.stringify(grid));
  await B.click('.ci-tile');
  await B.waitForTimeout(700);
  check('a tile opens the picture, with save and delete', await B.evaluate(() => Boolean(document.querySelector('#fileViewer img') && document.querySelector('#fileViewer [data-viewer="save"]') && document.querySelector('#fileViewer [data-viewer="delete"]'))));
  await B.click('#fileViewer [data-viewer="close"]');
  await B.click('#chatFullSheet [data-fullsheet-close]');
  await B.waitForTimeout(400);
  check('back from a kind returns to the page, not out of it', Boolean((await page$(B))?.counts.photos));
  await B.click('[data-ci-category="links"]');
  const links = await B.evaluate(() => [...document.querySelectorAll('.ci-item a')].map((a) => a.getAttribute('href')).sort());
  check('the links are listed whole, without the punctuation around them', JSON.stringify(links) === JSON.stringify(['https://example.com/a?b=1', 'https://example.org/page']), JSON.stringify(links));
  await B.click('.ci-item [data-ci-jump]');
  await B.waitForTimeout(800);
  check('and each can be shown in the chat', await B.evaluate(() => !document.querySelector('#chatFullSheet:not(.hidden)') && Boolean(document.querySelector('#chatMessages .fsearch-ring'))));

  /* The photo grid asked for before the device's file list has been read (a phone with a lot of media): the tiles
     used to be marked done with no picture and stayed icons for the whole session. */
  await B.evaluate(() => {
    fileThumbs.clear();
    fileThumbFailures.clear();
    chatState.fileManagerCache = [];
    window.__slowCollect = window.collectLocalFiles;
    window.collectLocalFiles = async () => { await new Promise((resolve) => setTimeout(resolve, 2500)); return window.__slowCollect(); };
  });
  await B.click('#chatActivePeerName');
  await B.waitForTimeout(300);
  await B.click('[data-ci-category="photos"]');
  await B.waitForTimeout(5000);
  const lateGrid = await B.evaluate(() => ({ tiles: document.querySelectorAll('.ci-tile').length, pictures: document.querySelectorAll('.ci-tile img').length }));
  check('the photo grid gets its pictures even when opened before the file list is read', lateGrid.tiles === 2 && lateGrid.pictures === 2, JSON.stringify(lateGrid));
  await B.evaluate(() => { window.collectLocalFiles = window.__slowCollect; });
  await B.click('#chatFullSheet [data-fullsheet-close]').catch(() => {});
  await B.waitForTimeout(300);
  await B.click('#chatFullSheet [data-fullsheet-close]').catch(() => {});
  await B.waitForTimeout(400);

  const before = await bubbleColour(B);
  await B.click('#chatActiveAvatar');
  await B.waitForTimeout(900);
  await B.click('[data-ci-theme="forest"]');
  await B.selectOption('[data-ci-sound="message"]', { index: 3 });
  await B.selectOption('[data-ci-sound="call"]', { index: 2 });
  const chosen = await B.evaluate(() => { const r = conversationRecordById(chatState.activeConversationId); return [r.chatThemeId, r.messageToneId, r.ringtoneId]; });
  await B.click('.ci-actions [data-ci-do="mute"]');
  await B.waitForTimeout(300);
  await B.click('#chatFullSheet [data-fullsheet-close]');
  await B.waitForTimeout(400);
  const after = await bubbleColour(B);
  check('its own colours change this thread', chosen[0] === 'forest' && before !== after, `${before} -> ${after}`);
  await B.evaluate(() => { openSavedMessages(); appendHistory('saved', { id: 'saved-x', direction: 'in', type: 'text', text: 'kept', createdAt: new Date().toISOString() }); });
  await B.waitForTimeout(500);
  const elsewhere = await B.evaluate(() => document.querySelector('#content-chat .chat-thread').style.getPropertyValue('--ap-bubble-me'));
  check('and no other chat', elsewhere === '', elsewhere);
  await B.click('#chatActivePeerName');
  await B.waitForTimeout(800);
  s = await page$(B);
  check('Saved Messages has its page too, without calls', s && !s.actions.includes('voice') && s.actions.includes('search') && s.sounds === 0 && s.themes >= 6, JSON.stringify(s));
  await B.evaluate(() => closeConversationInfo());

  await reload(B);
  await open(B, fp(cards.ARIA));
  const kept = await B.evaluate(() => { const r = conversationRecordById(chatState.activeConversationId); return { prefs: [r.chatThemeId, r.messageToneId, r.ringtoneId], muted: r.muted, colour: document.querySelector('#content-chat .chat-thread').style.getPropertyValue('--ap-bubble-me') }; });
  check('after a reload the colours, sounds and mute are still there', JSON.stringify(kept.prefs) === JSON.stringify(chosen) && chosen[1] && chosen[2] && kept.muted === true && kept.colour, JSON.stringify([kept, chosen]));

  /* A presence record or a card from outside does not set or clear them. */
  const merged = await B.evaluate(() => { const r = conversationRecordById(chatState.activeConversationId); mergePeerRecord({ clientId: r.clientId, peerId: r.peerId, fingerprint: r.fingerprint, username: r.username, chatThemeId: 'rose', ringtoneId: 'x' }, { online: true }); const n = conversationRecordById(chatState.activeConversationId); return [n.chatThemeId, n.messageToneId, n.ringtoneId]; });
  check('what arrives from outside neither sets nor clears them', JSON.stringify(merged) === JSON.stringify(chosen), JSON.stringify(merged));

  await B.evaluate(() => {
    toggleConversationMute(chatState.activeConversationId);
    window.__tones = [];
    const chime = playMessageChime; playMessageChime = (id) => { window.__tones.push(id || ''); return chime(id); };
    const ring = playRingtonePattern; playRingtonePattern = (id) => { (window.__rings ||= []).push(id); return ring(id); };
    openSavedMessages();
  });
  await open(A, fp(cards.BARAN));
  await A.fill('#chatComposer', 'ping for the tone');
  await A.click('#chatSendMessageBtn');
  await waitFor(B, () => window.__tones.length > 0, { timeoutMs: 30000 });
  check('a message from them plays their sound', await B.evaluate((id) => window.__tones.includes(id), chosen[1]), JSON.stringify(await B.evaluate(() => window.__tones)));
  await A.click('#chatVoiceCallBtn');
  const rang = await waitFor(B, () => (window.__rings || []).length > 0, { timeoutMs: 40000 });
  check('a call from them rings with their ringtone', rang && await B.evaluate((id) => window.__rings[0] === id, chosen[2]), JSON.stringify(await B.evaluate(() => window.__rings || [])));
  await A.evaluate(() => endCurrentCall());
  await B.waitForTimeout(1500);
  for (const page of [A, B]) await page.evaluate(() => { stopRingtoneLoop(); document.getElementById('chatIncomingCallModal')?.remove(); document.getElementById('chatFloatingCall')?.classList.add('hidden'); });
  await open(B, fp(cards.ARIA));
  const locked = await B.evaluate(async () => { const real = conversationLocked; conversationLocked = () => true; const opened = await openConversationInfo(); conversationLocked = real; return { opened, shown: Boolean(document.querySelector('#chatFullSheet:not(.hidden) .ci')) }; });
  check('a locked chat has no page', locked.opened === false && !locked.shown, JSON.stringify(locked));

  await A.setViewportSize({ width: 1280, height: 800 });
  await A.evaluate(() => { window.PoorijaApp.state.language = 'fa'; document.documentElement.dir = 'rtl'; document.getElementById('toastStack')?.replaceChildren(); });
  await open(A, fp(cards.BARAN));
  await A.click('#chatActivePeerName');
  await A.waitForTimeout(900);
  s = await page$(A);
  check('on a desktop, in Persian, it fits and reads in Persian', s && s.overflow <= 1 && !s.wide.length && /[آ-ی]/.test(String(s.status)), JSON.stringify(s));
  check('no page errors', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].join(' | '));

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
