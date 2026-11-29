/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Many sticker packs: every one is reachable in the picker and in the pack
 * manager, on a phone and on a desktop.
 *
 *   node tests/e2e/_local-stack.mjs stickerpacks
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs stickerpacks
 */
import { openApp, browser, ENGINE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const PACKS = 24;

async function seed(page) {
  await page.evaluate(async (count) => {
    const png = await new Promise((resolve) => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
      const paint = canvas.getContext('2d'); paint.fillStyle = '#d33'; paint.fillRect(0, 0, 64, 64);
      canvas.toBlob(resolve, 'image/png');
    });
    for (let i = 0; i < count; i += 1) {
      const id = `pack-n${String(i).padStart(2, '0')}`;
      await stickerDbPutPack({ id, title: `Pack ${i + 1}`, author: '', source: 'import', createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), stickers: [{ id: `${id}-s0`, name: 's0.png', mime: 'image/png', kind: 'image', emoji: '', blob: png }] });
    }
    await loadStickerPacks();
    openSavedMessages();
    await new Promise((r) => setTimeout(r, 300));
    setStickerPanelVisible(true, { shelf: 'stickers' });
    renderStickerPanel();
  }, PACKS);
  await page.waitForTimeout(800);
}

const tabState = (page) => page.evaluate(() => {
  const tabs = document.getElementById('chatStickerTabs');
  const box = tabs.getBoundingClientRect();
  const all = [...tabs.querySelectorAll('[data-chat-sticker-pack]:not([data-chat-sticker-virtual])')];
  const style = getComputedStyle(tabs);
  return { packs: all.length, inView: all.filter((n) => { const r = n.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }).length, overflowX: style.overflowX, scrollable: tabs.scrollWidth - tabs.clientWidth, width: Math.round(box.width), touch: style.touchAction };
});

/* Whether the last row of the manager can be brought into view and pressed. */
const managerState = (page) => page.evaluate(async () => {
  openPackManager();
  await new Promise((r) => setTimeout(r, 500));
  const rows = [...document.querySelectorAll('.packman-row')];
  const last = rows[rows.length - 1];
  const list = document.querySelector('.packman-list');
  const body = document.querySelector('.packman-body');
  last.scrollIntoView({ block: 'center' });
  await new Promise((r) => setTimeout(r, 200));
  const r = last.querySelector('.packman-name').getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  /* scrollIntoView moves a clipped box too, which a finger cannot. */
  const clipped = list.scrollHeight - list.clientHeight;
  const out = { rows: rows.length, clipped, bodyScroll: body.scrollHeight - body.clientHeight, lastReachable: Boolean(hit && last.contains(hit)) };
  closePackManager();
  return out;
});

