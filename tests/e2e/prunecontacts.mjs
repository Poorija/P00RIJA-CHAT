/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* "Remove unused contacts" removes everything of theirs, not only the card.
 * Owner, 2026-12-05: make sure the button really clears contacts nobody talks
 * to, and those whose conversation was deleted, with everything left of them,
 * so the app takes less room.
 *
 * Until 2.24.1 it dropped the contact cards from the list and nothing else:
 * what was learnt about reaching them, drafts, a call log line stayed. And a
 * group member's card, which the group writes by, went with the rest.
 *   - a contact whose conversation was deleted ("keep the contact") goes, with
 *     its picture, its path memory, its draft and its call lines;
 *   - a contact only heard of from the relay goes;
 *   - a contact added by hand and one with messages stay, as does a group member;
 *   - the stored contacts get smaller, and the toast says how much was freed.
 *   node tests/regression.mjs --only prunecontacts */
import { openApp, browser, identity, importIdentity, waitFor } from './_chat-harness.mjs';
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
const has = (page, text, ms = 60000) => waitFor(page, (t) => Object.values(chatState.history).flat().some((e) => e.text === t), { timeoutMs: ms, arg: text });

try {
  const ARIA = await openApp('ARIA');
  const BARAN = await openApp('BARAN');
  const CYRUS = await openApp('CYRUS');
  const DARA = await openApp('DARA');
  for (const page of [ARIA, BARAN, CYRUS, DARA]) await waitFor(page, () => chatState.connected === true, { timeoutMs: 45000 });
  const cards = { BARAN: await identity(BARAN), CYRUS: await identity(CYRUS), DARA: await identity(DARA), ARIA: await identity(ARIA) };
  const fp = Object.fromEntries(Object.entries(cards).map(([who, card]) => [who, fields(card).fingerprint]));
  for (const who of ['BARAN', 'CYRUS', 'DARA']) await importIdentity(ARIA, cards[who]);
  await importIdentity(BARAN, cards.ARIA);
  await importIdentity(DARA, cards.ARIA);

  /* BARAN: talked to, then the conversation deleted with the contact kept. */
  await say(ARIA, fp.BARAN, 'hello-baran');
  check('a message to BARAN arrives', await has(BARAN, 'hello-baran'));
  /* DARA: a conversation with messages, which must stay. */
  await say(ARIA, fp.DARA, 'hello-dara');
  check('and one to DARA', await has(DARA, 'hello-dara'));

  const setup = await ARIA.evaluate(({ baran, cyrus }) => {
    const b = findPeerByAnyKey(baran);
    b.avatarData = `data:image/png;base64,${'A'.repeat(40000)}`;
    chatState.prefs.turnChoices = { ...(chatState.prefs.turnChoices || {}), [b.fingerprint]: { at: Date.now(), via: 'turn' } };
    noteStickerKnown(b.fingerprint, 'a'.repeat(64));
    saveChatPrefs();
    saveContacts();
    purgeConversationEverywhere(getConversationKey(b), { contact: 'keep' });
    /* Left after the deletion, as older versions left them. */
    chatState.drafts = { ...(chatState.drafts || {}), [getConversationKey(b)]: 'half a sentence' };
    chatState.calls = [...(chatState.calls || []), { id: 'old-call', peerId: b.peerId, fingerprint: b.fingerprint, createdAt: new Date().toISOString() }];
    /* CYRUS is a contact added by hand, never written to: kept. A stranger the
       relay told us about, never written to: removed. A group member: kept. */
    const c = findPeerByAnyKey(cyrus);
    c.manual = true;
    chatState.peers.push({ peerId: 'ghost-from-presence', clientId: 'ghost-from-presence', fingerprint: 'f'.repeat(64), username: 'Ghost' });
    chatState.peers.push({ peerId: 'member-only', clientId: 'member-only', fingerprint: 'e'.repeat(64), username: 'Member', groupMember: true });
    saveContacts();
    return { peers: chatState.peers.length, stored: (localStorage.getItem(CHAT_CONTACTS_STORAGE_KEY) || '').length };
  }, { baran: fp.BARAN, cyrus: fp.CYRUS });

  const toasts = await ARIA.evaluate(async () => {
    window.__toasts = [];
    const original = window.notify;
    window.notify = (message, type) => { window.__toasts.push(String(message)); return original(message, type); };
    const confirm = PoorijaDialogs.confirm;
    PoorijaDialogs.confirm = async () => true;
    document.getElementById('chatPruneContactsBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    PoorijaDialogs.confirm = confirm;
    return window.__toasts;
  });
  const after = await ARIA.evaluate(({ baran, cyrus, dara }) => {
    const ids = (p) => [p.fingerprint, p.peerId];
    return {
      baran: chatState.peers.some((p) => ids(p).includes(baran)),
      cyrus: chatState.peers.some((p) => ids(p).includes(cyrus)),
      dara: chatState.peers.some((p) => ids(p).includes(dara)),
      ghost: chatState.peers.some((p) => p.peerId === 'ghost-from-presence'),
      member: chatState.peers.some((p) => p.peerId === 'member-only'),
      turn: Boolean(chatState.prefs.turnChoices?.[baran]),
      drafts: Object.values(chatState.drafts || {}).includes('half a sentence'),
      calls: (chatState.calls || []).some((call) => call.id === 'old-call'),
      sessionKey: Boolean(chatState.sessionKeys?.[baran]),
      stickersKnown: stickerKnownMap().has(baran),
      daraHistory: Object.values(chatState.history).flat().some((e) => e.text === 'hello-dara'),
      stored: (localStorage.getItem(CHAT_CONTACTS_STORAGE_KEY) || '').length,
    };
  }, { baran: fp.BARAN, cyrus: fp.CYRUS, dara: fp.DARA });

  check('the contact whose conversation was deleted is gone', !after.baran, JSON.stringify(after));
  check('with what was learnt about reaching them', !after.turn);
  check('its draft', !after.drafts);
  check('its call lines', !after.calls);
  check('and its session key', !after.sessionKey);
  check('and the list of stickers it was known to have', !after.stickersKnown);
  check('a stranger only heard of from the relay is gone', !after.ghost);
  check('a contact added by hand stays', after.cyrus);
  check('a conversation with messages stays, messages and all', after.dara && after.daraHistory);
  check('a group member\'s card stays', after.member);
  check('the stored contacts got smaller (the picture went with the card)', after.stored < setup.stored, `${setup.stored} -> ${after.stored}`);
  check('the toast says how many and how much', toasts.some((m) => /2 unused contacts removed \(\d+ KB freed\)|۲|2 مخاطب/.test(m)), JSON.stringify(toasts));

  const again = await ARIA.evaluate(async () => {
    window.__toasts = [];
    document.getElementById('chatPruneContactsBtn').click();
    await new Promise((resolve) => setTimeout(resolve, 800));
    return window.__toasts;
  });
  check('pressed again, there is nothing left to remove', again.some((m) => /No unused contacts|مخاطب بی‌استفاده‌ای پیدا نشد/.test(m)), JSON.stringify(again));

  const failedCount = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failedCount} failed of ${results.length} =====`);
  process.exitCode = failedCount ? 1 : 0;
} catch (error) {
  console.log('FAIL the suite ran to the end —', error?.stack || error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
