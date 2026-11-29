/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The app's mark locks it: on a phone from the top of Chats, Calls and Groups
 * (at the right in Persian, at the left in English), never on Settings or
 * Local; on a tablet and a desktop from the side column.
 *
 *   node tests/e2e/_local-stack.mjs logolock
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs logolock
 */
import { openApp, browser, waitFor, ENGINE, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const logo = (page) => page.evaluate(() => {
  const node = document.getElementById('msgrLockLogo');
  const r = node.getBoundingClientRect();
  const shown = Boolean(r.width) && getComputedStyle(node).visibility !== 'hidden';
  const hit = shown && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  return { shown, hit, left: Math.round(r.left), right: Math.round(innerWidth - r.right), top: Math.round(r.top), label: node.getAttribute('aria-label') };
});
const locked = (page) => page.evaluate(() => window.PoorijaApp.state.isLocked === true && Boolean(document.getElementById('unlockPassword')?.getClientRects().length));
const unlock = async (page) => {
  await page.evaluate((p) => { const el = document.getElementById('unlockPassword'); el.value = p; el.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp(); }, PASS);
  await waitFor(page, () => window.PoorijaApp.state.isLocked === false, { timeoutMs: 60000 });
  await page.waitForTimeout(900);
};
const go = async (page, what) => {
  await page.evaluate((name) => document.querySelector(`#mobileTabBar [data-msgr-tab="${name}"]`)?.click(), what);
  await page.waitForTimeout(700);
};
const language = async (page, value) => {
  await page.evaluate((v) => { if (window.PoorijaApp.state.language !== v) window.switchLanguage(); }, value);
  await page.waitForTimeout(700);
};

try {
  const A = await openApp('ARIA', { context: { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) } });
  await A.evaluate(() => document.getElementById('mobileInstallGate')?.classList.add('hidden'));
  for (const lang of ['en', 'fa']) {
    await language(A, lang);
    for (const view of ['chats', 'calls', 'groups']) {
      await go(A, view);
      const s = await logo(A);
      const side = lang === 'fa' ? s.right <= 32 && s.left > 200 : s.left <= 32 && s.right > 200;
      check(`${lang} phone, ${view}: the mark is at the top ${lang === 'fa' ? 'right' : 'left'}`, s.shown && s.hit && side && s.top < 120, JSON.stringify(s));
      await A.click('#msgrLockLogo');
      await A.waitForTimeout(700);
      check(`${lang} phone, ${view}: a tap locks the app`, await locked(A));
      await unlock(A);
    }
    await go(A, 'settings');
    let s = await logo(A);
    check(`${lang} phone, settings: no mark there`, !s.shown, JSON.stringify(s));
    await A.evaluate(() => window.switchTab('locallink'));
    await A.waitForTimeout(700);
    s = await logo(A);
    check(`${lang} phone, local: no mark there`, !s.shown && await A.evaluate(() => window.PoorijaApp.state.activeTab === 'locallink'), JSON.stringify(s));
  }

  for (const [name, width] of [['tablet', 820], ['desktop', 1280]]) {
    const page = await openApp(`WIDE-${name}`, { context: { viewport: { width, height: 800 } } });
    await page.waitForTimeout(800);
    const rail = await page.evaluate(() => { const node = document.getElementById('msgrDesktopBrand'); const r = node?.getBoundingClientRect(); return { shown: Boolean(r?.width), button: node?.tagName, label: node?.getAttribute('aria-label'), top: Boolean(document.getElementById('msgrLockLogo')?.getClientRects().length) }; });
    check(`${name}: the side column's mark is a button, and there is only that one`, rail.shown && rail.button === 'BUTTON' && !rail.top && rail.label, JSON.stringify(rail));
    await page.click('#msgrDesktopBrand');
    await page.waitForTimeout(700);
    check(`${name}: a click on it locks the app`, await locked(page));
    await unlock(page);
    check(`${name}: and it opens again`, await page.evaluate(() => window.PoorijaApp.state.isLocked === false));
    check(`${name}: no page errors`, page.__errors.length === 0, page.__errors.join(' | '));
  }
  check('no page errors on the phone', A.__errors.length === 0, A.__errors.join(' | '));

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
