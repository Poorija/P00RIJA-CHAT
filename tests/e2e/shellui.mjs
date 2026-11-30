/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* What the desktop app asks and shows, against a stand-in for its shell.
 *
 *   - the "connect to a relay server?" question comes when there is no relay or
 *     the address set is not one, and never merely because the app was opened
 *     again: not on the lock screen, not with a relay saved, not for a relay
 *     that has worked and is out of reach for now;
 *   - "notify while the app is closed" is a browser's push service: the desktop
 *     app does not offer it, a browser does.
 *
 *   node tests/e2e/_local-stack.mjs shellui
 */
import { openApp, browser, waitFor, PASS } from './_chat-harness.mjs';
import { startTwoStacks } from './_two-stacks.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300 });
/* The shell is there only once the page is told so, so the profile can be made
   first the ordinary way. */
const shell = () => {
  try { if (localStorage.getItem('mock-shell') !== '1') return; } catch (_error) { return; }
  window.__TAURI__ = { core: { invoke: async (command) => {
    if (command === 'desktop_platform_info') return { os: 'macos', arch: 'aarch64', appVersion: 'test' };
    if (command === 'desktop_get_shell_settings') return { closeBehavior: 'tray', proxyUrl: '' };
    return null;
  } } };
};
const question = (page) => page.evaluate(() => {
  const text = document.querySelector('.poorija-dialog-backdrop.is-open')?.textContent || '';
  return /relay server\?|does not answer as a relay/i.test(text) ? text.replace(/\s+/g, ' ').trim() : '';
});
const answerLater = (page) => page.evaluate(() => {
  const dialog = document.querySelector('.poorija-dialog-backdrop.is-open');
  [...(dialog?.querySelectorAll('button') || [])].find((button) => /maybe later/i.test(button.textContent))?.click();
});
/* Opened again as the desktop app opens: on the Chats tab, which starts the
   messenger while the vault is still shut. */
const again = async (page) => {
  const home = new URL('/index.html#chat', page.url()).href;
  await page.goto('about:blank');
  await page.goto(home, { waitUntil: 'load' });
  await page.waitForTimeout(3500);
};
const unlock = async (page, wait = 3500) => {
  await page.evaluate((pass) => {
    const field = document.getElementById('unlockPassword');
    field.value = pass;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    window.unlockApp();
  }, PASS);
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 60000 });
  await page.waitForTimeout(wait);
};
const setRelay = (page, address) => page.evaluate((value) => {
  const field = document.getElementById('chatServerUrl');
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('chatConnectBtn').click();
}, address);
const notificationsPage = (page) => page.evaluate(async () => {
  window.switchTab?.('settings');
  await new Promise((r) => setTimeout(r, 600));
  window.PoorijaSettingsPages.open('notifications');
  await new Promise((r) => setTimeout(r, 900));
  const shown = [...document.querySelectorAll('.msgr-row')].filter((row) => row.getClientRects().length).map((row) => row.textContent.replace(/\s+/g, ' ').trim());
  window.switchTab?.('chat');
  return shown;
});

const stacks = await startTwoStacks();
try {
  const PAGE = await openApp('SHELL', { origin: stacks.a.url, relay: stacks.a.url, init: shell });
  const inBrowser = await notificationsPage(PAGE);
  check('a browser offers notices while the app is closed', inBrowser.some((row) => /while the app is closed/i.test(row)), inBrowser.join(' | '));

  await PAGE.evaluate(() => localStorage.setItem('mock-shell', '1'));
  await again(PAGE);
  check('the page believes it is the desktop app', await PAGE.evaluate(() => window.PoorijaDesktop?.available === true && document.documentElement.classList.contains('desktop-runtime')));
  check('with a relay saved, nothing is asked on the lock screen', !(await question(PAGE)), await question(PAGE));
  await unlock(PAGE);
  check('nor once it is open', !(await question(PAGE)), await question(PAGE));
  check('and it connects by itself', await waitFor(PAGE, () => chatState.connected === true, { timeoutMs: 30000 }));
  await again(PAGE);
  await unlock(PAGE);
  check('nor the time after', !(await question(PAGE)), await question(PAGE));

  const inShell = await notificationsPage(PAGE);
  check('the desktop app does not offer notices while closed', inShell.length > 0 && !inShell.some((row) => /while the app is closed|subscription after/i.test(row)), inShell.join(' | '));

  /* A relay that has worked, out of reach for now. */
  await PAGE.route(/\/(chat-health|relay-identity|turn-config)(\?|$)/, (route) => route.abort());
  await again(PAGE);
  await unlock(PAGE, 9000);
  check('a relay that worked and does not answer for now asks nothing', !(await question(PAGE)), await question(PAGE));
  await PAGE.unroute(/\/(chat-health|relay-identity|turn-config)(\?|$)/);
  await again(PAGE);
  await unlock(PAGE);

  /* The relay is taken away: the field emptied, and the app closed. */
  await PAGE.evaluate(() => {
    const field = document.getElementById('chatServerUrl');
    field.value = '';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await PAGE.waitForTimeout(1500);
  const taken = await PAGE.evaluate(() => ({ url: chatState.profile.serverUrl, connected: chatState.connected }));
  check('emptying the address takes the relay away', taken.url === '' && taken.connected === false, JSON.stringify(taken));
  await again(PAGE);
  check('with the relay taken away, still nothing on the lock screen', !(await question(PAGE)), await question(PAGE));
  await unlock(PAGE, 1000);
  const removed = await waitFor(PAGE, () => /relay server\?/i.test(document.querySelector('.poorija-dialog-backdrop.is-open')?.textContent || ''), { timeoutMs: 45000 });
  check('once open, the question has come for it', removed, await question(PAGE));
  await answerLater(PAGE);
  await again(PAGE);
  await unlock(PAGE, 9000);
  check('answered "later", it is not asked again at the next start', !(await question(PAGE)), await question(PAGE));

  /* An address that is no relay. */
  await setRelay(PAGE, 'http://127.0.0.1:9');
  const invalid = await waitFor(PAGE, () => /relay server\?|does not answer as a relay/i.test(document.querySelector('.poorija-dialog-backdrop.is-open')?.textContent || ''), { timeoutMs: 45000 });
  check('an address that is no relay brings the question', invalid, await question(PAGE));
  await answerLater(PAGE);
  await setRelay(PAGE, 'http://127.0.0.1:9');
  await PAGE.waitForTimeout(12000);
  check('once for one address, not at every attempt', !(await question(PAGE)), await question(PAGE));

  await setRelay(PAGE, stacks.a.url);
  check('a good address connects, with nothing asked', await waitFor(PAGE, () => chatState.connected === true, { timeoutMs: 30000 }) && !(await question(PAGE)));
  /* WebKit reports a refused request to the usual local addresses, which the app
     tries when it has no relay, as an error of the page. */
  const errors = (PAGE.__errors || []).filter((text) => !/due to access control checks/.test(text));
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close();
  await stacks.stop();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
