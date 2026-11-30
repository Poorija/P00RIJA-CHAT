/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The screen guard's page half, in a browser (the native halves are the
 * platform's own switches and are compiled, not driven, here).
 *
 *   - off by default, and nothing is covered;
 *   - on: the app covers itself when it loses focus or is hidden, and
 *     uncovers when it is used again;
 *   - in a browser it says plainly that a screenshot cannot be stopped;
 *   - the choice survives a reload and covers the lock screen too.
 */
import { openApp, browser, waitFor } from './_chat-harness.mjs';
import { startTwoStacks } from './_two-stacks.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks();
const covered = (page) => page.evaluate(() => document.documentElement.classList.contains('screen-shield'));

const stacks = await startTwoStacks();
try {
  const PAGE = await openApp('GUARD', { origin: stacks.a.url, relay: stacks.a.url });
  check('the switch is in Settings', await PAGE.evaluate(() => Boolean(document.getElementById('screenGuardToggle'))));
  await PAGE.evaluate(() => window.dispatchEvent(new Event('blur')));
  check('off by default: losing focus covers nothing', (await covered(PAGE)) === false);

  await PAGE.evaluate(() => {
    const toggle = document.getElementById('screenGuardToggle');
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitFor(PAGE, () => window.PoorijaScreenGuard?.enabled() === true, { timeoutMs: 5000 });
  await PAGE.evaluate(() => window.dispatchEvent(new Event('blur')));
  check('on: losing focus covers the app', (await covered(PAGE)) === true);
  await PAGE.evaluate(() => window.dispatchEvent(new Event('focus')));
  check('and coming back uncovers it', (await covered(PAGE)) === false);
  const status = await PAGE.evaluate(() => document.getElementById('screenGuardStatus')?.textContent || '');
  check('in a browser it says a screenshot cannot be stopped there', /cannot be stopped/.test(status), status);
  /* The class alone covers nothing: the cover has to be drawn, solid, over the
     whole window, whatever else styles the page. */
  const drawn = () => PAGE.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    const found = [document.documentElement, document.body].map((node) => {
      const style = getComputedStyle(node, '::after');
      return { on: node.tagName, display: style.display, content: style.content, position: style.position, z: Number(style.zIndex), width: parseFloat(style.width), height: parseFloat(style.height), back: style.backgroundColor };
    });
    const cover = found.find((f) => f.z > 1000000 && f.display !== 'none' && f.content !== 'none' && f.position === 'fixed'
      && f.width >= innerWidth - 1 && f.height >= innerHeight - 1 && /^rgb\(/.test(f.back));
    window.dispatchEvent(new Event('focus'));
    return { ok: Boolean(cover), width: innerWidth, found };
  });
  for (const [where, size] of [['a wide window', { width: 1360, height: 900 }], ['a phone', { width: 390, height: 844 }]]) {
    await PAGE.setViewportSize(size);
    for (const view of ['the list', 'an open conversation', 'settings']) {
      await PAGE.evaluate(async (name) => {
        if (name === 'settings') window.switchTab('settings');
        else {
          window.switchTab('chat'); setChatView('chats');
          if (name === 'an open conversation') openSavedMessages();
          else { chatState.activeConversationId = ''; renderActivePeer(); }
        }
        await new Promise((r) => setTimeout(r, 500));
      }, view);
      const seen = await drawn();
      check(`the cover is drawn over everything: ${where}, ${view}`, seen.ok, JSON.stringify(seen));
    }
  }
  await PAGE.setViewportSize({ width: 1360, height: 900 });
  const hidden = await PAGE.evaluate(() => {
    const style = getComputedStyle(document.documentElement, '::after');
    return style.content === 'none' || style.display === 'none';
  });
  check('and is gone once the app is looked at again', hidden);

  await PAGE.reload({ waitUntil: 'load' });
  await PAGE.waitForTimeout(1500);
  const afterReload = await PAGE.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    return { remembered: window.PoorijaScreenGuard?.enabled(), locked: window.PoorijaApp?.state?.isLocked, covered: document.documentElement.classList.contains('screen-shield') };
  });
  check('the choice survives a reload, and covers the lock screen too', afterReload.remembered === true && afterReload.covered === true, JSON.stringify(afterReload));

  check('no page errors', !(PAGE.__errors || []).length, (PAGE.__errors || []).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close();
  await stacks.stop();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
