/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* A history far past what localStorage holds is kept whole: the older part
 * moves into the database, a reload and an unlock bring every message back in
 * order, a change in the old part and a deleted conversation stay so, a backup
 * carries all of it, and a wipe removes it.
 *
 *   node tests/e2e/_local-stack.mjs historystore
 *   E2E_ENGINE=webkit node tests/e2e/_local-stack.mjs historystore
 */
import { openApp, browser, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const make = (page, conversation, count, tag) => page.evaluate(({ c, n, t }) => {
  const list = [];
  for (let i = 0; i < n; i += 1) list.push({ id: `${t}-${i}`, direction: i % 2 ? 'in' : 'out', type: 'text', text: `${t} پیام شمارهٔ ${i} with some words to give it a length like a real one`, status: 'seen', createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), expiresAt: '', timerSeconds: 0, replyToId: '' });
  chatState.history[c] = list;
}, { c: conversation, n: count, t: tag });
const snapshot = (page) => page.evaluate(async () => {
  const db = await openHistoryDb();
  const rows = await new Promise((resolve) => { const r = db.transaction('segments', 'readonly').objectStore('segments').getAll(); r.onsuccess = () => resolve(r.result); });
  db.close();
  const local = loadEncrypted(CHAT_HISTORY_STORAGE_KEY, {});
  const raw = localStorage.getItem(CHAT_HISTORY_STORAGE_KEY) || '';
  return { pieces: rows.length, rawKB: Math.round(raw.length / 1024), local: Object.fromEntries(Object.entries(local).map(([k, v]) => [k, v.length])), memory: Object.fromEntries(Object.entries(chatState.history).map(([k, v]) => [k, v.length])) };
});
const settled = (page) => waitFor(page, async () => { await historyArchive.writing; return historyArchive.loaded && !historyArchive.timer; }, { timeoutMs: 30000 });
const reload = async (page) => {
  await page.reload({ waitUntil: 'load' });
  await waitFor(page, () => Boolean(document.getElementById('unlockPassword')) && typeof window.unlockApp === 'function', { timeoutMs: 60000 });
  await page.waitForTimeout(1200);
  await page.evaluate((p) => { const el = document.getElementById('unlockPassword'); el.value = p; el.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp(); }, PASS);
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && typeof historyArchive === 'object', { timeoutMs: 60000 });
};
const intact = (page, conversation, count, tag) => page.evaluate(({ c, n, t }) => {
  const list = chatState.history[c] || [];
  return list.length === n && list.every((e, i) => e.id === `${t}-${i}`);
}, { c: conversation, n: count, t: tag });

