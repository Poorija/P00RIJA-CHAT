/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Each sticker kept once (js/chat/77-sticker-library.js).
 *
 * The same sticker sent three times is three messages and one stored copy, on the sender and on the receiver; the
 * second and third sends carry only the sticker's name, and the receiver finds it in its own library; a receiver that
 * has lost it asks for the bytes and gets them; every bubble shows it, also after a reload; a sticker from an installed
 * pack is not copied at all; and the copies stickers made before this are folded into one.
 *
 *   node tests/e2e/_local-stack.mjs stickeronce
 */
import { openApp, browser, identity, importIdentity, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 500 });
const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
const open = (page, key) => page.evaluate((k) => { const peer = findPeerByAnyKey(k); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages(); }, key);
const reload = async (page) => {
  await page.reload({ waitUntil: 'load' });
  await waitFor(page, () => Boolean(document.getElementById('unlockPassword')) && typeof window.unlockApp === 'function', { timeoutMs: 60000 });
  await page.waitForTimeout(1200);
  await page.evaluate((p) => { const el = document.getElementById('unlockPassword'); el.value = p; window.unlockApp(); }, PASS);
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && chatState.peers.length > 0, { timeoutMs: 60000 });
  await page.waitForTimeout(1500);
};
/* The vault's rows for this conversation's sticker messages, and the library's. */
const storage = (page) => page.evaluate(async () => {
  const ids = await mediaVaultIds();
  const list = chatState.history[chatState.activeConversationId] || [];
  const stickers = list.filter((entry) => entry.type === 'sticker');
  return {
    messages: stickers.length,
    perMessage: stickers.filter((entry) => ids.has(entry.id)).length,
    library: [...ids].filter((id) => String(id).startsWith('stk_')).length,
    hashes: [...new Set(stickers.map((entry) => entry.stickerHash || ''))],
  };
});
const sendSticker = (page, colour) => page.evaluate(async (fill) => {
  const blob = await new Promise((resolve) => { const c = document.createElement('canvas'); c.width = 200; c.height = 200; const g = c.getContext('2d'); g.fillStyle = fill; g.beginPath(); g.arc(100, 100, 80, 0, 7); g.fill(); c.toBlob(resolve, 'image/png'); });
  window.__sentStarts = window.__sentStarts || [];
  await sendEncryptedBlob(new File([blob], 'face.png', { type: 'image/png' }), 'sticker', 0, { stickerKind: 'image', stickerEmoji: '' });
}, colour);
const shown = (page) => page.evaluate(async () => {
  await new Promise((resolve) => setTimeout(resolve, 400));
  const bubbles = [...document.querySelectorAll('#chatMessages .chat-sticker-bubble img, #chatMessages .chat-sticker-bubble video, #chatMessages .chat-sticker-bubble canvas')];
  const loaded = bubbles.filter((node) => node.tagName !== 'IMG' || (node.complete && node.naturalWidth > 0)).length;
  return { bubbles: bubbles.length, loaded };
});