/* Everything about a pack, done from the manager with real presses. */
async function managementChecks(page, name) {
  await page.evaluate(async () => {
    const png = await new Promise((resolve) => { const c = document.createElement('canvas'); c.width = 32; c.height = 32; c.getContext('2d').fillRect(0, 0, 32, 32); c.toBlob(resolve, 'image/png'); });
    const pack = chatState.stickerPacks.find((item) => item.id === 'pack-n00');
    pack.stickers = [0, 1, 2, 3].map((i) => ({ id: `m${i}`, name: `m${i}.png`, mime: 'image/png', kind: 'image', emoji: '', blob: png }));
    await stickerDbPutPack(pack);
    window.__saved = [];
    window.chatDownloadBlob = (blob, fileName) => window.__saved.push({ fileName, size: blob.size });
    openPackManager();
  });
  await page.waitForTimeout(400);
  const press = async (selector) => { await page.locator(selector).first().click({ timeout: 5000 }); await page.waitForTimeout(350); };
  const answer = async (pattern) => {
    await page.locator('[role="dialog"] button, [role="alertdialog"] button').filter({ hasText: pattern }).last().click({ timeout: 5000 });
    await page.waitForTimeout(500);
  };
  const ids = (packId) => page.evaluate((id) => (chatState.stickerPacks.find((p) => p.id === id)?.stickers || []).map((r) => r.id), packId);

  await press('.packman-row [data-packpage-open="pack-n00"]');
  const opened = await page.evaluate(() => ({ cells: document.querySelectorAll('.packpage [data-page-cell]').length, idle: document.querySelector('.packpage [data-packpage-do="delete"]')?.disabled, fits: (() => { const r = document.querySelector('.packpage .packpage-foot')?.getBoundingClientRect(); return Boolean(r) && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1; })() }));
  check(`${name}: a pack opens its own page with its stickers and actions`, opened.cells === 4 && opened.idle === true && opened.fits, JSON.stringify(opened));

  await press('.packpage [data-page-cell="m1"]');
  await press('.packpage [data-packpage-do="cover"]');
  check(`${name}: the cover can be chosen there`, await page.evaluate(() => chatState.stickerPacks.find((p) => p.id === 'pack-n00').coverId === 'm1'));

  await press('.packpage [data-page-cell="m2"]');
  await press('.packpage [data-packpage-do="favourite"]');
  check(`${name}: a favourite is marked there`, await page.evaluate(() => stickerIsFavourite('pack-n00', 'm2')));

  await press('.packpage [data-page-cell="m3"]');
  await press('.packpage [data-packpage-do="delete"]');
  await answer(/حذف|Delete/);
  check(`${name}: a sticker is deleted there`, JSON.stringify(await ids('pack-n00')) === '["m0","m1","m2"]', JSON.stringify(await ids('pack-n00')));

  await press('.packpage [data-page-cell="m0"]');
  await press('.packpage [data-packpage-do="move"]');
  await answer(/^\s*Pack 2 \(/);
  check(`${name}: and moved to another pack`, JSON.stringify(await ids('pack-n00')) === '["m1","m2"]' && (await ids('pack-n01')).includes('m0'), JSON.stringify([await ids('pack-n00'), await ids('pack-n01')]));

  await press('.packpage [data-packpage-do="all"]');
  check(`${name}: select all picks the whole pack`, await page.evaluate(() => document.querySelectorAll('.packpage [data-page-cell].is-picked').length === 2));
  await press('.packpage [data-packpage-do="make"]');
  await page.locator('input[class*="poorija-dialog"]:visible').first().fill('Made here');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check(`${name}: a new pack is made from them`, await page.evaluate(() => chatState.stickerPacks.some((p) => p.title === 'Made here' && p.stickers.length === 2)));

  await press('.packpage [data-packpage-do="export-pack"]');
  check(`${name}: the pack is saved as a file`, await page.evaluate(() => window.__saved.some((f) => /\.wastickers$/.test(f.fileName) && f.size > 100)), JSON.stringify(await page.evaluate(() => window.__saved)));

  await press('.packpage [data-packpage-do="delete-pack"]');
  await answer(/حذف|Delete/);
  check(`${name}: the pack is deleted and its page closes`, await page.evaluate(() => !chatState.stickerPacks.some((p) => p.id === 'pack-n00') && !document.querySelector('.packpage') && document.querySelectorAll('.packman-row').length > 0));

  await press('.packman-actions [data-packpage-import]');
  const asked = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => /تلگرام|Telegram/.test(d.textContent) && !d.classList.contains('packman-card')));
  check(`${name}: importing starts from the manager`, asked);
  await answer(/انصراف|Cancel/);

  await press('.packman-actions [data-packpage-open="__gifs__"]');
  await page.locator('#chatGifInput').setInputFiles({ name: 'a.gif', mimeType: 'image/gif', buffer: Buffer.from('R0lGODlhCAAIAPABAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQEFAAAACwAAAAACAAIAAACB4SPqcvtD1wAIfkEBBQAAAAsAAAAAAgACAAAAgeEj6nL7Q9cADs=', 'base64') });
  await page.waitForTimeout(1200);
  check(`${name}: GIFs are imported into their page`, await page.evaluate(() => document.querySelectorAll('.packpage [data-page-cell]').length === 1));
  await press('.packpage [data-page-cell]');
  await press('.packpage [data-packpage-do="gif-delete"]');
  await answer(/حذف|Delete/);
  check(`${name}: and deleted`, await page.evaluate(() => gifLibraryRecords().length === 0 && document.querySelectorAll('.packpage [data-page-cell]').length === 0));
  await press('.packpage [data-packpage-do="back"]');
  await page.evaluate(() => closePackManager());
  check(`${name}: nothing stays picked afterwards`, await page.evaluate(() => !stickerSelectionActive() && !gifPickActive()));
}

try {
  for (const [name, context] of [['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) }], ['desktop', { viewport: { width: 1280, height: 800 } }]]) {
    const page = await openApp(`PACKS-${name}`, { context });
    await seed(page);
    const tabs = await tabState(page);
    check(`${name}: every pack has its tab`, tabs.packs === PACKS, JSON.stringify(tabs));
    const manager = await managerState(page);
    check(`${name}: the manager lists every pack and none is cut off`, manager.rows === PACKS && manager.clipped <= 1 && manager.lastReachable, JSON.stringify(manager));

    if (name === 'desktop') {
      const box = await page.locator('#chatStickerTabs').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 20; i += 1) await page.mouse.wheel(0, 300);
      await page.waitForTimeout(600);
      const moved = await page.evaluate(() => { const t = document.getElementById('chatStickerTabs'); return { left: Math.abs(Math.round(t.scrollLeft)), max: t.scrollWidth - t.clientWidth }; });
      check('desktop: an ordinary mouse wheel reaches the last pack tab', moved.max <= 1 || moved.left >= moved.max - 2, JSON.stringify(moved));
    }

    const all = await page.evaluate(async () => {
      const button = document.querySelector('#chatStickerTabs [data-chat-sticker-all]');
      if (!button) return { button: false };
      button.click();
      await new Promise((r) => setTimeout(r, 400));
      const cells = [...document.querySelectorAll('#chatStickerGrid [data-chat-sticker-open]')];
      cells[cells.length - 1]?.scrollIntoView({ block: 'center' });
      cells[cells.length - 1]?.click();
      await new Promise((r) => setTimeout(r, 400));
      return { button: true, cells: cells.length, active: chatState.stickerActivePackId };
    });
    check(`${name}: one button shows all the packs, and any can be opened from it`, all.button && all.cells === PACKS && all.active === `pack-n${PACKS - 1}`, JSON.stringify(all));
    await managementChecks(page, name);
    check(`${name}: no page errors`, page.__errors.length === 0, page.__errors.join(' | '));
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
