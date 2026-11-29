/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A message's menu: a held finger selects and opens it without selecting the
 * page's text; it reacts, replies, copies, forwards, pins and deletes; a
 * photograph has it too; an album takes a reaction as a whole or one picture
 * at a time, and the other side sees which; a right click opens it.
 *
 *   node tests/e2e/_local-stack.mjs messagemenu
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs messagemenu
 */
import { openApp, browser, identity, importIdentity, waitFor, ENGINE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const open = (page, fp) => page.evaluate((key) => { const peer = findPeerByAnyKey(key); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages(); }, fp);
const hold = (page, selector) => page.evaluate(async (sel) => {
  const node = document.querySelector(sel);
  node.scrollIntoView({ block: 'center' });
  const r = node.getBoundingClientRect();
  const at = { bubbles: true, pointerType: 'touch', pointerId: 3, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  node.dispatchEvent(new PointerEvent('pointerdown', at));
  await new Promise((resolve) => setTimeout(resolve, 150));
  node.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: at.clientX + 3 }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  document.querySelector(sel)?.dispatchEvent(new PointerEvent('pointerup', at));
  document.querySelector(sel)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 200));
}, selector);
const menu = (page) => page.evaluate(() => {
  const m = document.querySelector('.msg-menu');
  return m ? {
    reactions: m.querySelectorAll('[data-menu-react]').length,
    scope: m.querySelectorAll('[data-menu-scope]').length,
    actions: [...m.querySelectorAll('[data-menu-act] span')].map((n) => n.textContent.trim()),
    fits: (() => { const r = m.querySelector('.msg-menu-card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1; })(),
  } : null;
});
try {
  const A = await openApp('ARIA', { context: { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) } });
  const B = await openApp('BARAN');
  const cards = { ARIA: await identity(A), BARAN: await identity(B) };
  const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
  await importIdentity(A, cards.BARAN);
  await importIdentity(B, cards.ARIA);
  await open(A, fp(cards.BARAN)); await open(B, fp(cards.ARIA));
  for (const text of ['first line', 'second line']) { await A.fill('#chatComposer', text); await A.press('#chatComposer', 'Enter'); await A.click('#chatSendMessageBtn').catch(() => {}); await A.waitForTimeout(600); }
  await A.evaluate(async () => {
    const jobs = [];
    for (let i = 0; i < 3; i += 1) {
      const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 200;
      const g = canvas.getContext('2d'); g.fillStyle = ['#e11', '#1a1', '#11e'][i]; g.fillRect(0, 0, 200, 200);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      jobs.push(sendEncryptedBlob(new File([blob], `a${i}.jpg`, { type: 'image/jpeg' }), 'file', 0, { photo: true, mediaWidth: 200, mediaHeight: 200, albumId: 'album-test-1', albumCount: 3, albumIndex: i }));
    }
    await Promise.all(jobs);
  });
  await waitFor(B, () => document.querySelectorAll('#chatMessages .chat-album [data-chat-photo]').length === 3, { timeoutMs: 60000 });
  await waitFor(A, () => document.querySelectorAll('#chatMessages .chat-album [data-chat-photo]').length === 3, { timeoutMs: 30000 });
  const textBubble = '#chatMessages .chat-message-bubble:not(.chat-photo-bubble).me';

  const style = await A.evaluate((sel) => { const s = getComputedStyle(document.querySelector(`${sel} .chat-message-text`)); return [s.userSelect || s.webkitUserSelect, matchMedia('(pointer: coarse)').matches]; }, textBubble);
  check('on a touch screen the thread’s text is not selected by a held finger', style[0] === 'none' || style[1] === false, JSON.stringify(style));
  await hold(A, textBubble);
  let m = await menu(A);
  const selected = await A.evaluate(() => ({ mode: chatState.selectionMode, count: chatState.selectedMessages.size, text: String(getSelection()) }));
  check('a held finger selects the message', selected.mode && selected.count === 1 && !selected.text, JSON.stringify(selected));
  check('and opens its menu with reactions', m && m.reactions >= 7 && m.fits, JSON.stringify(m));
  check('with reply, copy, pin, forward, delete and select', m && [/پاسخ|Reply/i, /کپی|Copy/i, /سنجاق|Pin/i, /هدایت|Forward/i, /حذف|Delete/i, /انتخاب|Select/i].every((re) => m.actions.some((a) => re.test(a))), JSON.stringify(m?.actions));
  await A.evaluate((sel) => { const other = document.querySelectorAll(sel)[1]; other.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); other.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' })); other.click(); }, textBubble);
  await A.waitForTimeout(400);
  check('a tap on another message puts the menu away and picks it too', (await menu(A)) === null && await A.evaluate(() => chatState.selectedMessages.size === 2));
  await A.evaluate(() => exitSelectionMode());

  await A.waitForTimeout(900);
  await A.evaluate((sel) => document.querySelector(sel).click(), textBubble);
  check('a tap on a message still shows its actions', await A.evaluate((sel) => Boolean(document.querySelector(`${sel}.selected`)), textBubble));
  await A.evaluate((sel) => document.querySelector(sel).click(), textBubble);

  await hold(A, '#chatMessages .chat-album .chat-message-bubble:nth-child(2) .chat-photo');
  m = await menu(A);
  const viewer = await A.evaluate(() => Boolean(document.querySelector('.photo-viewer.is-open, .chat-photo-viewer:not(.hidden), .pv-root')));
  check('a held finger on a photograph opens the menu, not the photograph', m && m.reactions >= 7 && !viewer, JSON.stringify([m, viewer]));
  check('in an album it offers this one or the whole album', m?.scope === 2, JSON.stringify(m));
  await A.evaluate(() => { document.querySelector('[data-menu-scope="album"]').click(); document.querySelector('[data-menu-react="❤️"], [data-menu-react]').click(); });
  const emoji = await A.evaluate(() => Object.values(chatState.history[chatState.activeConversationId].find((e) => e.albumReactions)?.albumReactions || {})[0] || '');
  check('a reaction to the whole album sits under the album', Boolean(emoji) && await A.evaluate(() => document.querySelectorAll('#chatMessages .chat-album-reactions .chat-reaction-chip').length === 1), emoji);
  check('and the other side sees it on the album', await waitFor(B, () => document.querySelectorAll('#chatMessages .chat-album-reactions .chat-reaction-chip').length === 1, { timeoutMs: 20000 }));
  await A.waitForTimeout(900);
  await hold(A, '#chatMessages .chat-album .chat-message-bubble:nth-child(2) .chat-photo');
  await A.evaluate(() => { document.querySelectorAll('[data-menu-react]')[1].click(); });
  const one = await A.evaluate(() => chatState.history[chatState.activeConversationId].filter((e) => e.albumId === 'album-test-1').map((e) => Object.keys(e.reactions || {}).length));
  check('a reaction to one picture goes on that picture alone', JSON.stringify(one) === '[0,1,0]', JSON.stringify(one));
  check('and the other side sees it there', await waitFor(B, () => chatState.history[chatState.activeConversationId].filter((e) => e.albumId === 'album-test-1').map((e) => Object.keys(e.reactions || {}).length).join() === '0,1,0', { timeoutMs: 20000 }));
  const layout = await A.evaluate(() => { const tiles = [...document.querySelectorAll('#chatMessages .chat-album > .chat-message-bubble .chat-photo')].map((n) => Math.round(n.getBoundingClientRect().width)); const meta = [...document.querySelectorAll('#chatMessages .chat-album > .chat-message-bubble > .chat-message-meta')].filter((n) => n.getClientRects().length).length; return { tiles, meta }; });
  check('the album keeps its grid and its one time line', layout.tiles[0] > layout.tiles[1] * 1.7 && layout.tiles[1] === layout.tiles[2] && layout.meta === 1, JSON.stringify(layout));

  await A.waitForTimeout(900);
  await hold(A, '#chatMessages .chat-album .chat-message-bubble:nth-child(1) .chat-photo');
  await A.evaluate(() => { document.querySelector('[data-menu-scope="album"]').click(); const n = [...document.querySelectorAll('[data-menu-act]')]; n.find((b) => /انتخاب|Select/i.test(b.textContent)).click(); });
  check('selecting the whole album picks all its pictures', await A.evaluate(() => chatState.selectionMode && chatState.selectedMessages.size === 3), String(await A.evaluate(() => chatState.selectedMessages.size)));
  await A.evaluate(() => exitSelectionMode());
  await A.evaluate(() => document.querySelector('#chatMessages .chat-album .chat-media-more').click());
  check('the button on a picture opens the same menu', Boolean(await menu(A)) && await A.evaluate(() => !chatState.selectionMode));
  await A.keyboard.press('Escape');

  await B.evaluate(() => { const node = document.querySelector('#chatMessages .chat-message-bubble'); const r = node.getBoundingClientRect(); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })); });
  m = await menu(B);
  check('on a desktop a right click opens it, without selecting', m && m.fits && await B.evaluate(() => !chatState.selectionMode), JSON.stringify(m));
  await B.evaluate(() => [...document.querySelectorAll('[data-menu-act]')].find((b) => /پاسخ|Reply/i.test(b.textContent)).click());
  check('and its reply starts a reply', await B.evaluate(() => !document.getElementById('chatComposerContext')?.classList.contains('hidden')));
  check('no page errors', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].join(' | '));
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
