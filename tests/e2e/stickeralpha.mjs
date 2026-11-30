/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A video sticker with a clear background. Safari plays the video without its
 * transparency, so there the app draws an animated picture made from the file
 * (js/chat/76-sticker-alpha.js): clear in the thread, in the picker, held up,
 * and in its still. A video without transparency stays a video, a broken file
 * breaks nothing, and other browsers play the video as it is.
 *
 *   node tests/e2e/_local-stack.mjs stickeralpha
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs stickeralpha
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openApp, browser, identity, importIdentity, waitFor, ENGINE } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const FIX = fileURLToPath(new URL('./fixtures', import.meta.url));
const CLEAR = fs.readFileSync(`${FIX}/clearsticker.webm`).toString('base64');
const SOLID = fs.readFileSync(`${FIX}/solidsticker.webm`).toString('base64');
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const open = (page, key) => page.evaluate((k) => { const peer = findPeerByAnyKey(k); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages(); }, key);
/* The alpha at a corner and at the middle of every sticker picture asked for. */
const look = (page, selector) => page.evaluate(async (sel) => {
  const out = [];
  for (const node of document.querySelectorAll(sel)) {
    if (node.tagName !== 'IMG') { out.push({ tag: node.tagName }); continue; }
    const probe = new Image();
    probe.src = node.getAttribute('src');
    await probe.decode().catch(() => {});
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d'); g.drawImage(probe, 0, 0, 64, 64);
    const bytes = new Uint8Array(await (await fetch(probe.src)).arrayBuffer());
    const text = Array.from(bytes.subarray(0, 200), (b) => String.fromCharCode(b)).join('');
    const at = text.indexOf('acTL');
    out.push({ tag: 'IMG', corner: g.getImageData(1, 1, 1, 1).data[3], middle: g.getImageData(32, 32, 1, 1).data[3], frames: at < 0 ? 0 : new DataView(bytes.buffer).getUint32(at + 4) });
  }
  return out;
}, selector);
const clearAnimated = (item) => item.tag === 'IMG' && item.corner === 0 && item.middle === 255 && item.frames === 10;

