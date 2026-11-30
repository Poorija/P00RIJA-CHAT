/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A wide window is used: the conversation and the calls column take the whole
 * room unless the person sets a share of it in Settings > Appearance, and that
 * choice stays. A phone is as before. On the About page every card starts and
 * ends on the same two lines.
 *
 *   node tests/e2e/_local-stack.mjs pagewidth
 */
import { openApp, browser, waitFor, PASS } from './_chat-harness.mjs';
import { startTwoStacks } from './_two-stacks.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300 });
const chat = (page) => page.evaluate(async () => {
  window.switchTab('chat'); setChatView('chats'); openSavedMessages();
  await new Promise((r) => setTimeout(r, 700));
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const thread = box('#content-chat .chat-thread');
  const panel = document.getElementById('chatMessages');
  const style = getComputedStyle(panel);
  const composer = box('#content-chat .chat-composer-bar');
  return { room: Math.round(thread.width), composer: Math.round(composer.width), messages: Math.round(panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
    centred: Math.abs((composer.left - thread.left) - (thread.right - composer.right)) <= 2 };
});
const calls = (page) => page.evaluate(async () => {
  window.switchTab('chat'); setChatView('calls');
  await new Promise((r) => setTimeout(r, 700));
  const thread = document.querySelector('#content-chat .chat-thread').getBoundingClientRect();
  const panel = document.querySelector('#content-chat .chat-calls-panel').getBoundingClientRect();
  return { room: Math.round(thread.width), column: Math.round(panel.width), centred: Math.abs((panel.left - thread.left) - (thread.right - panel.right)) <= 2 };
});
const appearance = (page) => page.evaluate(async () => {
  window.switchTab('settings');
  await new Promise((r) => setTimeout(r, 500));
  window.PoorijaSettingsPages.open('appearance');
  await new Promise((r) => setTimeout(r, 900));
  return [...document.querySelectorAll('[data-width-mode]')].filter((n) => n.getClientRects().length).map((n) => `${n.dataset.widthMode}=${n.getAttribute('aria-pressed')}`);
});
const press = (page, mode) => page.evaluate(async (value) => {
  [...document.querySelectorAll(`[data-width-mode="${value}"]`)].find((n) => n.getClientRects().length)?.click();
  await new Promise((r) => setTimeout(r, 500));
}, mode);
const slide = (page, which, value) => page.evaluate(async ({ id, to }) => {
  const range = [...document.querySelectorAll(`input[data-page-width="${id}"]`)].find((n) => n.getClientRects().length);
  if (!range) return false;
  range.value = String(to);
  range.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  return true;
}, { id: which, to: value });
const about = (page) => page.evaluate(async () => {
  window.switchTab('about');
  await new Promise((r) => setTimeout(r, 1500));
  const cards = ['#aboutCard > .flex-col:has(> a)', '#aboutDonate', '#aboutCard > .mt-12'].map((selector) => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.right)];
  });
  return { cards, window: innerWidth };
});
const level = (seen) => seen.cards.every(([l, r]) => Math.abs(l - seen.cards[0][0]) <= 1 && Math.abs(r - seen.cards[0][1]) <= 1);

const stacks = await startTwoStacks();
try {
  const PAGE = await openApp('WIDE', { origin: stacks.a.url, relay: stacks.a.url, context: { viewport: { width: 1920, height: 1080 } } });
  let seen = await chat(PAGE);
  check('by default the conversation takes the room', seen.composer >= seen.room - 40 && seen.messages >= seen.room - 70, JSON.stringify(seen));
  seen = await calls(PAGE);
  check('and so does the calls column', seen.column >= seen.room - 2, JSON.stringify(seen));

  const rows = await appearance(PAGE);
  check('Appearance offers both choices for both pages, automatic chosen', ['chat:auto=true', 'chat:manual=false', 'calls:auto=true', 'calls:manual=false'].every((row) => rows.includes(row)), rows.join(' '));
  await press(PAGE, 'chat:manual');
  const slid = await slide(PAGE, 'chat', 50);
  check('"by hand" brings a slider for the conversation', slid);
  const figure = await PAGE.evaluate(() => [...document.querySelectorAll('.msgr-slider-row .msgr-row-value')].filter((n) => n.getClientRects().length).map((n) => ({ text: n.textContent, cut: n.scrollWidth > n.clientWidth + 1 })));
  check('and each slider\'s figure is shown whole', figure.length >= 2 && figure.every((item) => /%$/.test(item.text) && !item.cut), JSON.stringify(figure));
  seen = await chat(PAGE);
  check('half the room is half the room, in the middle', Math.abs(seen.composer - seen.room / 2) <= 24 && Math.abs(seen.messages - seen.room / 2) <= 30 && seen.centred, JSON.stringify(seen));
  seen = await calls(PAGE);
  check('the calls column is its own choice: still the whole room', seen.column >= seen.room - 2, JSON.stringify(seen));
  await appearance(PAGE);
  await press(PAGE, 'calls:manual');
  await slide(PAGE, 'calls', 45);
  seen = await calls(PAGE);
  check('set by hand, the calls column is that share, in the middle', Math.abs(seen.column - seen.room * 0.45) <= 4 && seen.centred, JSON.stringify(seen));

  await PAGE.reload({ waitUntil: 'load' });
  await PAGE.waitForTimeout(2000);
  await PAGE.evaluate((pass) => { const field = document.getElementById('unlockPassword'); field.value = pass; field.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp(); }, PASS);
  await waitFor(PAGE, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 60000 });
  await PAGE.waitForTimeout(2000);
  seen = await chat(PAGE);
  check('the choice is kept for the next start', Math.abs(seen.composer - seen.room / 2) <= 24, JSON.stringify(seen));
  await appearance(PAGE);
  await press(PAGE, 'chat:auto');
  seen = await chat(PAGE);
  check('and "automatic" takes the room again', seen.composer >= seen.room - 40, JSON.stringify(seen));

  for (const language of ['fa', 'en']) {
    await PAGE.evaluate((value) => { if (window.PoorijaApp.state.language !== value) window.switchLanguage(); }, language);
    await PAGE.waitForTimeout(600);
    for (const size of [{ width: 1920, height: 1080 }, { width: 900, height: 800 }, { width: 390, height: 844 }]) {
      await PAGE.setViewportSize(size);
      const cards = await about(PAGE);
      check(`About, ${language}, ${size.width} wide: every card starts and ends on the same lines`, level(cards), JSON.stringify(cards));
    }
    await PAGE.setViewportSize({ width: 1920, height: 1080 });
  }

  await PAGE.setViewportSize({ width: 390, height: 844 });
  const narrow = await appearance(PAGE);
  await PAGE.evaluate(() => { window.PoorijaSettingsPages.refresh(); });
  await PAGE.waitForTimeout(500);
  const phoneRows = await PAGE.evaluate(() => [...document.querySelectorAll('[data-width-mode]')].filter((n) => n.getClientRects().length).length);
  check('a phone is not asked about widths', phoneRows === 0, `${narrow.join(' ')} -> ${phoneRows}`);
  seen = await chat(PAGE);
  check('and its conversation is as wide as the screen', seen.composer >= seen.room - 30, JSON.stringify(seen));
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