try {
  const A = await openApp('ARIA');
  await make(A, 'small', 40, 'small');
  await A.evaluate(() => storeHistory());
  let s = await snapshot(A);
  check('a small history is kept as before, in one place', s.pieces === 0 && s.local.small === 40, JSON.stringify(s));

  await make(A, 'long', 20000, 'long');
  await make(A, 'other', 900, 'other');
  await A.evaluate(() => { loadHistoryArchive(); storeHistory({ immediate: true }); });
  await A.waitForTimeout(500);
  await A.evaluate(() => flushHistoryStore());
  await settled(A);
  await A.waitForTimeout(2500);
  s = await snapshot(A);
  check('20,000 messages: the older part is in the database', s.pieces >= 100 && s.local.long <= 400 && s.local.other <= 400, JSON.stringify(s));
  check('what stays in the old place is small', s.rawKB < 600, `${s.rawKB} KB`);
  const cost = await A.evaluate(() => { const t = performance.now(); flushHistoryStore(); return Math.round(performance.now() - t); });
  check('a write costs little however long the history is', cost < 120, `${cost} ms`);

  await reload(A);
  check('after a reload every message is back, in order', await waitFor(A, () => chatState.history.long?.length === 20000 && chatState.history.other?.length === 900, { timeoutMs: 60000 }) && await intact(A, 'long', 20000, 'long') && await intact(A, 'other', 900, 'other') && await intact(A, 'small', 40, 'small'), JSON.stringify((await snapshot(A)).memory));

  const appended = await A.evaluate(() => { appendHistory('long', { id: 'long-new', direction: 'out', type: 'text', text: 'one more', status: 'seen', createdAt: new Date().toISOString() }); const list = chatState.history.long; const out = { length: list.length, first: list[0].id }; list.pop(); return out; });
  check('a new message in a long conversation drops none of the old ones', appended.length === 20001 && appended.first === 'long-0', JSON.stringify(appended));

  await A.evaluate(() => { chatState.history.long[10].text = 'edited long ago'; chatState.history.long.splice(20, 1); delete chatState.history.other; forgetHistoryPieces(['other']); storeHistory({ immediate: true }); });
  await A.waitForTimeout(1500);
  await settled(A);
  await A.waitForTimeout(2500);
  await reload(A);
  await waitFor(A, () => chatState.history.long?.length === 19999, { timeoutMs: 60000 });
  const after = await A.evaluate(() => ({ edited: chatState.history.long[10].text, gone: !chatState.history.long.some((e) => e.id === 'long-20'), length: chatState.history.long.length, other: chatState.history.other?.length || 0, dup: chatState.history.long.length - new Set(chatState.history.long.map((e) => e.id)).size }));
  check('an edit, a deletion far back and a deleted conversation stay so', after.edited === 'edited long ago' && after.gone && after.length === 19999 && after.other === 0 && after.dup === 0, JSON.stringify(after));

  /* ---- what must never take old messages with it ------------------------ */
  const quiet = (page) => page.evaluate(() => { flushHistoryStore = () => false; saveEncrypted = () => true; flushEncryptedStoreCache = () => 0; pruneExpiredHistory = () => false; });
  const length = (page, id) => page.evaluate((c) => chatState.history[c]?.length || 0, id);
  const piecesOf = (page, id) => page.evaluate(async (c) => {
    const db = await openHistoryDb();
    const keys = await new Promise((resolve) => { const r = db.transaction('segments', 'readonly').objectStore('segments').getAllKeys(); r.onsuccess = () => resolve(r.result); });
    db.close();
    return keys.filter((key) => key.includes(`|${c}|`)).length;
  }, id);
  const keep = async () => { await A.evaluate(() => storeHistory({ immediate: true })); await A.waitForTimeout(1200); await settled(A); await A.waitForTimeout(2000); };
  /* A reload in which the pieces are read late, so something can happen first. */
  const reloadSlow = async (page) => {
    await page.reload({ waitUntil: 'load' });
    await waitFor(page, () => Boolean(document.getElementById('unlockPassword')) && typeof window.unlockApp === 'function' && typeof readHistorySegments === 'function', { timeoutMs: 60000 });
    await page.waitForTimeout(1200);
    await page.evaluate((p) => {
      const real = readHistorySegments; readHistorySegments = async (owner) => { await new Promise((r) => setTimeout(r, 6000)); return real(owner); };
      const el = document.getElementById('unlockPassword'); el.value = p; el.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp();
    }, PASS);
    await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false && Boolean(chatState.history?.small), { timeoutMs: 60000 });
  };

  /* 1. the stored history cannot be read */
  const before = (await snapshot(A)).pieces;
  const raw = await A.evaluate(() => localStorage.getItem(CHAT_HISTORY_STORAGE_KEY));
  await quiet(A);
  await A.evaluate(() => localStorage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify({ v: 9, ct: 'broken' })));
  await reload(A);
  await A.waitForTimeout(5000);
  await A.evaluate(() => storeHistory({ immediate: true }));
  await A.waitForTimeout(3000);
  const stillThere = (await snapshot(A)).pieces;
  check('a history that cannot be read leaves every piece where it is', before > 50 && stillThere === before, `${before} -> ${stillThere}`);
  await quiet(A);
  await A.evaluate((value) => localStorage.setItem(CHAT_HISTORY_STORAGE_KEY, value), raw);
  await reload(A);
  check('and once it reads again, everything is back', await waitFor(A, () => chatState.history.long?.length === 19999, { timeoutMs: 60000 }), String(await length(A, 'long')));

  /* 2. every newest message ran out while the app was closed */
  await make(A, 'timed', 1600, 'timed');
  await A.evaluate(() => { const until = new Date(Date.now() + 20000).toISOString(); chatState.history.timed.slice(1300).forEach((e) => { e.expiresAt = until; }); });
  await keep();
  await quiet(A);
  await A.waitForTimeout(20000);
  await reload(A);
  await waitFor(A, () => chatState.history.timed?.length >= 1300, { timeoutMs: 20000 });
  await A.waitForTimeout(2000);
  check('when all the newest ran out, the older messages stay', await length(A, 'timed') === 1300, String(await length(A, 'timed')));

  /* 3. a change near the start, and the old place refuses the next write */
  await make(A, 'full', 5000, 'full');
  await keep();
  await A.evaluate(async () => {
    const real = saveEncrypted; saveEncrypted = (key, value) => (key === CHAT_HISTORY_STORAGE_KEY ? false : real(key, value));
    chatState.history.full.splice(10, 1);
    storeHistory({ immediate: true });
    flushHistoryStore = () => false; saveEncrypted = () => true; flushEncryptedStoreCache = () => 0;
    await historyArchive.writing;
  });
  await A.waitForTimeout(1500);
  await reload(A);
  await waitFor(A, () => chatState.history.full?.length >= 4999, { timeoutMs: 20000 });
  await A.waitForTimeout(2000);
  const whole = await A.evaluate(() => { const list = chatState.history.full || []; const ids = new Set(list.map((e) => e.id)); const missing = []; for (let i = 0; i < 5000; i += 1) if (i !== 10 && !ids.has(`full-${i}`)) missing.push(i); const sorted = list.every((e, i) => !i || list[i - 1].createdAt <= e.createdAt); return { length: list.length, missing: missing.length, sorted, twice: list.length - ids.size }; });
  check('a refused write loses no message, and none comes twice or out of order', whole.missing === 0 && whole.sorted && whole.twice === 0 && whole.length <= 5000, JSON.stringify(whole));
  await keep();

  /* 4. deleted before the pieces were read */
  await make(A, 'gone', 1700, 'gone');
  await make(A, 'dated', 1700, 'dated');
  await keep();
  const cut = await A.evaluate(() => chatState.history.dated[1649].createdAt);
  await reloadSlow(A);
  const early = await A.evaluate((before) => {
    const loaded = historyArchive.loaded;
    purgeConversationEverywhere('gone', { contact: 'keep' });
    purgeConversationEverywhere('dated', { contact: 'keep', before });
    return loaded;
  }, cut);
  await A.waitForTimeout(9000);
  await settled(A);
  check('(the deletions came before the pieces were read)', early === false);
  check('a conversation deleted then stays deleted', await length(A, 'gone') === 0 && await piecesOf(A, 'gone') === 0, `${await length(A, 'gone')} messages, ${await piecesOf(A, 'gone')} pieces`);
  check('a delete-up-to-a-date then takes the older pieces too', await length(A, 'dated') === 50, String(await length(A, 'dated')));
  await reload(A);
  await A.waitForTimeout(4000);
  check('and both are the same after a reload', await length(A, 'gone') === 0 && await length(A, 'dated') === 50, `${await length(A, 'gone')}, ${await length(A, 'dated')}`);

  const backup = await A.evaluate(async () => { const snap = await window.PoorijaVaultBackup.collectSnapshot(); return { pieces: (snap.historySegments || []).length }; });
  check('a backup carries the pieces', backup.pieces >= 90, JSON.stringify(backup));

  await A.evaluate(() => clearHistoryArchive(chatStorageAddress(CHAT_HISTORY_STORAGE_KEY)));
  s = await snapshot(A);
  check('and clearing removes them', s.pieces === 0, JSON.stringify(s));
  await make(A, 'last', 1700, 'last');
  await keep();
  const had = (await snapshot(A)).pieces;
  await A.evaluate(async () => { PoorijaDialogs.confirm = async () => true; await clearAllChatHistory(); });
  await A.waitForTimeout(2500);
  await reload(A);
  await A.waitForTimeout(4000);
  s = await snapshot(A);
  check('erasing all history erases the pieces, and nothing returns', had > 0 && s.pieces === 0 && Object.values(s.memory).every((n) => !n), `${had} -> ${JSON.stringify(s)}`);
  check('no page errors', A.__errors.length === 0, A.__errors.join(' | '));

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
}
