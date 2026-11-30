/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Both here, and no direct channel between them: a network that lets neither a
 * direct path nor a TURN one through. Whatever is sent goes by the relay.
 *
 *   node tests/e2e/_local-stack.mjs nodirect
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs nodirect
 *
 * The channel is kept shut by taking away every ICE candidate, on both sides.
 * Before each step the sender forgets its sessions, which is what a reload does
 * to a key that was made for the relay: each kind of sending is asked to work
 * for somebody it has no key for yet. The test's WebKit has no microphone and
 * cannot open a channel between two of its browsers at all, so the recording
 * and the reopened path are asked of Chromium only.
 */
import { openApp, browser, identity, importIdentity, waitFor, ENGINE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const shut = () => {
  const P = window.RTCPeerConnection;
  if (!P) return;
  const add = P.prototype.addIceCandidate;
  P.prototype.addIceCandidate = function (...args) { return window.__pathsOpen ? add.apply(this, args) : Promise.resolve(); };
  const set = P.prototype.setRemoteDescription;
  P.prototype.setRemoteDescription = function (description) {
    if (window.__pathsOpen || !description?.sdp) return set.call(this, description);
    return set.call(this, { type: description.type, sdp: description.sdp.replace(/^a=candidate.*\r?\n/gm, '') });
  };
};
const open = (page, key) => page.evaluate((k) => {
  const record = chatState.spaces.groups.find((g) => g.conversationId === k) || findPeerByAnyKey(k);
  chatState.activeConversationId = getConversationKey(record);
  chatState.activePeerClientId = record.clientId || '';
  setChatView(record.type === 'group' ? 'groups' : 'chats');
  renderPeers(); renderActivePeer(); renderMessages();
}, key);
const forget = (page) => page.evaluate(() => { chatState.sessions.clear(); });
const got = (page, test, arg) => waitFor(page, test, { timeoutMs: 45000, arg });
const hasText = (text) => Object.values(chatState.history).flat().some((e) => e.text === text);
const hasName = (name) => Object.values(chatState.history).flat().some((e) => e.name === name && e.downloadUrl);
const hasPlace = (lat) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.rich?.lat === lat);
const idOf = (page, text) => page.evaluate((t) => (chatState.history[chatState.activeConversationId] || []).find((e) => e.text === t)?.id || '', text);
const type = (page, text) => page.evaluate(async (t) => {
  document.getElementById('chatComposer').value = t;
  await sendMessage();
}, text);

