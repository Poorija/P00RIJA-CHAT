/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A long conversation on a phone: it opens at the newest message with a bounded
 * number drawn, older ones come as the reader scrolls up without the view
 * jumping, all the way to the first, newer ones on the way back; a quoted
 * message far away is reached by a tap; and a redraw leaves pictures where
 * they are, playing.
 *
 *   node tests/e2e/_local-stack.mjs longthread
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs longthread
 */
import { openApp, browser, identity, importIdentity, waitFor, ENGINE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const TOTAL = 2000;
try {
  const A = await openApp('ARIA', { context: { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) } });
  const B = await openApp('BARAN');
  const card = await identity(B);
  await importIdentity(A, card);
  await A.waitForTimeout(1000);
  const fp = JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
  await A.evaluate(async ({ key, total }) => {
    const peer = findPeerByAnyKey(key);
    const conversation = getConversationKey(peer);
    const gif = Uint8Array.from(atob('R0lGODlhCAAIAPEAAP8AAAD/AAAA/wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAACAAIAAACB4yPqcvtbwoAIfkEAAoAAAAsAAAAAAgACAAAAgeUj6nL7W8KADs='), (c) => c.charCodeAt(0));
    const list = [];
    for (let i = 0; i < total; i += 1) {
      list.push({ id: `long-${i}`, direction: i % 3 ? 'in' : 'out', type: 'text', text: `line number ${i} of a long conversation`, status: 'seen', createdAt: new Date(Date.now() - (total - i) * 60000).toISOString(), expiresAt: '', replyToId: i === total - 2 ? 'long-37' : '', unread: false, seenAckSent: true });
    }
    for (const i of [total - 6, total - 4]) {
      const blob = new Blob([gif], { type: 'image/gif' });
      Object.assign(list[i], { type: 'sticker', stickerKind: 'image', gif: true, name: 'x.gif', mime: 'image/gif', mediaWidth: 8, mediaHeight: 8, text: '' });
      await persistMessageMedia(conversation, list[i], blob);
    }
    chatState.history[conversation] = list;
    chatState.activeConversationId = conversation;
    chatState.activePeerClientId = peer.clientId || '';
    setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages();
  }, { key: fp, total: TOTAL });
  await A.waitForTimeout(2500);
  const state = () => A.evaluate(() => {
    const panel = document.getElementById('chatMessages');
    const bubbles = [...panel.querySelectorAll('.chat-message-bubble[data-id]')];
    return { count: bubbles.length, first: bubbles[0]?.dataset.id, last: bubbles.at(-1)?.dataset.id, fromBottom: Math.round(panel.scrollHeight - panel.scrollTop - panel.clientHeight), top: Math.round(panel.scrollTop), notes: [...panel.querySelectorAll('[data-chat-more]')].map((n) => n.dataset.chatMore) };
  });
  let s = await state();
  check('opens at the newest message', s.last === `long-${TOTAL - 1}` && s.fromBottom < 90, JSON.stringify(s));
  check('with a bounded number drawn', s.count >= 40 && s.count <= 110, String(s.count));
  check('and says there are earlier ones', s.notes.includes('older'), JSON.stringify(s.notes));

  /* A redraw keeps the picture element: it goes on playing. */
  await A.evaluate(() => { window.__gif = document.querySelector(`[data-id="long-${2000 - 4}"] img`); window.__gif.__mark = 1; });
  await A.evaluate(() => { renderMessages(); const e = chatState.history[chatState.activeConversationId].at(-1); e.status = 'delivered'; renderMessages(); chatState.history[chatState.activeConversationId].find((x) => x.id === 'long-1996').status = 'opened'; renderMessages(); });
  const kept = await A.evaluate(() => { const now = document.querySelector('[data-id="long-1996"] img'); return { same: now === window.__gif && now.__mark === 1, src: Boolean(now?.getAttribute('src')) }; });
  check('redraws keep the same picture element, even for the bubble that changed', kept.same && kept.src, JSON.stringify(kept));

  /* Scrolling up draws earlier ones without moving what is being read. */
  const seen = new Set();
  let jumps = 0;
  let steps = 0;
  let most = 0;
  for (; steps < 600; steps += 1) {
    const step = await A.evaluate(async () => {
      const panel = document.getElementById('chatMessages');
      panel.style.scrollBehavior = 'auto';
      panel.scrollTop = Math.max(0, panel.scrollTop - 700);
      const mark = [...panel.querySelectorAll('.chat-message-bubble[data-id]')].find((b) => b.offsetTop + b.offsetHeight > panel.scrollTop + 100);
      const before = mark ? mark.offsetTop - panel.scrollTop : 0;
      await new Promise((resolve) => setTimeout(resolve, 60));
      const again = mark && panel.querySelector(`[data-id="${mark.dataset.id}"]`);
      const bubbles = [...panel.querySelectorAll('.chat-message-bubble[data-id]')];
      return { drift: again ? Math.abs((again.offsetTop - panel.scrollTop) - before) : 0, first: bubbles[0]?.dataset.id, count: bubbles.length, top: panel.scrollTop };
    });
    if (step.drift > 40) jumps += 1;
    most = Math.max(most, step.count);
    seen.add(step.first);
    if (step.first === 'long-0' && step.top < 5) break;
  }
  check('scrolling up reaches the very first message', seen.has('long-0'), `${steps} steps, earliest drawn ${[...seen].at(-1)}`);
  check('the line being read stays where it is while earlier ones arrive', jumps <= 2, `${jumps} jumps in ${steps} steps`);
  check('never more than the limit drawn at once', most <= 245, String(most));
  s = await state();
  check('far up, it says there are newer ones', s.notes.includes('newer'), JSON.stringify(s));
  for (let i = 0; i < 600; i += 1) {
    const done = await A.evaluate(async () => {
      const panel = document.getElementById('chatMessages');
      panel.scrollTop += 900;
      await new Promise((resolve) => setTimeout(resolve, 60));
      const last = [...panel.querySelectorAll('.chat-message-bubble[data-id]')].at(-1)?.dataset.id;
      return last === 'long-1999' && panel.scrollHeight - panel.scrollTop - panel.clientHeight < 5;
    });
    if (done) break;
  }
  await A.waitForTimeout(500);
  await A.evaluate(() => renderMessages());
  s = await state();
  check('scrolling back down returns to the newest', s.last === 'long-1999' && s.fromBottom < 90, JSON.stringify(s));
  check('and what was loaded for reading is let go', s.count <= 110, String(s.count));
  check('the pictures there are drawn again', await waitFor(A, () => Boolean(document.querySelector('[data-id="long-1996"] img')?.getAttribute('src')?.startsWith('blob:')), { timeoutMs: 15000 }));

  /* A tap on a quote far above. */
  await A.evaluate(() => document.querySelector('[data-id="long-1998"] [data-chat-jump-to]').click());
  await A.waitForTimeout(1500);
  const jumped = await A.evaluate(() => { const panel = document.getElementById('chatMessages'); const n = panel.querySelector('[data-id="long-37"]'); if (!n) return false; const r = n.getBoundingClientRect(); const p = panel.getBoundingClientRect(); return r.bottom > p.top && r.top < p.bottom; });
  check('a quoted message far away is shown by a tap on the quote', jumped, JSON.stringify(await state()));
  await A.evaluate(() => { const box = document.getElementById('chatComposer'); box.value = 'sent from far up'; box.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('chatSendMessageBtn').click(); });
  await A.waitForTimeout(2000);
  s = await state();
  check('writing from far up goes to the newest', s.fromBottom < 90 && await A.evaluate(() => [...document.querySelectorAll('#chatMessages .chat-message-bubble')].at(-1)?.textContent.includes('sent from far up')), JSON.stringify(s));
  check('no page errors', A.__errors.length === 0, A.__errors.join(' | '));

  /* A video built where the thread is drawn and moved into the page plays on an
     iPhone and is never painted, which no engine here can show: what is checked
     is that none is moved there. */
  const made = await A.evaluate(async () => {
    const real = groupAlbumBubbles;
    groupAlbumBubbles = (holder) => { holder.querySelectorAll('video').forEach((v) => { v.__builtAside = true; }); return real(holder); };
    const key = chatState.activeConversationId;
    const url = URL.createObjectURL(new Blob([new Uint8Array(64)], { type: 'video/webm' }));
    const stamp = () => new Date().toISOString();
    ['vid-message', 'vid-album-1', 'vid-album-2'].forEach((id) => chatState.mediaUrls.set(id, url));
    appendHistory(key, { id: 'vid-sticker', direction: 'in', type: 'sticker', stickerKind: 'video', name: 's.webm', mime: 'video/webm', downloadUrl: 'data:video/webm;base64,AAAAAAAAAAA=', createdAt: stamp() });
    appendHistory(key, { id: 'vid-message', direction: 'in', type: 'file', video: true, name: 'v.webm', mime: 'video/webm', mediaWidth: 64, mediaHeight: 64, downloadUrl: url, createdAt: stamp() });
    await new Promise((r) => setTimeout(r, 600));
    appendHistory(key, { id: 'vid-album-1', direction: 'in', type: 'file', video: true, name: 'a.webm', mime: 'video/webm', albumId: 'album-vid-1', albumIndex: 0, albumCount: 2, downloadUrl: url, createdAt: stamp() });
    appendHistory(key, { id: 'vid-album-2', direction: 'in', type: 'file', video: true, name: 'b.webm', mime: 'video/webm', albumId: 'album-vid-1', albumIndex: 1, albumCount: 2, downloadUrl: url, createdAt: stamp() });
    await new Promise((r) => setTimeout(r, 800));
    groupAlbumBubbles = real;
    const videos = [...document.querySelectorAll('#chatMessages video')];
    return { count: videos.length, aside: videos.filter((v) => v.__builtAside).map((v) => v.closest('[data-id]')?.dataset.id), silent: videos.every((v) => v.muted) };
  });
  check('every video of the thread is made in the page, none moved into it, and each is muted', made.count >= 4 && made.aside.length === 0 && made.silent, JSON.stringify(made));

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
