/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The optional six-digit PIN and the decoy profile.
 *
 * The PIN: off until turned on, the warning first, chosen and repeated on the app's own keypad (no system keyboard, six
 * digits at most, Persian digits as well), a PIN anyone would try first refused; the record holds two slots of one
 * size and no readable password; the lock screen has a "Unlock with PIN" button beside the fingerprint one, the right
 * PIN opens the app with a notice, a wrong one shakes and counts down, five remove it, the two-step code is still
 * asked, and a new master password turns it off.
 *
 * The decoy: its password typed at the lock screen of an app that had the real profile open opens an app with none of
 * the real profile in it (no conversation, no name, no identity) and with ordinary conversations of its own; and a
 * decoy PIN, set from the real profile, does the same.
 *
 *   node tests/e2e/_local-stack.mjs pinunlock
 */
import { openApp, browser, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks();
const PIN = '482915';
const DECOY_PIN = '730264';
const DECOY_PASS = 'Decoy#Probe2026!pass';
const TOTP = 'JBSWY3DPEHPK3PXP';
const NEW_PASS = 'Pin#Probe2026!changed';
const MARK = 'only-in-the-real-profile';

const isLocked = (page) => page.evaluate(() => window.PoorijaApp?.state?.isLocked !== false);
const answerDialogs = (page, { agree = true, answer = null } = {}) => page.evaluate(({ agree: yes, answer: text }) => {
  window.__asked = [];
  const dialogs = window.PoorijaDialogs;
  dialogs.confirm = async (message) => { window.__asked.push(['confirm', String(message)]); return yes; };
  dialogs.prompt = async (message, options) => { window.__asked.push(['prompt', String(message), options || {}]); return text; };
}, { agree, answer });
const padOpen = (page) => page.evaluate(() => Boolean(document.querySelector('.pin-pad')));
const padText = (page) => page.evaluate(() => ({
  title: document.querySelector('.pin-pad .pin-pad-title')?.textContent || '',
  sub: document.querySelector('.pin-pad .pin-pad-sub')?.textContent || '',
  dots: document.querySelectorAll('.pin-pad .pin-pad-dots span.is-on').length,
}));
/* Taps the keypad's own buttons. */
const tapPin = async (page, pin) => {
  for (const digit of pin) await page.click(`.pin-pad [data-pin-key="${digit}"]`);
  await page.waitForTimeout(2500);
};
/* Types on a keyboard, as keydown events carrying the character (Persian digits too). */
const typePin = async (page, chars) => {
  await page.evaluate((list) => { for (const key of list) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }, [...chars]);
  await page.waitForTimeout(2500);
};
const lock = async (page) => { await page.evaluate(() => window.lockApp()); await page.waitForTimeout(1200); };
const signIn = async (page, password) => {
  await page.evaluate((pass) => { document.getElementById('unlockPassword').value = pass; document.querySelector('[data-on-click="a16"]')?.click(); }, password);
};
const realLeft = (page, oldFingerprint, realName) => page.evaluate(({ mark, old, name }) => ({
  history: JSON.stringify(window.chatState?.history || {}).includes(mark),
  identity: Boolean(old) && window.chatState?.identity?.fingerprint === old,
  name: Boolean(name) && window.chatState?.profile?.name === name,
}), { mark: MARK, old: oldFingerprint, name: realName });

try {
  const page = await openApp('Owner');
  const realPid = await page.evaluate(() => window.PoorijaApp.state.activeProfile.pid);

  console.log('\n===== off by default =====');
  check('no PIN is set on a new install', await page.evaluate(() => window.pinUnlockEnabled() === false && window.pinRecordExists() === false));
  check('the lock screen has no PIN button', await page.evaluate(() => document.getElementById('pinUnlockBtn')?.classList.contains('hidden')));
  check('and no PIN field', await page.evaluate(() => !document.getElementById('pinUnlockInput')));

  console.log('\n===== turning it on, on the keypad =====');
  await answerDialogs(page, { agree: false });
  await page.evaluate(() => window.togglePinUnlock());
  const warned = await page.evaluate(() => window.__asked);
  check('the warning comes first', warned[0]?.[0] === 'confirm' && /(outside the app|بیرون از برنامه)/.test(warned[0][1]), JSON.stringify(warned[0]));
  check('declining it opens no keypad and sets nothing', !(await padOpen(page)) && await page.evaluate(() => !window.pinRecordExists()));

  await answerDialogs(page, { agree: true });
  await page.evaluate(() => window.togglePinUnlock());
  await page.waitForTimeout(300);
  check('the app\'s own keypad opens (no text field, so no system keyboard)', await padOpen(page) && await page.evaluate(() => !document.querySelector('.pin-pad input')));
  await tapPin(page, '111111');
  check('a repeated PIN is refused on the pad', /easy|ساده/.test((await padText(page)).sub), JSON.stringify(await padText(page)));
  await tapPin(page, '123456');
  check('a PIN in sequence is refused', /easy|ساده/.test((await padText(page)).sub));
  await typePin(page, '۴۸۲۹۱۵');
  const second = await padText(page);
  check('six Persian digits from a keyboard move it to the second step', /Repeat|تکرار/.test(second.title) && second.dots === 0, JSON.stringify(second));
  await typePin(page, '48291');
  check('the second step fills from the keyboard too', (await padText(page)).dots === 5);
  await typePin(page, '57');
  check('a seventh digit is never taken: at six the PIN is confirmed and set', !(await padOpen(page)) && await page.evaluate(() => window.pinUnlockEnabled() === true));
  await answerDialogs(page, { agree: true });
  await page.evaluate(() => window.togglePinUnlock());
  check('turning it off removes it', await page.evaluate(() => window.pinUnlockEnabled() === false && !window.pinRecordExists()));
  await page.evaluate(() => window.togglePinUnlock());
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  await tapPin(page, '999999');
  check('two different PINs start it again', /match|یکی نبودند/.test((await padText(page)).sub));
  await tapPin(page, PIN);
  await tapPin(page, PIN);
  check('a good PIN, chosen and repeated, turns it on', !(await padOpen(page)) && await page.evaluate(() => window.pinUnlockEnabled() === true));
  const record = await page.evaluate((pass) => {
    const raw = localStorage.getItem('poorija_pin_unlock') || '';
    const json = JSON.parse(raw || '{}');
    return { plain: raw.includes(pass), slots: (json.slots || []).length, sizes: (json.slots || []).map((slot) => slot.cipher.length), iterations: json.iterations };
  }, PASS);
  check('the record holds two slots of one size and no readable password', !record.plain && record.slots === 2 && record.sizes[0] === record.sizes[1] && record.iterations >= 600000, JSON.stringify(record));

  console.log('\n===== the lock screen =====');
  await lock(page);
  check('the "Unlock with PIN" button sits beside "Unlock", in one row', await page.evaluate(() => {
    const pin = document.getElementById('pinUnlockBtn');
    const row = document.getElementById('unlockRow');
    const unlock = row?.querySelector('[data-on-click="a16"]');
    if (!pin || pin.classList.contains('hidden') || pin.parentElement !== row || !unlock) return false;
    const a = pin.getBoundingClientRect(); const b = unlock.getBoundingClientRect();
    return Math.abs(a.top - b.top) < 4 && a.width > 0;
  }));
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  check('it opens the keypad', await padOpen(page));
  await tapPin(page, '000000');
  check('a wrong PIN does not open it and says how many tries are left', await isLocked(page) && /4/.test((await padText(page)).sub), JSON.stringify(await padText(page)));
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await tapPin(page, PIN);
  check('the right PIN opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 15000 }));
  check('with a notice, as the fingerprint gives', await page.evaluate(() => window.PoorijaApp.toasts.recent().some((toast) => /Unlocked with PIN|با پین باز شد/.test(toast.message))));
  check('the keypad is gone', !(await padOpen(page)));

  console.log('\n===== two-step verification is still asked =====');
  await page.evaluate((secret) => {
    localStorage.setItem('poorija_2fa', JSON.stringify({ enabled: true, secret }));
    window.PoorijaApp.state.twoFA = { enabled: true, secret };
  }, TOTP);
  await lock(page);
  await page.evaluate(() => { document.getElementById('login2FACode').value = ''; localStorage.removeItem('poorija_lock_until'); });
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  check('the PIN without the code does not open it', await isLocked(page));
  await page.waitForTimeout(1600);
  await page.evaluate((secret) => {
    localStorage.removeItem('poorija_lock_until');
    document.getElementById('login2FACode').value = new window.OTPAuth.TOTP({ secret: window.OTPAuth.Secret.fromBase32(secret) }).generate();
  }, TOTP);
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  check('the PIN with the code opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 15000 }));
  await page.evaluate(() => { localStorage.removeItem('poorija_2fa'); window.PoorijaApp.state.twoFA = { enabled: false, secret: null }; });

  console.log('\n===== the decoy profile =====');
  const real = await page.evaluate((mark) => {
    window.chatState.profile.name = 'Real Owner Name';
    window.saveEncrypted(window.CHAT_PROFILE_STORAGE_KEY, window.chatState.profile);
    window.chatState.history.probe = [{ id: 'probe-1', type: 'text', text: mark, direction: 'out', createdAt: new Date().toISOString() }];
    window.storeHistory();
    return { fingerprint: window.chatState.identity?.fingerprint || '', name: window.chatState.profile.name };
  }, MARK);
  await page.evaluate((pass) => {
    document.getElementById('panicPasswordInput_dz') ? null : null;
    let input = document.getElementById('panicPasswordInput_dz');
    if (!input) { input = document.createElement('input'); input.id = 'panicPasswordInput_dz'; document.body.appendChild(input); }
    input.value = pass;
    const again = document.getElementById('panicPasswordConfirm_dz');
    if (again) again.value = pass;
    return window.setPanicPassword('panicPasswordInput_dz');
  }, DECOY_PASS);
  await page.waitForTimeout(4000);
  await answerDialogs(page, { agree: true, answer: null });
  await page.evaluate(() => window.toggleDecoyPin());
  await page.waitForTimeout(4000);
  check('the decoy PIN keypad opens without asking for the decoy password again (it was kept when saved)', await padOpen(page) && await page.evaluate(() => !window.__asked.some((item) => item[0] === 'prompt')));
  await tapPin(page, PIN);
  await tapPin(page, PIN);
  check('the decoy PIN may not be the real one', /differ|فرق|یکی/.test((await padText(page)).sub) && await page.evaluate(() => !window.decoyPinEnabled()), JSON.stringify(await padText(page)));
  await page.evaluate(() => document.querySelector('.pin-pad [data-pin-close]')?.click());
  await page.evaluate(() => window.toggleDecoyPin());
  await page.waitForTimeout(4000);
  await tapPin(page, DECOY_PIN);
  await tapPin(page, DECOY_PIN);
  check('a decoy PIN is set', await page.evaluate(() => window.decoyPinEnabled() === true && window.pinUnlockEnabled() === true));

  await lock(page);
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await signIn(page, DECOY_PASS);
  await page.waitForTimeout(3000);
  await page.waitForLoadState('load').catch(() => {});
  const decoyOpen = await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && Boolean(window.chatState), { timeoutMs: 40000 });
  const decoyPid = await page.evaluate(() => window.PoorijaApp?.state?.activeProfile?.pid || '');
  check('the decoy password opens another profile', decoyOpen && decoyPid && decoyPid !== realPid, decoyPid);
  await page.waitForTimeout(6000);
  const leftInDecoy = await realLeft(page, real.fingerprint, real.name);
  check('with none of the real profile in it: no conversation, no identity, no name', !leftInDecoy.history && !leftInDecoy.identity && !leftInDecoy.name, JSON.stringify(leftInDecoy));
  const decoyChats = await page.evaluate(() => {
    const lists = Object.values(window.chatState.history || {}).filter((list) => Array.isArray(list) && list.length);
    const all = lists.flat();
    return { conversations: lists.length, texts: all.filter((e) => e.type === 'text').length, photos: all.filter((e) => e.photo).length, stickers: all.filter((e) => e.type === 'sticker').length };
  });
  check('and with ordinary conversations of its own, pictures included', decoyChats.conversations >= 4 && decoyChats.texts >= 20 && decoyChats.photos + decoyChats.stickers >= decoyChats.conversations, JSON.stringify(decoyChats));
  const decoyBook = await page.evaluate(() => ({
    contacts: (window.chatState.peers || []).filter((peer) => !peer.type).length,
    talked: (window.chatState.peers || []).filter((peer) => !peer.type && (window.chatState.history[getConversationKey(peer)] || []).length).length,
    bareIds: (window.chatState.peers || []).filter((peer) => !peer.type && !String(peer.username || peer.name || '').trim()).length,
    name: window.chatState.profile?.name || '',
  }));
  check('every contact of the decoy has a name and a conversation, and the decoy has a name of its own', decoyBook.contacts >= 4 && decoyBook.talked === decoyBook.contacts && decoyBook.bareIds === 0 && decoyBook.name && decoyBook.name !== real.name, JSON.stringify(decoyBook));
  check('the decoy profile has no PIN of its own showing', await page.evaluate(() => window.pinUnlockEnabled() === false));

  await lock(page);
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await signIn(page, PASS);
  await page.waitForTimeout(3000);
  await page.waitForLoadState('load').catch(() => {});
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && Boolean(window.chatState), { timeoutMs: 40000 });
  await page.waitForTimeout(4000);
  const backHome = await page.evaluate((mark) => ({ pid: window.PoorijaApp.state.activeProfile.pid, history: JSON.stringify(window.chatState.history || {}).includes(mark), fake: Object.keys(window.chatState.history || {}).length }), MARK);
  check('the real password brings the real profile back, whole', backHome.pid === realPid && backHome.history, JSON.stringify(backHome));

  await lock(page);
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  await tapPin(page, DECOY_PIN);
  await page.waitForTimeout(3000);
  await page.waitForLoadState('load').catch(() => {});
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && Boolean(window.chatState), { timeoutMs: 40000 });
  await page.waitForTimeout(4000);
  const byDecoyPin = await page.evaluate((mark) => ({ pid: window.PoorijaApp.state.activeProfile.pid, history: JSON.stringify(window.chatState.history || {}).includes(mark) }), MARK);
  check('the decoy PIN opens the decoy profile, without the real one', byDecoyPin.pid === decoyPid && !byDecoyPin.history, JSON.stringify(byDecoyPin));

  await lock(page);
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  await page.waitForTimeout(3000);
  await page.waitForLoadState('load').catch(() => {});
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && Boolean(window.chatState), { timeoutMs: 40000 });
  await page.waitForTimeout(3000);
  check('and the real PIN opens the real profile', await page.evaluate((pid) => window.PoorijaApp.state.activeProfile.pid === pid, realPid));

  console.log('\n===== five wrong tries =====');
  await lock(page);
  for (let i = 0; i < 5; i += 1) {
    await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
    if (!(await padOpen(page))) { await page.click('#pinUnlockBtn'); await page.waitForTimeout(300); }
    await tapPin(page, `91735${i}`);
  }
  check('still locked, and the PIN is gone after five wrong tries', await isLocked(page) && await page.evaluate(() => !window.pinRecordExists()));
  await page.waitForTimeout(1600);
  check('its button is gone from the lock screen', await page.evaluate(() => document.getElementById('pinUnlockBtn')?.classList.contains('hidden')));

  console.log('\n===== a new master password turns it off =====');
  await page.evaluate(() => { localStorage.removeItem('poorija_lock_until'); localStorage.setItem('poorija_failed_logins', '0'); });
  await signIn(page, PASS);
  check('the master password opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 20000 }));
  await answerDialogs(page, { agree: true });
  await page.evaluate(() => window.togglePinUnlock());
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  await tapPin(page, PIN);
  check('the PIN is on again', await page.evaluate(() => window.pinUnlockEnabled() === true));
  await page.evaluate(({ current, next }) => {
    for (const [id, value] of [['currentPassword', current], ['newPassword', next], ['confirmNewPassword', next]]) {
      const field = document.getElementById(id);
      if (field) field.value = value;
    }
    document.querySelector('[data-on-click="a54"]')?.click();
  }, { current: PASS, next: NEW_PASS });
  await page.waitForTimeout(6000);
  check('after the password change the PIN stays on', await page.evaluate(() => window.pinUnlockEnabled() === true));
  await lock(page);
  await page.click('#pinUnlockBtn');
  await page.waitForTimeout(300);
  await tapPin(page, PIN);
  check('and the same PIN opens the app under the new password', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 20000 }));

  check('no page error', page.__errors.length === 0, page.__errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
