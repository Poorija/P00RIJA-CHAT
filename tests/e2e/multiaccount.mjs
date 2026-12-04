/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* Several chat accounts in one app (js/vault-profiles.js accounts, js/app.js
 * switchChatAccount), as in Telegram: up to three, each with its own identity,
 * contacts and conversations, behind one password; switching keeps the app
 * unlocked; a message for an account that is not open waits and arrives when it
 * is opened; removing an account removes its data; the notice keys of every
 * account are kept for the service worker, and only the open profile's.
 *   node tests/regression.mjs --only multiaccount
 */
import { openApp, browser, identity, importIdentity, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 600 });
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const unlocked = async (page) => {
  const ok = await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && typeof window.chatAccountList === 'function', { timeoutMs: 90000 });
  /* The harness's clipboard catcher went with the reload. */
  await page.evaluate(() => {
    window.__clip = [];
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => { window.__clip.push(t); return write(t).catch(() => {}); };
  }).catch(() => {});
  return ok;
};
const online = (page) => waitFor(page, () => (document.getElementById('chatPeerId')?.textContent || '').trim().length > 8, { timeoutMs: 90000 });
const state = (page) => page.evaluate(() => ({
  account: window.PoorijaVault.activeAccount(window.PoorijaApp.state.activeProfile),
  fingerprint: chatState.identity?.fingerprint || '',
  name: chatState.profile?.name || '',
  server: chatState.profile?.serverUrl || '',
  contacts: (chatState.peers || []).filter((peer) => !peer.type && !peer.system).length,
  texts: Object.values(chatState.history || {}).flat().map((entry) => entry.text).filter(Boolean),
  accounts: window.chatAccountList().map((item) => ({ n: item.n, name: item.name, active: item.active })),
}));
const setName = (page, name) => page.evaluate((value) => {
  const field = document.getElementById('chatProfileName') || document.getElementById('chatDisplayName');
  if (field) { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); }
  document.getElementById('chatSaveProfileBtn')?.click();
}, name);
const send = async (page, peerKey, text) => {
  await page.evaluate((k) => { const peer = findPeerByAnyKey(k); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages(); }, peerKey);
  await page.waitForTimeout(800);
  await page.evaluate((t) => { const input = document.getElementById('chatComposer'); input.value = t; input.dispatchEvent(new Event('input', { bubbles: true })); }, text);
  await page.click('#chatSendMessageBtn').catch(() => {});
};
/* The welcome sheet a new account opens with asks whether to connect. */
const declineDialogs = (page) => page.evaluate(() => {
  window.PoorijaDialogs.confirm = async () => true;
}).catch(() => {});

