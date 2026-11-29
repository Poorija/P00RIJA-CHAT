/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Biometric setup in Safari on a Mac, which refuses a second WebAuthn ceremony
 * the page starts by itself: setup still succeeds and the app unlocks with it;
 * key material given at creation is used without a second ceremony; and a
 * refused creation leaves the next click to try another shape. The browser's
 * authenticator is stood in for (no engine here has one that behaves so).
 *
 *   node tests/e2e/_local-stack.mjs passkeysafari
 */
import { openApp, browser, waitFor } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15';
const fakeAuthenticator = () => {
  Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.', configurable: true });
  window.__ceremonies = [];
  window.__mode = 'refuse-second';
  const id = new Uint8Array(16).fill(7);
  PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => true;
  navigator.credentials.create = async (options) => {
    window.__ceremonies.push(['create', Object.keys(options.publicKey.extensions || {}).join('+'), options.publicKey.authenticatorSelection?.authenticatorAttachment || '']);
    if (window.__mode === 'create-fails') throw new DOMException('refused', 'NotAllowedError');
    const results = window.__mode === 'prf-at-creation' ? { prf: { enabled: true, results: { first: new Uint8Array(32).fill(3).buffer } } } : { prf: { enabled: true } };
    return { rawId: id.buffer, response: { getTransports: () => ['internal'] }, getClientExtensionResults: () => results };
  };
  navigator.credentials.get = async (options) => {
    const prf = Boolean(options.publicKey.extensions?.prf);
    window.__ceremonies.push(['get', prf ? 'prf' : 'presence', '']);
    if (window.__mode === 'refuse-second') throw new DOMException('The request is not allowed by the user agent', 'NotAllowedError');
    return { rawId: id.buffer, getClientExtensionResults: () => (prf ? { prf: { results: { first: new Uint8Array(32).fill(3).buffer } } } : {}) };
  };
};
try {
  const page = await openApp('ARIA', { context: { userAgent: SAFARI }, init: fakeAuthenticator });
  const record = () => page.evaluate(() => getPasskeyRecord());
  const click = async (mode) => { await page.evaluate((m) => { window.__mode = m; window.__ceremonies = []; return togglePasskeyQuickUnlock(); }, mode); await page.waitForTimeout(600); return page.evaluate(() => window.__ceremonies); };
  const unlockAgain = async () => {
    await page.evaluate(() => lockApp?.());
    await waitFor(page, () => window.PoorijaApp.state.isLocked === true, { timeoutMs: 15000 });
    await page.evaluate(() => { window.__mode = 'answers'; return unlockWithPasskey(); });
    return waitFor(page, () => window.PoorijaApp.state.isLocked === false, { timeoutMs: 30000 });
  };
  await page.evaluate(() => refreshPasskeyCapabilities());

  let seen = await click('create-fails');
  check('a refused creation sets nothing up, one ceremony for the click', (await record()) === null && seen.length === 1, JSON.stringify(seen));
  const first = seen[0];
  seen = await click('refuse-second');
  check('the next click tries another shape', seen[0] && JSON.stringify(seen[0]) !== JSON.stringify(first), JSON.stringify(seen));
  let made = await record();
  check('with the second ceremony refused, setup still succeeds', Boolean(made) && made.strategy === 'presence', JSON.stringify([made?.strategy, seen]));
  check('and the app unlocks with it', await unlockAgain(), '');
  await page.evaluate(() => togglePasskeyQuickUnlock());
  await page.waitForTimeout(500);
  check('it can be removed again', (await record()) === null);
  await page.evaluate(() => { PoorijaApp.state.passkeyShapeIndex = 0; });
  seen = await click('prf-at-creation');
  made = await record();
  check('key material given at creation is used, with no second ceremony', made?.strategy === 'prf' && seen.length === 1, JSON.stringify([made?.strategy, seen]));
  check('and the app unlocks with it', await unlockAgain(), '');
  check('no page errors', page.__errors.length === 0, page.__errors.join(' | '));
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