try {
  const A = await openApp('ARIA', { init: shut });
  const B = await openApp('BARAN', { init: shut });
  const C = await openApp('CYRUS', { init: shut });
  const pages = [A, B, C];
  const cards = [await identity(A), await identity(B), await identity(C)];
  for (const [i, page] of pages.entries()) {
    for (const [j, card] of cards.entries()) if (i !== j) await importIdentity(page, card);
  }
  const [fpA, fpB, fpC] = cards.map(fp);
  await A.waitForTimeout(3000);

  /* A group, before any of them has written to another. */
  await A.evaluate(async ({ b, c }) => {
    setChatView('groups');
    document.getElementById('chatStartChatBtn').click();
    await new Promise((r) => setTimeout(r, 700));
    document.getElementById('chatGroupNameInput').value = 'NoDirect';
    document.querySelectorAll('#chatGroupMembersPanel input[type="checkbox"]').forEach((box) => {
      box.checked = box.value === b || box.value === c;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.getElementById('chatCreateGroupBtn').click();
  }, { b: fpB, c: fpC });
  const space = await A.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 2500));
    return chatState.spaces.groups.find((g) => g.name === 'NoDirect')?.conversationId || '';
  });
  check('a group is made', Boolean(space), space);

  await forget(A);
  await open(A, space);
  await type(A, 'to-the-group');
  check('a group message reaches the first member', await got(B, hasText, 'to-the-group'));
  check('and the second', await got(C, hasText, 'to-the-group'));
  const channels = await A.evaluate(() => [...chatState.sessions.values()].filter((s) => s.connection?.open).length);
  check('with no direct channel open to anybody', channels === 0, String(channels));

  const groupId = await idOf(A, 'to-the-group');
  await forget(A);
  await A.evaluate((id) => finalizeMessageEdit(id, 'to-the-group, edited'), groupId);
  check('an edit in the group reaches the first member', await got(B, hasText, 'to-the-group, edited'));
  check('and the second', await got(C, hasText, 'to-the-group, edited'));

  await forget(A);
  await A.evaluate(() => sendFile(new File([new TextEncoder().encode('group file')], 'for-all.txt', { type: 'text/plain' })));
  check('a file sent to the group reaches the first member', await got(B, hasName, 'for-all.txt'));
  check('and the second', await got(C, hasName, 'for-all.txt'));

  await forget(A);
  await A.evaluate(() => sendRichMessage('location', { lat: 35.5, lng: 51.5, accuracy: 10 }));
  check('a place shared in the group reaches the first member', await got(B, hasPlace, 35.5));
  check('and the second', await got(C, hasPlace, 35.5));

  await open(A, fpB);
  await forget(A);
  await type(A, 'to-one');
  check('a message to one person arrives', await got(B, hasText, 'to-one'));

  const oneId = await idOf(A, 'to-one');
  await forget(A);
  const edited = await A.evaluate(async (id) => {
    try { await finalizeMessageEdit(id, 'to-one, edited'); return 'done'; } catch (error) { return error.message; }
  }, oneId);
  check('its edit arrives', await got(B, hasText, 'to-one, edited'), edited);

  await forget(A);
  await A.evaluate(() => sendFile(new File([new TextEncoder().encode('one file')], 'for-one.txt', { type: 'text/plain' })));
  check('a file to one person arrives', await got(B, hasName, 'for-one.txt'));

  await forget(A);
  await A.evaluate(() => sendRichMessage('location', { lat: 36.5, lng: 52.5, accuracy: 10 }));
  check('a place shared with one person arrives', await got(B, hasPlace, 36.5));

  await forget(A);
  await A.evaluate(() => { chatState.timerSeconds = 600; });
  await type(A, 'to-vanish');
  check('a message with a timer arrives', await got(B, hasText, 'to-vanish'));
  await A.evaluate(() => { chatState.timerSeconds = 0; });

  if (ENGINE === 'chromium') {
    await forget(A);
    const recording = await A.evaluate(async () => {
      await toggleVoiceRecording();
      await new Promise((r) => setTimeout(r, 1200));
      const state = chatState.mediaRecorder?.state || 'none';
      cancelVoiceRecording();
      /* The recorder reports its end a moment later; the draft goes with it. */
      await new Promise((r) => setTimeout(r, 800));
      clearVoiceDraft();
      return state;
    });
    check('a voice message can be recorded', recording === 'recording', recording);

    /* The network lets a path through again while both sides hold a key made for
       the relay. What is said in the moment between the channel opening and its
       own key arriving must still be read: the exchange is held back a while here
       so that moment is long enough to speak in. */
    await forget(A); await forget(B);
    await type(A, 'still-by-relay');
    check('one more by the relay', await got(B, hasText, 'still-by-relay'));
    await open(B, fpA);
    await type(B, 'back-by-relay');
    check('and one back', await got(A, hasText, 'back-by-relay'));
    for (const page of [A, B]) await page.evaluate(() => {
      window.__pathsOpen = true;
      const real = mintSessionKey;
      mintSessionKey = async (...args) => { await new Promise((r) => setTimeout(r, 11000)); return real(...args); };
      chatState.sessions.forEach((s) => { s.dialStartedAt = 0; });
    });
    const aOwns = await A.evaluate((b) => sessionKeyOwner(chatState.sessions.get(findPeerByAnyKey(b).peerId)), fpB);
    const [asks, owner, ownerKey, mine, theirs] = aOwns
      ? [B, A, fpA, 'back-by-relay', 'still-by-relay'] : [A, B, fpB, 'still-by-relay', 'back-by-relay'];
    await A.evaluate((b) => { startSecureSession(findPeerByAnyKey(b), { silent: true }); }, fpB);
    const gap = await asks.evaluate(async ({ other, own, their }) => {
      const peer = findPeerByAnyKey(other);
      const until = Date.now() + 20000;
      while (Date.now() < until && !chatState.sessions.get(peer.peerId)?.connection?.open) await new Promise((r) => setTimeout(r, 20));
      const session = chatState.sessions.get(peer.peerId);
      const seen = { open: Boolean(session?.connection?.open), key: session?.keySource || '', exchanged: session?.keyNegotiatedFor === session?.connection };
      const list = chatState.history[chatState.activeConversationId] || [];
      await finalizeMessageEdit(list.find((e) => e.text === own).id, `${own}, in the gap`);
      applyReactionFromPicker(list.find((e) => e.text === their).id, '\u{1F44D}');
      return seen;
    }, { other: ownerKey, own: mine, their: theirs });
    check('the channel opens before its own key is agreed', gap.open && !gap.exchanged, JSON.stringify(gap));
    check('an edit said in that moment arrives', await got(owner, hasText, `${mine}, in the gap`), JSON.stringify(gap));
    check('and a reaction', await got(owner, (text) => Object.values(chatState.history).flat()
      .some((e) => e.text?.startsWith(text) && JSON.stringify(e.reactions || {}).includes('\u{1F44D}')), theirs));
    const keyed = await got(A, (b) => {
      const s = chatState.sessions.get(findPeerByAnyKey(b).peerId);
      return Boolean(s?.connection?.open && s.keySource !== 'offline' && s.keyNegotiatedFor === s.connection);
    }, fpB);
    check('the channel then gets a key of its own exchange', keyed);
    await type(A, 'down-the-channel');
    check('and the next message arrives', await got(B, hasText, 'down-the-channel'));
  }

  check('no page errors', pages.every((p) => p.__errors.length === 0), pages.flatMap((p) => p.__errors).join(' | '));
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
