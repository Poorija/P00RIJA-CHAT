/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Whoever can answer the three security questions has not shown the old password, so a new password set that way opens
 * an empty vault and nothing else — also while the app is only locked and still running, when the page holds the old
 * vault's key. The person holding such a phone is played here, with the buttons of the lock screen: the answers must
 * not open what was stored, must not step around two-step verification, and must leave nothing of the old account in
 * the page. A reset after a reload, and a change of password from Settings (which does keep everything), stay as they
 * were.
 *
 *   node tests/e2e/_local-stack.mjs lockedreset
 */
import { openApp, browser, waitFor, PASS, BASE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks();
const MARK = 'only-under-the-old-password';
const NEW_PASS = 'Reset#Probe2026!new';
const THIRD_PASS = 'Changed#Probe2026!again';
const TOTP = 'JBSWY3DPEHPK3PXP';

const isLocked = (page) => page.evaluate(() => window.PoorijaApp?.state?.isLocked !== false);
const click = (page, selector) => page.evaluate((s) => document.querySelector(s)?.click(), selector);
const fill = (page, values) => page.evaluate((entries) => {
  for (const [id, value] of entries) {
    const field = document.getElementById(id);
    if (!field) continue;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
}, Object.entries(values));

/* What this page can show or read of the account that set MARK. */
const whatIsLeft = (page, oldFingerprint) => page.evaluate(({ mark, old }) => {
  const stored = localStorage.getItem('poorija_chat_probe');
  const value = stored ? window.decryptStorageData?.(stored) : null;
  return {
    probe: JSON.stringify(value || '').includes(mark),
    name: String(window.chatState?.profile?.name || '').includes(mark),
    history: JSON.stringify(window.chatState?.history || {}).includes(mark),
    identity: Boolean(old) && window.chatState?.identity?.fingerprint === old,
  };
}, { mark: MARK, old: oldFingerprint });
const nothing = (left) => !left.probe && !left.name && !left.history && !left.identity;

/* The lock screen's own path: "forgot your password", the three answers, a new password. */
async function resetByAnswers(page, password) {
  await click(page, '[data-on-click="a18"]');
  await page.waitForTimeout(500);
  await fill(page, { resetA1: 'answer0', resetA2: 'answer1', resetA3: 'answer2' });
  await click(page, '#verifyResetBtn');
  await waitFor(page, () => !document.getElementById('resetNewPasswordSection')?.classList.contains('hidden'), { timeoutMs: 10000 });
  await fill(page, { resetNewPassword: password, resetConfirmPassword: password });
  await page.evaluate(() => { window.__beforeReset = true; });
  await click(page, '#setNewResetPasswordBtn');
  /* Either the page starts again or it opens where it stands; both take a moment. */
  await page.waitForTimeout(6000);
  await page.waitForLoadState('load').catch(() => {});
  await waitFor(page, () => Boolean(window.PoorijaApp && window.chatState), { timeoutMs: 30000 });
  await page.waitForTimeout(1500);
}

async function signIn(page, password) {
  await page.evaluate(() => { document.getElementById('mobileInstallGate')?.classList.add('hidden'); });
  await fill(page, { unlockPassword: password });
  const code = await page.evaluate((secret) => new window.OTPAuth.TOTP({ secret: window.OTPAuth.Secret.fromBase32(secret) }).generate(), TOTP);
  await fill(page, { login2FACode: code });
  await click(page, '[data-on-click="a16"]');
  const open = await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 20000 });
  await page.waitForTimeout(2500);
  return open;
}

try {
  const page = await openApp('Owner');

  console.log('\n===== an app that is locked and still running =====');
  const oldFingerprint = await page.evaluate((mark) => {
    localStorage.setItem('poorija_chat_probe', window.encryptStorageData({ secret: mark }));
    window.chatState.profile.name = mark;
    window.saveEncrypted(window.CHAT_PROFILE_STORAGE_KEY, window.chatState.profile);
    window.chatState.history.probe = [{ id: 'probe-1', type: 'text', text: mark, direction: 'out', createdAt: new Date().toISOString() }];
    window.storeHistory();
    return window.chatState.identity?.fingerprint || '';
  }, MARK);
  const seeded = await whatIsLeft(page, oldFingerprint);
  check('the account holds something to lose', seeded.probe && seeded.name && seeded.history && seeded.identity, JSON.stringify(seeded));

  await page.evaluate((secret) => {
    localStorage.setItem('poorija_2fa', JSON.stringify({ enabled: true, secret }));
    window.PoorijaApp.state.twoFA = { enabled: true, secret };
    window.lockApp();
  }, TOTP);
  await page.waitForTimeout(1200);
  check('it is locked', await isLocked(page));

  await resetByAnswers(page, NEW_PASS);
  check('the answers alone do not open the app: the new password and the two-step code are asked', await isLocked(page));
  const behindLock = await whatIsLeft(page, oldFingerprint);
  check('and the page behind the lock holds nothing of the old account', nothing(behindLock), JSON.stringify(behindLock));

  const oldOpens = await page.evaluate(async (pass) => {
    try { return Boolean(await window.PoorijaVault.openVault(pass)); } catch (_error) { return false; }
  }, PASS);
  check('the old password opens nothing any more', !oldOpens);

  if (await isLocked(page)) check('the new password and the code open the app', await signIn(page, NEW_PASS));
  const after = await whatIsLeft(page, oldFingerprint);
  check('nothing stored under the old password can be read or seen', nothing(after), JSON.stringify(after));

  console.log('\n===== after the app was closed, as before =====');
  await page.evaluate(() => { localStorage.removeItem('poorija_2fa'); });
  await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
  await waitFor(page, () => Boolean(window.PoorijaApp && window.chatState), { timeoutMs: 30000 });
  await page.waitForTimeout(2000);
  check('a fresh page is locked', await isLocked(page));
  await resetByAnswers(page, NEW_PASS);
  check('the answers set a new password and the empty app opens', !(await isLocked(page)));

  console.log('\n===== a change of password in Settings keeps everything =====');
  await page.evaluate((mark) => { localStorage.setItem('poorija_chat_probe', window.encryptStorageData({ secret: mark })); }, MARK);
  await fill(page, { currentPassword: NEW_PASS, newPassword: THIRD_PASS, confirmNewPassword: THIRD_PASS });
  await click(page, '[data-on-click="a54"]');
  await page.waitForTimeout(5000);
  const opensNew = await page.evaluate(async (pass) => {
    try { return Boolean(await window.PoorijaVault.openVault(pass)); } catch (_error) { return false; }
  }, THIRD_PASS);
  const kept = await whatIsLeft(page, '');
  check('the new password opens the vault', opensNew);
  check('and what was stored is still there', kept.probe, JSON.stringify(kept));
  check('no page error', page.__errors.length === 0, page.__errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
