/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The optional six-digit PIN on the lock screen. It is off until the person turns it on, and turning it on shows the
 * warning first; a PIN anyone would try first is refused; the record it leaves holds no readable password; the lock
 * screen opens with the right PIN, refuses a wrong one, removes the PIN after five wrong tries, still asks for the
 * two-step code where one is set, and a new master password turns the PIN off. The dialogs are answered by replacing
 * their two methods; everything else is the page's own code.
 *
 *   node tests/e2e/_local-stack.mjs pinunlock
 */
import { openApp, browser, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks();
const PIN = '482915';
const TOTP = 'JBSWY3DPEHPK3PXP';
const NEW_PASS = 'Pin#Probe2026!changed';

const isLocked = (page) => page.evaluate(() => window.PoorijaApp?.state?.isLocked !== false);
/* Answers the next confirm with `agree` and the next prompt with `answer`; records what was asked. */
const answerDialogs = (page, { agree = true, answer = null } = {}) => page.evaluate(({ agree: yes, answer: text }) => {
  window.__asked = [];
  const dialogs = window.PoorijaDialogs;
  dialogs.__confirm = dialogs.__confirm || dialogs.confirm;
  dialogs.__prompt = dialogs.__prompt || dialogs.prompt;
  dialogs.confirm = async (message) => { window.__asked.push(['confirm', String(message)]); return yes; };
  dialogs.prompt = async (message, options) => { window.__asked.push(['prompt', String(message), options || {}]); return text; };
}, { agree, answer });
const typePin = async (page, pin) => {
  await page.evaluate((value) => {
    const input = document.getElementById('pinUnlockInput');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, pin);
  await page.waitForTimeout(2500);
};
const lock = async (page) => {
  await page.evaluate(() => window.lockApp());
  await page.waitForTimeout(1200);
};

try {
  const page = await openApp('Owner');

  console.log('\n===== off by default =====');
  check('no PIN is set on a new install', await page.evaluate(() => window.pinUnlockEnabled() === false));
  check('the lock screen shows no PIN field', await page.evaluate(() => document.getElementById('pinUnlockSection')?.classList.contains('hidden')));

  console.log('\n===== turning it on =====');
  await answerDialogs(page, { agree: false, answer: PIN });
  await page.evaluate(() => window.togglePinUnlock());
  const warned = await page.evaluate(() => window.__asked);
  check('the warning comes first', warned[0]?.[0] === 'confirm' && /PIN|پین/.test(warned[0][1]) && /(offline|outside the app|بیرون از برنامه)/.test(warned[0][1]), JSON.stringify(warned[0]));
  check('declining the warning sets nothing', await page.evaluate(() => window.pinUnlockEnabled() === false));

  await answerDialogs(page, { agree: true, answer: '111111' });
  await page.evaluate(() => window.togglePinUnlock());
  check('a repeated PIN is refused', await page.evaluate(() => window.pinUnlockEnabled() === false));
  await answerDialogs(page, { agree: true, answer: '123456' });
  await page.evaluate(() => window.togglePinUnlock());
  check('a PIN in sequence is refused', await page.evaluate(() => window.pinUnlockEnabled() === false));
  await answerDialogs(page, { agree: true, answer: '4829' });
  await page.evaluate(() => window.togglePinUnlock());
  check('a PIN that is not six digits is refused', await page.evaluate(() => window.pinUnlockEnabled() === false));

  await answerDialogs(page, { agree: true, answer: '۴۸۲۹۱۵' });
  await page.evaluate(() => window.togglePinUnlock());
  check('a good PIN, typed in Persian digits, is accepted', await page.evaluate(() => window.pinUnlockEnabled() === true));
  const asked = await page.evaluate(() => window.__asked.find((item) => item[0] === 'prompt')?.[2] || {});
  check('the PIN is asked for twice, hidden, on a number pad', asked.password === true && asked.confirmPassword === true && asked.inputMode === 'numeric', JSON.stringify(asked));
  const record = await page.evaluate((pass) => {
    const raw = localStorage.getItem('poorija_pin_unlock') || '';
    return { raw: raw.includes(pass), json: JSON.parse(raw || '{}') };
  }, PASS);
  check('the stored record holds no readable password', !record.raw && Boolean(record.json.cipher) && record.json.iterations >= 600000, JSON.stringify({ ...record.json, cipher: '…' }));

  console.log('\n===== the lock screen =====');
  await lock(page);
  check('it is locked', await isLocked(page));
  check('the PIN field is shown', await page.evaluate(() => !document.getElementById('pinUnlockSection')?.classList.contains('hidden')));
  await typePin(page, '000000');
  check('a wrong PIN does not open it', await isLocked(page));
  check('and says how many tries are left', await page.evaluate(() => /4/.test(document.getElementById('pinUnlockError')?.textContent || '')));
  await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
  await typePin(page, PIN);
  check('the right PIN opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 15000 }));
  check('the try counter starts again', await page.evaluate(() => !JSON.parse(localStorage.getItem('poorija_pin_unlock') || '{}').tries));

  console.log('\n===== two-step verification is still asked =====');
  await page.evaluate((secret) => {
    localStorage.setItem('poorija_2fa', JSON.stringify({ enabled: true, secret }));
    window.PoorijaApp.state.twoFA = { enabled: true, secret };
  }, TOTP);
  await lock(page);
  await page.evaluate(() => { const field = document.getElementById('login2FACode'); if (field) field.value = ''; localStorage.removeItem('poorija_lock_until'); });
  await typePin(page, PIN);
  check('the PIN without the code does not open it', await isLocked(page));
  await page.evaluate((secret) => {
    localStorage.removeItem('poorija_lock_until');
    document.getElementById('login2FACode').value = new window.OTPAuth.TOTP({ secret: window.OTPAuth.Secret.fromBase32(secret) }).generate();
  }, TOTP);
  await typePin(page, PIN);
  check('the PIN with the code opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 15000 }));
  await page.evaluate(() => {
    localStorage.removeItem('poorija_2fa');
    window.PoorijaApp.state.twoFA = { enabled: false, secret: null };
  });

  console.log('\n===== five wrong tries =====');
  await lock(page);
  for (let i = 0; i < 5; i += 1) {
    await page.evaluate(() => localStorage.removeItem('poorija_lock_until'));
    await typePin(page, `91735${i}`);
  }
  check('still locked', await isLocked(page));
  check('the PIN is removed after five wrong tries', await page.evaluate(() => window.pinUnlockEnabled() === false));
  check('and its field is gone from the lock screen', await page.evaluate(() => document.getElementById('pinUnlockSection')?.classList.contains('hidden')));

  console.log('\n===== a new master password turns it off =====');
  await page.evaluate(() => { localStorage.removeItem('poorija_lock_until'); localStorage.setItem('poorija_failed_logins', '0'); });
  await page.evaluate((pass) => { document.getElementById('unlockPassword').value = pass; }, PASS);
  await page.evaluate(() => document.querySelector('[data-on-click="a16"]')?.click());
  check('the master password opens it', await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 20000 }));
  await answerDialogs(page, { agree: true, answer: PIN });
  await page.evaluate(() => window.togglePinUnlock());
  check('the PIN is on again', await page.evaluate(() => window.pinUnlockEnabled() === true));
  await page.evaluate(({ current, next }) => {
    for (const [id, value] of [['currentPassword', current], ['newPassword', next], ['confirmNewPassword', next]]) {
      const field = document.getElementById(id);
      if (field) field.value = value;
    }
    document.querySelector('[data-on-click="a54"]')?.click();
  }, { current: PASS, next: NEW_PASS });
  await page.waitForTimeout(6000);
  check('after the password change the PIN is off', await page.evaluate(() => window.pinUnlockEnabled() === false));

  check('no page error', page.__errors.length === 0, page.__errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
