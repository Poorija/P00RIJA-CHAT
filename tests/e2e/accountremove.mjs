/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* Removing a chat account from a device that has several (2.24.2).
 * Owner, 2026-12-05: with several accounts on one device a person may want to
 * remove one; what do they do?
 *
 * Until 2.24.1 the only button was on a card the messenger layout never showed,
 * the first account could not go at all, and removal left the relay holding the
 * account's mailbox and push rows and the worker holding its notice keys.
 *   - Settings › Accounts lists the accounts and has a remove row for each,
 *     and the switcher sheet offers "Remove an account";
 *   - it asks twice;
 *   - removing an account that is not open opens it, has the relay forget it
 *     (its mailbox empties), drops this device's push row for it, clears its
 *     notice keys from IndexedDB and Cache Storage, removes its keys and
 *     history here, and comes back to the account that was open;
 *   - the first account can be removed while another exists, and only its chat
 *     keys go, not the profile's other data; the next account added takes its
 *     number again, with a new identity.
 *   node tests/regression.mjs --only accountremove */
import { openApp, browser, identity, importIdentity, waitFor, mailbox } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 600 });
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const FAKE_ENDPOINT = 'https://push.invalid/accountremove-endpoint';

const unlocked = async (page) => {
  const ok = await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && typeof window.chatAccountList === 'function', { timeoutMs: 90000 });
  /* The harness's clipboard catcher went with the reload. */
  await page.evaluate(() => {
    if (window.__clip) return;
    window.__clip = [];
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => { window.__clip.push(t); return write(t).catch(() => {}); };
  }).catch(() => {});
  return ok;
};
const online = (page) => waitFor(page, () => chatState.connected === true, { timeoutMs: 90000 });
const state = (page) => page.evaluate(() => ({
  account: window.PoorijaVault.activeAccount(window.PoorijaApp.state.activeProfile),
  fingerprint: chatState.identity?.fingerprint || '',
  texts: Object.values(chatState.history || {}).flat().map((entry) => entry.text).filter(Boolean),
  accounts: window.chatAccountList().map((item) => item.n),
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
/* Dialogs answered yes, and counted where a reload does not lose the count. */
const answerYes = (page) => page.evaluate(() => {
  window.PoorijaDialogs.confirm = async () => {
    sessionStorage.setItem('__confirms', String(Number(sessionStorage.getItem('__confirms') || 0) + 1));
    return true;
  };
}).catch(() => {});
const switchTo = async (page, n) => {
  await page.evaluate((k) => { window.switchChatAccount(k); }, n);
  await page.waitForTimeout(1500);
  await unlocked(page);
  await answerYes(page);
};
const noticeRecords = (page) => page.evaluate(async () => {
  const idb = await new Promise((resolve) => {
    const open = indexedDB.open('poorija-notice', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onsuccess = () => {
      const keys = open.result.transaction('kv').objectStore('kv').getAllKeys();
      keys.onsuccess = () => { resolve(keys.result.map(String)); open.result.close(); };
    };
    open.onerror = () => resolve([]);
  });
  const cache = await caches.open('poorija-notice-v1');
  const urls = (await cache.keys()).map((request) => decodeURIComponent(new URL(request.url).pathname.split('/__notice-keys/')[1] || ''));
  return { idb, cache: urls };
});
const switchNoticesOn = (page) => page.evaluate(async () => {
  for (const id of ['chatNoticeShowSender', 'chatNoticeShowPreview']) { const el = document.getElementById(id); if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } }
  await syncNoticeKeys({ redistribute: true });
});
const storedUnder = (page, prefix) => page.evaluate((p) => {
  const pid = window.PoorijaApp.state.activeProfile.pid;
  const head = p.replace('<pid>', pid);
  let n = 0;
  for (let i = 0; i < localStorage.length; i += 1) if (String(localStorage.key(i)).startsWith(head)) n += 1;
  return n;
}, prefix);
const segmentsUnder = (page, prefix) => page.evaluate((p) => new Promise((resolve) => {
  const head = p.replace('<pid>', window.PoorijaApp.state.activeProfile.pid);
  const open = indexedDB.open('poorija-history', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('segments', { keyPath: 'id' });
  open.onsuccess = () => {
    const request = open.result.transaction('segments').objectStore('segments').getAllKeys(IDBKeyRange.bound(head, `${head}￿`));
    request.onsuccess = () => { resolve(request.result.length); open.result.close(); };
    request.onerror = () => resolve(-1);
  };
  open.onerror = () => resolve(-1);
}), prefix);
const settled = (page, accounts, open) => waitFor(page, ({ list, n }) => window.PoorijaApp?.state?.isLocked === false
  && typeof window.chatAccountList === 'function'
  && window.chatAccountList().map((item) => item.n).join() === list
  && window.PoorijaVault.activeAccount(window.PoorijaApp.state.activeProfile) === n, { timeoutMs: 150000, arg: { list: accounts.join(), n: open } });

try {
  const A = await openApp('Main');
  const B = await openApp('Friend');
  /* This device's push row, as the relay would hold it: a browser subscription
     the headless engine cannot really make. Each removal must hand its
     endpoint back to the relay under the removed account's fingerprint. */
  await A.addInitScript((endpoint) => {
    /* The harness takes the service worker away; this gives back only what
       the removal reads: a registration holding one push subscription. */
    const subscription = { endpoint, options: null, unsubscribe: async () => true, toJSON: () => ({ endpoint, keys: {} }) };
    const registration = { pushManager: { getSubscription: async () => subscription }, getNotifications: async () => [] };
    const never = new Promise(() => {});
    try {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { register: () => never, ready: never, controller: null, getRegistration: async () => registration, getRegistrations: async () => [], addEventListener: () => {}, removeEventListener: () => {} },
      });
    } catch (_error) { /* left as the harness made it */ }
  }, FAKE_ENDPOINT);
  const unsubscribed = [];
  await A.route('**/push/unsubscribe', async (route) => {
    try { unsubscribed.push(JSON.parse(route.request().postData() || '{}')); } catch (_error) { /* not JSON */ }
    await route.continue();
  });

  const cardA0 = await identity(A);
  const cardB = await identity(B);
  await importIdentity(A, cardB);
  await importIdentity(B, cardA0);
  await A.waitForTimeout(2500);
  await send(A, fp(cardB), 'kept-in-the-main-account');
  check('the main account talks to B', await waitFor(B, () => Object.values(chatState.history || {}).flat().some((entry) => entry.text === 'kept-in-the-main-account'), { timeoutMs: 60000 }));

  console.log('\n===== a second account, with notices on =====');
  await A.evaluate(() => { window.addChatAccount(); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  await answerYes(A);
  await online(A);
  await setName(A, 'Second');
  await A.waitForTimeout(1200);
  const cardA1 = await identity(A);
  await importIdentity(A, cardB);
  await importIdentity(B, cardA1);
  await switchNoticesOn(A);
  await A.waitForTimeout(1500);
  await send(A, fp(cardB), 'from-the-second-account');
  await waitFor(B, () => Object.values(chatState.history || {}).flat().some((entry) => entry.text === 'from-the-second-account'), { timeoutMs: 60000 });
  const pid = await A.evaluate(() => window.PoorijaApp.state.activeProfile.pid);
  const before = await noticeRecords(A);
  check('the second account has notice keys for the worker, in IndexedDB and Cache Storage', before.idb.includes(`keys:${pid}:a1`) && before.cache.includes(`${pid}:a1`), JSON.stringify(before));
  check('and history of its own here', await segmentsUnder(A, 'poorija_p_<pid>_a1_') >= 0 && await storedUnder(A, 'poorija_p_<pid>_a1_chat_') > 0);

  console.log('\n===== mail waiting for it while the main account is open =====');
  await switchTo(A, 0);
  await online(A);
  await send(B, fp(cardA1), 'waiting-for-the-second');
  const queued = await (async () => {
    for (let i = 0; i < 40; i += 1) { if (mailbox(fp(cardA1)).length) return true; await A.waitForTimeout(500); }
    return false;
  })();
  check('the relay keeps it in the second account\'s mailbox', queued, String(mailbox(fp(cardA1)).length));

  console.log('\n===== Settings › Accounts =====');
  const page = await A.evaluate(async () => {
    window.PoorijaSettingsPages?.open('accounts');
    await new Promise((resolve) => setTimeout(resolve, 800));
    const has = (row) => Boolean(document.querySelector(`[data-msgr-row="${row}"]`));
    return { list0: has('account-0'), list1: has('account-1'), remove0: has('account-remove-0'), remove1: has('account-remove-1'), root: Boolean(window.PoorijaSettingsPages) };
  });
  check('it lists both accounts with a remove row for each', page.list0 && page.list1 && page.remove0 && page.remove1, JSON.stringify(page));
  const offered = await A.evaluate(async () => {
    let seen = [];
    const choose = window.PoorijaDialogs.choose;
    window.PoorijaDialogs.choose = async (_message, choices) => { seen = choices.map((choice) => choice.value); return null; };
    await window.openChatAccountSwitcher();
    window.PoorijaDialogs.choose = choose;
    return seen;
  });
  check('the switcher sheet offers "Remove an account" too', offered.includes('remove'), JSON.stringify(offered));

  console.log('\n===== removing the second account from the main one =====');
  await A.evaluate(() => sessionStorage.setItem('__confirms', '0'));
  await A.evaluate(() => document.querySelector('[data-msgr-row="account-remove-1"]')?.click());
  check('it opens the second account and comes back to the main one, without it', await settled(A, [0], 0));
  await unlocked(A);
  check('it asked twice', await A.evaluate(() => sessionStorage.getItem('__confirms')) === '2', await A.evaluate(() => sessionStorage.getItem('__confirms')));
  await answerYes(A);
  check('the relay emptied its mailbox', mailbox(fp(cardA1)).length === 0, String(mailbox(fp(cardA1)).length));
  check('this device\'s push row for it was handed back', unsubscribed.some((body) => body.fingerprint === fp(cardA1) && body.endpoint === FAKE_ENDPOINT), JSON.stringify(unsubscribed.map((b) => ({ f: String(b.fingerprint).slice(0, 10), e: b.endpoint }))));
  const after1 = await noticeRecords(A);
  check('its notice keys are gone from IndexedDB and Cache Storage', !after1.idb.includes(`keys:${pid}:a1`) && !after1.cache.includes(`${pid}:a1`), JSON.stringify(after1));
  check('its keys and history are gone from here', await storedUnder(A, 'poorija_p_<pid>_a1_') === 0 && await segmentsUnder(A, 'poorija_p_<pid>_a1_') === 0);
  check('the person is told the relay forgot it', await waitFor(A, () => /deleted its mailbox|صندوق و ثبت اعلان آن را پاک کرد/.test(document.body.innerText), { timeoutMs: 15000 }));
  const main = await state(A);
  check('the main account is whole', main.account === 0 && main.fingerprint === fp(cardA0) && main.texts.includes('kept-in-the-main-account'), JSON.stringify({ a: main.account, t: main.texts }));

  console.log('\n===== removing the first account =====');
  await A.evaluate(() => { window.addChatAccount(); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  await answerYes(A);
  await online(A);
  const cardNew = await identity(A);
  check('a new account takes number 1', (await state(A)).account === 1 && fp(cardNew) !== fp(cardA0));
  await send(B, fp(cardA0), 'waiting-for-the-main');
  const queued0 = await (async () => {
    for (let i = 0; i < 40; i += 1) { if (mailbox(fp(cardA0)).length) return true; await A.waitForTimeout(500); }
    return false;
  })();
  check('mail waits in the main account\'s mailbox', queued0);
  const profileKeys = await A.evaluate(() => {
    const pid = window.PoorijaApp.state.activeProfile.pid;
    const own = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = String(localStorage.key(i));
      if (key.startsWith(`poorija_p_${pid}_`) && !key.startsWith(`poorija_p_${pid}_chat_`) && !/^poorija_p_[^_]+_a\d_/.test(key) && key !== `poorija_p_${pid}_accounts`) own.push(key);
    }
    return own.sort();
  });
  await A.evaluate(() => sessionStorage.setItem('__confirms', '0'));
  await A.evaluate(async () => {
    window.PoorijaSettingsPages?.open('accounts');
    await new Promise((resolve) => setTimeout(resolve, 800));
    document.querySelector('[data-msgr-row="account-remove-0"]')?.click();
  });
  check('it goes too, and the second stays open', await settled(A, [1], 1));
  await unlocked(A);
  await answerYes(A);
  check('asked twice again', await A.evaluate(() => sessionStorage.getItem('__confirms')) === '2');
  check('the relay emptied the main account\'s mailbox', mailbox(fp(cardA0)).length === 0, String(mailbox(fp(cardA0)).length));
  check('and this device\'s push row for it', unsubscribed.some((body) => body.fingerprint === fp(cardA0) && body.endpoint === FAKE_ENDPOINT));
  check('its chat keys and history are gone', await storedUnder(A, 'poorija_p_<pid>_chat_') === 0 && await segmentsUnder(A, 'poorija_p_<pid>_chat_') === 0);
  const profileKeysAfter = await A.evaluate((before) => before.filter((key) => localStorage.getItem(key) !== null), profileKeys);
  check('the profile\'s other data stays', profileKeysAfter.length === profileKeys.length && profileKeys.length > 0, JSON.stringify({ before: profileKeys.length, after: profileKeysAfter.length }));
  const record = await A.evaluate(() => JSON.parse(localStorage.getItem(`poorija_p_${window.PoorijaApp.state.activeProfile.pid}_accounts`) || '{}'));
  check('the record says the first is gone', record.noFirst === true && record.list.join() === '1', JSON.stringify(record));
  check('the open account is whole and online', (await state(A)).fingerprint === fp(cardNew) && await online(A));

  console.log('\n===== the next account takes the free number =====');
  await A.evaluate(() => { window.addChatAccount(); });
  await A.waitForTimeout(1500);
  await unlocked(A);
  await answerYes(A);
  await online(A);
  const reborn = await state(A);
  check('it is number 0 again, with a new identity and nothing of the old', reborn.account === 0 && reborn.fingerprint && reborn.fingerprint !== fp(cardA0) && !reborn.texts.includes('kept-in-the-main-account'), JSON.stringify({ a: reborn.account, t: reborn.texts }));
  check('both are listed', reborn.accounts.join() === '0,1', reborn.accounts.join());

  check('no page error', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