try {
  const mobile = { viewport: { width: 390, height: 844 }, hasTouch: true, ...(ENGINE === 'webkit' ? {} : { isMobile: true }) };
  const A = await openApp('ARIA', { context: mobile });
  const B = await openApp('BARAN', { context: mobile });
  const needed = await B.evaluate(() => videoAlphaNeeded());
  check(ENGINE === 'webkit' ? 'in Safari’s engine the picture is needed' : 'elsewhere the video is played as it is', needed === (ENGINE === 'webkit'), String(needed));
  const cards = { ARIA: await identity(A), BARAN: await identity(B) };
  await importIdentity(A, cards.BARAN);
  await importIdentity(B, cards.ARIA);
  await open(A, fp(cards.BARAN)); await open(B, fp(cards.ARIA));
  await A.waitForTimeout(1500);
  await A.evaluate(async ({ clear, solid }) => {
    const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    await importStickerFiles([new File([bytes(clear)], 'clear.webm', { type: 'video/webm' }), new File([bytes(solid)], 'solid.webm', { type: 'video/webm' })]);
    for (const record of chatState.stickerPacks.flatMap((p) => p.stickers)) {
      await sendStickerRecord(record);
      await new Promise((r) => setTimeout(r, 700));
    }
  }, { clear: CLEAR, solid: SOLID });
  await waitFor(B, () => (chatState.history[chatState.activeConversationId] || []).filter((e) => e.type === 'sticker' && e.downloadUrl).length >= 2, { timeoutMs: 60000 });
  await B.waitForTimeout(4000);

  const thread = await look(B, '#chatMessages .chat-sticker-bubble .chat-sticker-media');
  if (ENGINE === 'webkit') {
    check('in the thread a clear sticker is a picture with a clear background that moves, all its frames', thread.length === 2 && clearAnimated(thread[0]), JSON.stringify(thread));
    check('and one without transparency stays a video, shown', thread[1]?.tag === 'VIDEO' && await B.evaluate(() => document.querySelectorAll('#chatMessages video.chat-sticker-media')[0]?.style.visibility === ''), JSON.stringify(thread));
    await B.evaluate(() => { appendHistory(chatState.activeConversationId, { id: 'after-text', direction: 'in', type: 'text', text: 'one more', createdAt: new Date().toISOString() }); });
    await B.waitForTimeout(800);
    await B.evaluate(() => { chatState.activeConversationId = ''; renderActivePeer(); });
    await open(B, fp(cards.ARIA));
    await B.waitForTimeout(1200);
    const again = await look(B, '#chatMessages .chat-sticker-bubble .chat-sticker-media');
    check('drawn again, and opened again, it is still the clear picture', clearAnimated(again[0]) && again[1]?.tag === 'VIDEO', JSON.stringify(again));
    await B.evaluate(() => document.querySelector('#chatMessages .chat-sticker-bubble .chat-sticker-media').closest('.chat-message-bubble').click());
    await B.waitForTimeout(900);
    const held = await look(B, '.sticker-focus-media');
    check('held up, it is clear and moving too', held.length === 1 && clearAnimated(held[0]), JSON.stringify(held));
    await B.keyboard.press('Escape');

    const record = await A.evaluate(async () => {
      const item = chatState.stickerPacks.flatMap((p) => p.stickers).find((r) => r.name === 'clear.webm');
      const probe = new Image(); probe.src = URL.createObjectURL(item.thumb); await probe.decode();
      const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d'); g.drawImage(probe, 0, 0, 64, 64);
      return { boxed: stickerNeedsUpkeep(item), corner: g.getImageData(1, 1, 1, 1).data[3], middle: g.getImageData(32, 32, 1, 1).data[3] };
    });
    check('its still has a clear background', record.corner === 0 && record.middle === 255 && record.boxed === false, JSON.stringify(record));
    const old = await A.evaluate(async () => {
      const item = chatState.stickerPacks.flatMap((p) => p.stickers).find((r) => r.name === 'clear.webm');
      const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 64, 64);
      item.thumb = await new Promise((r) => c.toBlob(r, 'image/png'));
      delete item.clearStill;
      const wanted = stickerNeedsUpkeep(item);
      await upkeepStickerRecord(item);
      const probe = new Image(); probe.src = URL.createObjectURL(item.thumb); await probe.decode();
      g.clearRect(0, 0, 64, 64); g.drawImage(probe, 0, 0, 64, 64);
      return { wanted, corner: g.getImageData(1, 1, 1, 1).data[3] };
    });
    check('a boxed still kept from before is made again', old.wanted === true && old.corner === 0, JSON.stringify(old));
    await A.evaluate(() => { chatState.stickerActivePackId = chatState.stickerPacks[0].id; setStickerPanelVisible(true, { shelf: 'stickers' }); renderStickerPanel(); });
    await A.waitForTimeout(3000);
    const grid = await look(A, '#chatStickerGrid img[data-alpha-picture]');
    check('and in the picker the moving one is clear, made smaller with every second frame', grid.length >= 1 && grid[0].corner === 0 && grid[0].middle === 255 && grid[0].frames === 5, JSON.stringify(grid));
  } else {
    check('both stay videos', thread.length === 2 && thread.every((item) => item.tag === 'VIDEO'), JSON.stringify(thread));
  }

  /* What arrives is somebody else's file. */
  const rough = await B.evaluate(async (clear) => {
    const good = Uint8Array.from(atob(clear), (c) => c.charCodeAt(0));
    const started = performance.now();
    let threw = '';
    let read = 0;
    const tries = [new Uint8Array(0), new Uint8Array(100), good.slice(0, 80), good.slice(0, Math.floor(good.length / 2))];
    for (let n = 0; n < 400; n += 1) {
      const copy = good.slice();
      for (let k = 0; k < 1 + (n % 12); k += 1) copy[(n * 131 + k * 977) % copy.length] = (n * 37 + k * 11) & 255;
      tries.push(copy);
    }
    tries.push(new Uint8Array(2000).fill(0xff), new Uint8Array(2000).fill(0x1a));
    /* A group of blocks inside a group of blocks, and elements nested far down. */
    const nest = (id, depth) => { let inner = [0xfb, 0x81, 0x00]; for (let n = 0; n < depth; n += 1) inner = [...id, 0x01, 0, 0, 0, 0, 0, (inner.length >> 8) & 255, inner.length & 255, ...inner]; return new Uint8Array([...inner, ...new Array(80).fill(0)]); };
    tries.push(nest([0xa0], 2), nest([0xa0], 40), nest([0xae], 3000));
    let seed = 7;
    for (let n = 0; n < 3000; n += 1) {
      const copy = good.slice();
      for (let k = 0; k < 1 + (n % 20); k += 1) { seed = (seed * 48271) % 2147483647; copy[seed % copy.length] = (seed >> 7) & 255; }
      tries.push(copy);
    }
    for (const bytes of tries) {
      try { const got = readWebmAlpha(bytes.buffer); if (got) read += 1; } catch (error) { threw = error.message; }
    }
    const url = URL.createObjectURL(new Blob([good.slice(0, Math.floor(good.length / 2))], { type: 'video/webm' }));
    const made = await prepareAlphaPicture(url);
    return { threw, read, tried: tries.length, ms: Math.round(performance.now() - started), made: typeof made };
  }, CLEAR);
  check('a cut or garbled file never throws or hangs the reader', rough.threw === '' && rough.ms < 30000 && rough.made === 'string', JSON.stringify(rough));
  check('no page errors', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].join(' | '));

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