try {
  const A = await openApp('ARIA');
  const B = await openApp('BARAN');
  const cards = { A: await identity(A), B: await identity(B) };
  await importIdentity(A, cards.B);
  await importIdentity(B, cards.A);
  await open(A, fp(cards.B)); await open(B, fp(cards.A));
  check('both builds say they read stickers sent by name', await A.evaluate(() => LOCAL_CAPS.includes('stk1')));
  /* Count what B receives: starts, and how many of them came without bytes. */
  await B.evaluate(() => {
    window.__byRefStarts = 0;
    window.__chunks = 0;
    const original = window.completeIncomingFile;
    window.__completes = 0;
    window.completeIncomingFile = async (...args) => { window.__completes += 1; return original(...args); };
  });

  console.log('\n===== the same sticker, three times =====');
  for (let i = 0; i < 3; i += 1) {
    await sendSticker(A, '#e11d48');
    await A.waitForTimeout(1500);
  }
  const arrived = await waitFor(B, () => (chatState.history[chatState.activeConversationId] || []).filter((e) => e.type === 'sticker').length >= 3, { timeoutMs: 60000 });
  check('three sticker messages arrive', arrived);
  await A.waitForTimeout(2000);
  const onA = await storage(A);
  const onB = await storage(B);
  check('the sender keeps one copy for three messages', onA.messages === 3 && onA.perMessage === 0 && onA.library === 1 && onA.hashes.length === 1 && /^[0-9a-f]{64}$/.test(onA.hashes[0]), JSON.stringify(onA));
  check('so does the receiver', onB.messages === 3 && onB.perMessage === 0 && onB.library === 1 && onB.hashes[0] === onA.hashes[0], JSON.stringify(onB));
  const known = await A.evaluate((key) => stickerKnownBy(findPeerByAnyKey(key), (chatState.history[chatState.activeConversationId] || []).find((e) => e.type === 'sticker').stickerHash), fp(cards.B));
  check('the sender knows the contact has it, so later sends go by name', known === true);
  await B.evaluate(() => renderMessages());
  const seenB = await shown(B);
  check('every bubble shows it', seenB.bubbles >= 3 && seenB.loaded === seenB.bubbles, JSON.stringify(seenB));

  console.log('\n===== a receiver that lost it asks for it =====');
  await B.evaluate(async () => {
    const ids = await mediaVaultIds();
    for (const id of ids) if (String(id).startsWith('stk_')) await dropMessageMedia(id);
    stickerLibraryHas.clear();
    stickerUrlByHash.clear();
  });
  await sendSticker(A, '#e11d48');
  const refilled = await waitFor(B, () => (chatState.history[chatState.activeConversationId] || []).filter((e) => e.type === 'sticker').length >= 4, { timeoutMs: 60000 });
  await B.waitForTimeout(1500);
  const afterLoss = await storage(B);
  check('the sticker sent by name to a device that lost it still arrives, and is kept once again', refilled && afterLoss.library === 1, JSON.stringify(afterLoss));

  console.log('\n===== after a reload =====');
  await reload(B);
  await open(B, fp(cards.A));
  await B.waitForTimeout(2500);
  const afterReload = await shown(B);
  check('every bubble shows it after a reload, from the one copy', afterReload.bubbles >= 4 && afterReload.loaded === afterReload.bubbles, JSON.stringify(afterReload));

  console.log('\n===== a sticker from an installed pack is not copied =====');
  const packed = await A.evaluate(async () => {
    const blob = await new Promise((resolve) => { const c = document.createElement('canvas'); c.width = 200; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#16a34a'; g.fillRect(40, 40, 120, 120); c.toBlob(resolve, 'image/png'); });
    const record = { id: makeStickerId(), name: 'square.png', mime: 'image/png', kind: 'image', emoji: '', blob };
    const pack = { id: makeStickerId(), title: 'Probe pack', author: '', source: 'custom', createdAt: new Date().toISOString(), stickers: [record] };
    await stickerDbPutPack(pack);
    chatState.stickerPacks = [...(chatState.stickerPacks || []), pack];
    await ensurePackStickerHashes();
    const before = [...(await mediaVaultIds())].filter((id) => String(id).startsWith('stk_')).length;
    await sendStickerRecord(record);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const after = [...(await mediaVaultIds())].filter((id) => String(id).startsWith('stk_')).length;
    const last = (chatState.history[chatState.activeConversationId] || []).filter((e) => e.type === 'sticker').pop();
    return { before, after, hash: last?.stickerHash || '', packHash: record.hash || '' };
  });
  check('the pack\'s own copy is used: nothing is added to the library', packed.after === packed.before && packed.hash && packed.hash === packed.packHash, JSON.stringify(packed));

  console.log('\n===== copies made before this =====');
  const tidy = await A.evaluate(async () => {
    const key = chatState.activeConversationId;
    const blob = await new Promise((resolve) => { const c = document.createElement('canvas'); c.width = 120; c.height = 120; const g = c.getContext('2d'); g.fillStyle = '#7c3aed'; g.fillRect(0, 0, 120, 120); c.toBlob(resolve, 'image/png'); });
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const id = generateId('file');
      ids.push(id);
      await persistMessageMedia(key, { id, type: 'sticker', name: 'old.png', mime: 'image/png', stickerKind: 'image', createdAt: new Date().toISOString() }, blob);
      chatState.history[key].push({ id, type: 'sticker', direction: 'in', stickerKind: 'image', name: 'old.png', createdAt: new Date().toISOString(), status: 'delivered', downloadUrl: '' });
    }
    stickerTidyDone = false;
    await tidyStickerStorage();
    const vault = await mediaVaultIds();
    const entries = chatState.history[key].filter((e) => ids.includes(e.id));
    return { leftPerMessage: ids.filter((id) => vault.has(id)).length, named: entries.filter((e) => /^[0-9a-f]{64}$/.test(e.stickerHash || '')).length, sameName: new Set(entries.map((e) => e.stickerHash)).size };
  });
  check('three old copies of one sticker become one library copy', tidy.leftPerMessage === 0 && tidy.named === 3 && tidy.sameName === 1, JSON.stringify(tidy));

  check('no page error on either side', A.__errors.length === 0 && B.__errors.length === 0, [...A.__errors, ...B.__errors].slice(0, 3).join(' | '));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exit(failed ? 1 : 0);