try {
  const A = await openApp('Main');
  const B = await openApp('Friend');
  const cardA0 = await identity(A);
  const cardB = await identity(B);
  await importIdentity(A, cardB);
  await importIdentity(B, cardA0);
  await A.waitForTimeout(3000);
  await send(A, fp(cardB), 'from-the-main-account');
  await waitFor(B, () => Object.values(chatState.history || {}).flat().some((entry) => entry.text === 'from-the-main-account'), { timeoutMs: 60000 });
  const main = await state(A);
  check('a new install has one account, the open one', main.accounts.length === 1 && main.accounts[0].active && main.account === 0, JSON.stringify(main.accounts));

  console.log('\n===== adding a second account =====');
  await A.evaluate(() => { window.addChatAccount(); });
  await A.waitForTimeout(1500);
  check('the app opens the new account without asking for the password again', await unlocked(A));
  await declineDialogs(A);
  await A.waitForTimeout(3000);
  const second = await state(A);
  check('the new account is open, with an identity of its own', second.account === 1 && second.fingerprint && second.fingerprint !== main.fingerprint, JSON.stringify({ a: second.account, f: second.fingerprint.slice(0, 12), m: main.fingerprint.slice(0, 12) }));
  /* The relay's presence table lists whoever is connected to it, so B may show
     up as somebody on the relay — never accepted, never with history. What must
     not show up is anything that came from the first account — the accepted
     contact list once did, written under the new account's names while the
     switch was on its way (js/vault-profiles.js freezeAccounts). */
  const peersNow = await A.evaluate(() => (chatState.peers || []).filter((peer) => !peer.type && !peer.system).map((peer) => ({ f: String(peer.fingerprint || ''), accepted: Boolean(peer.accepted), history: (chatState.history?.[getConversationKey(peer)] || []).length })));
  const carried = peersNow.filter((peer) => peer.accepted || peer.history || peer.f === fp(cardA0));
  check('and nothing of the first: no contacts, no messages', carried.length === 0 && second.texts.length === 0, JSON.stringify({ carried, t: second.texts.length, peersNow: peersNow.map((p) => ({ ...p, f: p.f.slice(0, 12) })) }));
  check('it keeps the relay address of the first, so it connects like it', second.server === main.server && await online(A), second.server);
  await setName(A, 'Second');
  await A.waitForTimeout(1200);
  const cardA1 = await identity(A);
  check('its identity card is not the first account\'s', fp(cardA1) !== fp(cardA0));
  await importIdentity(A, cardB);
  await importIdentity(B, cardA1);
  await A.waitForTimeout(3000);

  console.log('\n===== back to the first =====');
  await A.evaluate(() => { window.switchChatAccount(0); });
  await A.waitForTimeout(1500);
  check('switching back keeps the app unlocked', await unlocked(A));
  await A.waitForTimeout(2500);
  const back = await state(A);
  check('the first account is whole: its identity, contact and message', back.account === 0 && back.fingerprint === main.fingerprint && back.contacts === 1 && back.texts.includes('from-the-main-account'), JSON.stringify({ a: back.account, c: back.contacts, t: back.texts }));
  check('the list names both accounts and marks the open one', back.accounts.length === 2 && back.accounts.find((item) => item.n === 1)?.name === 'Second' && back.accounts.find((item) => item.n === 0)?.active, JSON.stringify(back.accounts));
  check('the header shows the switcher', await A.evaluate(() => Boolean(document.getElementById('uiHeadAccounts'))));

  console.log('\n===== a message for the account that is not open =====');
  await send(B, fp(cardA1), 'for-the-second-account');
  await B.waitForTimeout(4000);
  const meanwhile = await state(A);
  check('it does not appear in the open account', !meanwhile.texts.includes('for-the-second-account'));
  await A.evaluate(() => { window.switchChatAccount(1); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  const arrived = await waitFor(A, () => Object.values(chatState.history || {}).flat().some((entry) => entry.text === 'for-the-second-account'), { timeoutMs: 90000 });
  check('it arrives when that account is opened', arrived);
  check('and only there', !(await state(A)).texts.includes('from-the-main-account'));

  console.log('\n===== at most three =====');
  await A.evaluate(() => { window.addChatAccount(); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  await declineDialogs(A);
  await A.waitForTimeout(2500);
  const third = await state(A);
  check('a third account can be added', third.account === 2 && third.accounts.length === 3 && third.fingerprint !== main.fingerprint, JSON.stringify(third.accounts));
  const refused = await A.evaluate(async () => { const before = window.chatAccountList().length; const out = await window.addChatAccount(); return { out, after: window.chatAccountList().length, before }; });
  check('a fourth is refused', refused.out === false && refused.after === 3, JSON.stringify(refused));

  console.log('\n===== removing one =====');
  await A.evaluate(() => { window.PoorijaDialogs.confirm = async () => true; window.removeChatAccount(2); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  await A.waitForTimeout(2000);
  const afterRemove = await A.evaluate(() => {
    const pid = window.PoorijaApp.state.activeProfile.pid;
    let left = 0;
    for (let i = 0; i < localStorage.length; i += 1) if (String(localStorage.key(i)).startsWith(`poorija_p_${pid}_a2_`)) left += 1;
    return { left, accounts: window.chatAccountList().map((item) => item.n), open: window.PoorijaVault.activeAccount(window.PoorijaApp.state.activeProfile) };
  });
  check('its data is gone and the first account is open again', afterRemove.left === 0 && afterRemove.accounts.join() === '0,1' && afterRemove.open === 0, JSON.stringify(afterRemove));
  check('the first account is still whole after that', (await state(A)).texts.includes('from-the-main-account'));

  console.log('\n===== notices for every account =====');
  for (const n of [0, 1]) {
    if (n === 1) { await A.evaluate(() => { window.switchChatAccount(1); }); await A.waitForTimeout(1500); await unlocked(A); await A.waitForTimeout(2000); }
    await A.evaluate(async () => {
      for (const id of ['chatNoticeShowSender', 'chatNoticeShowPreview']) { const el = document.getElementById(id); if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } }
      await syncNoticeKeys({ redistribute: true });
    });
    await A.waitForTimeout(1500);
  }
  const records = await A.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open('poorija-notice', 1);
    open.onsuccess = () => {
      const store = open.result.transaction('kv').objectStore('kv');
      const keys = store.getAllKeys();
      keys.onsuccess = () => resolve(keys.result.map(String));
    };
  }));
  const pid = await A.evaluate(() => window.PoorijaApp.state.activeProfile.pid);
  check('the worker has the notice keys of both accounts, under their own names', records.includes(`keys:${pid}`) && records.includes(`keys:${pid}:a1`) && records.includes('open') && !records.includes('keys'), JSON.stringify(records));

  check('no page error', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
