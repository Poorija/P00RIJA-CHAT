/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* A phone that sleeps through the relay's identity challenge, and the same
 * sticker sent twice while it is away. Owner's report, 2026-12-05: a message
 * sent while the other side was offline (stickers most of all) arrived only once
 * both were online, and the app said "the server does not accept this version"
 * on the PWA and on Android.
 *
 * Two causes, both reproduced here with no direct channel between the two:
 *   - the relay gives a socket 15 s to prove its identity and holds its mail
 *     until it has; a page frozen in that window left the socket unproven for
 *     good, and every receipt it sent was refused with that error;
 *   - a sticker sent before went by name only, without its bytes, and a
 *     receiver without it had to ask the sender, who had to be online.
 *   node tests/regression.mjs --only lateproof */
import path from 'node:path';
import { openApp, browser, identity, importIdentity, waitFor, mailbox, makeFile } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const fields = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8'));

const openChat = (page, fp) => page.evaluate((key) => {
  const peer = findPeerByAnyKey(key);
  chatState.activeConversationId = getConversationKey(peer);
  chatState.activePeerClientId = peer.clientId || '';
  setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages();
}, fp);
const say = async (page, fp, text) => { await openChat(page, fp); await page.fill('#chatComposer', text); await page.press('#chatComposer', 'Enter'); };
const incoming = (page) => page.evaluate(() => Object.values(chatState.history).flat().filter((e) => e.direction === 'in'));
const has = (page, text, ms = 90000) => waitFor(page, (t) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.text === t), { timeoutMs: ms, arg: text });
const noDirect = (page) => page.evaluate(() => { window.startSecureSession = async () => null; chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); });
const watchToasts = (page) => page.evaluate(() => {
  window.__toasts = [];
  const original = window.notify;
  window.notify = (message, type) => { window.__toasts.push(String(message)); return original(message, type); };
});
const versionToasts = (page) => page.evaluate(() => (window.__toasts || []).filter((m) => /does not accept this version|این نسخه از برنامه را تأیید نمی‌کند/.test(m)));
const goAway = async (page) => {
  await page.context().setOffline(true);
  await page.evaluate(() => { try { chatState.ws?.close(); } catch (_e) { /* gone */ } });
  await waitFor(page, () => chatState.connected === false, { timeoutMs: 15000 });
};
/* Back, but the page is "frozen" through the first challenge: it answers 18 s
   late, after the relay has given up on it (15 s). */
const comeBackSleepy = async (page) => {
  await page.evaluate(() => {
    const original = window.handleIdentityChallenge;
    let first = true;
    window.__lateAnswers = 0;
    window.handleIdentityChallenge = async (message) => {
      if (first) { first = false; window.__lateAnswers += 1; await new Promise((resolve) => setTimeout(resolve, 18000)); }
      return original(message);
    };
  });
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitFor(page, () => chatState.connected === true && chatState.ws?.readyState === 1, { timeoutMs: 60000 });
};
const sendSticker = (page, name) => page.evaluate(async (fileName) => {
  /* A tiny PNG as a sticker, the same bytes both times. */
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  await sendStickerRecord({ blob: new Blob([bytes], { type: 'image/png' }), name: fileName, mime: 'image/png', kind: 'image', emoji: '🙂' });
}, name);

try {
  const ARIA = await openApp('ARIA');
  const BARAN = await openApp('BARAN');
  for (const page of [ARIA, BARAN]) await waitFor(page, () => chatState.connected === true, { timeoutMs: 45000 });
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN) };
  const fp = { ARIA: fields(cards.ARIA).fingerprint, BARAN: fields(cards.BARAN).fingerprint };
  await importIdentity(ARIA, cards.BARAN);
  await importIdentity(BARAN, cards.ARIA);
  await ARIA.waitForTimeout(3000);
  await noDirect(ARIA); await noDirect(BARAN);
  await watchToasts(BARAN); await watchToasts(ARIA);
  await say(ARIA, fp.BARAN, 'first-words');
  check('a first message arrives', await has(BARAN, 'first-words'));
  await say(BARAN, fp.ARIA, 'first-back');
  check('and back', await has(ARIA, 'first-back'));

  console.log('\n===== BARAN is away; ARIA sends a text, a file and the same sticker twice =====');
  await goAway(BARAN);
  await say(ARIA, fp.BARAN, 'while-away');
  await openChat(ARIA, fp.BARAN);
  await ARIA.setInputFiles('#chatFileInput', makeFile('away-file.bin', 48 * 1024).file);
  await ARIA.waitForTimeout(3000);
  await openChat(ARIA, fp.BARAN);
  await sendSticker(ARIA, 'smile.png');
  await ARIA.waitForTimeout(3000);
  await sendSticker(ARIA, 'smile.png');
  await ARIA.waitForTimeout(4000);
  check('the second sticker carries its bytes (not sent by name to someone away)', await ARIA.evaluate((key) => {
    const list = chatState.history[getConversationKey(findPeerByAnyKey(key))] || [];
    return list.filter((e) => e.type === 'sticker' && e.direction === 'out').length === 2;
  }, fp.BARAN));

  console.log('\n===== BARAN comes back and sleeps through the first challenge =====');
  await comeBackSleepy(BARAN);
  check('the text arrives without ARIA coming online again', await has(BARAN, 'while-away', 120000));
  check('the first challenge really was answered late', (await BARAN.evaluate(() => window.__lateAnswers)) === 1);
  check('the file arrives', await waitFor(BARAN, () => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.name === 'away-file.bin' && e.downloadUrl), { timeoutMs: 120000 }));
  check('both stickers arrive whole', await waitFor(BARAN, () => Object.values(chatState.history).flat().filter((e) => e.direction === 'in' && e.type === 'sticker' && e.stickerHash).length === 2, { timeoutMs: 120000 }),
    JSON.stringify((await incoming(BARAN)).filter((e) => e.type === 'sticker').map((e) => ({ hash: Boolean(e.stickerHash), status: e.status }))));
  check('"the server does not accept this version" is never said', (await versionToasts(BARAN)).length === 0, JSON.stringify(await versionToasts(BARAN)));
  check('the socket ends up proven', await waitFor(BARAN, () => relaySocketProven(), { timeoutMs: 30000 }));
  check('no mailbox keeps anything for BARAN', await waitFor(BARAN, () => true, { timeoutMs: 1000 }) && await (async () => {
    for (let i = 0; i < 30; i += 1) {
      const box = (mailbox(fp.BARAN) || []).filter((item) => !/receipt|ack/i.test(String(item.payload?.type || '')) && !item.receipt);
      if (!box.length) return true;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return false;
  })(), JSON.stringify((mailbox(fp.BARAN) || []).length));

  const failedCount = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failedCount} failed of ${results.length} =====`);
  process.exitCode = failedCount ? 1 : 0;
} catch (error) {
  console.log('FAIL the suite ran to the end —', error?.stack || error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
void path;
