/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* Two people on two different relays, and the one who is away (app closed, or
 * an iOS web app in the background holding a socket it does not read): the
 * notice that wakes their phone, and the message behind it. Owner's report,
 * 2026-12-04: on iOS the notice said only "new encrypted message" with both
 * switches on, and sometimes nothing was in the app when it was opened.
 *
 * Real relays (scripts/server.js) on loopback, a push "distributor" that is a
 * local HTTP sink, and the service worker run on what the sink caught:
 *   - the relay the recipient lives on pushes, with the hint, for a message
 *     written on another relay;
 *   - the worker opens that hint into "name" / "text" with the keys the page
 *     left for it;
 *   - the message arrives when the app comes back, exactly once, and no mailbox
 *     on either relay keeps it;
 *   - the same while the app says it is away but keeps its socket (iOS);
 *   - a photo is said as a photo, and the file arrives;
 *   - written to an old address, it is sent on to the relay they moved to,
 *     which pushes, and it still arrives once.
 *   node tests/regression.mjs --only crossrelaynotice */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFleet, waitUntil } from './_relay-fleet.mjs';
import { readMailboxes } from './_relay-store.mjs';
import { openApp, browser, identity, importIdentity, waitFor } from './_chat-harness.mjs';
import { aes, said } from './_sw-worker.mjs';
import { createChecks } from './_check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const dirlib = require(path.join(ROOT, 'scripts', 'lib', 'relay-directory.js'));
const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const fields = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8'));

/* The distributor: every POST a relay makes to a phone's endpoint. */
const caught = [];
const sink = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => { let json = null; try { json = JSON.parse(body); } catch (_e) { json = null; } caught.push({ path: req.url, json, at: Date.now() }); res.end('ok'); });
});
await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve));
const SINK = `http://127.0.0.1:${sink.address().port}`;

const operator = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const operatorKey = operator.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const names = ['n1', 'n2', 'n3'];
const fleet = await createFleet(names, {
  env: Object.fromEntries(names.map((name) => [name, () => ({ CHAT_OPERATOR_KEY: operatorKey, CHAT_DIRECTORY_PULL_MS: '600000', CHAT_FAMILY_LINKS_MS: '2000', CHAT_HOME_CLAIM_SPREAD_MS: '3000', CHAT_ALERTS: '0', CHAT_ALLOW_PRIVATE_PUSH_ENDPOINTS: '1' })])),
});
const { n1, n2, n3 } = fleet.relays;
for (const relay of [n1, n2, n3]) relay.origin = relay.origin.replace('127.0.0.1', 'localhost');
const doc = dirlib.signDirectory({
  v: 1, operator: { id: dirlib.operatorIdFor(operatorKey), key: operatorKey, name: 'Notice Ops' }, serial: 1, issuedAt: new Date().toISOString(),
  relays: [n1, n2, n3].map((relay) => ({ id: relay.id, name: relay.name, origins: [relay.origin], region: 'outside-iran', gateway: 0 })),
  revoked: [],
}, operator.privateKey);

const openChat = (page, fp) => page.evaluate((key) => {
  const peer = findPeerByAnyKey(key);
  chatState.activeConversationId = getConversationKey(peer);
  chatState.activePeerClientId = peer.clientId || '';
  setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages();
}, fp);
const say = async (page, fp, text) => { await openChat(page, fp); await page.fill('#chatComposer', text); await page.press('#chatComposer', 'Enter'); };
const copies = (page, text) => page.evaluate((t) => Object.values(chatState.history).flat().filter((e) => e.direction === 'in' && e.text === t).length, text);
const has = (page, text, ms = 60000) => waitFor(page, (t) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.text === t), { timeoutMs: ms, arg: text });
const noDirect = (page) => page.evaluate(() => { window.startSecureSession = async () => null; chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); });
const goAway = async (page) => {
  await page.context().setOffline(true);
  await page.evaluate(() => { chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); try { chatState.ws?.close(); } catch (_e) { /* gone */ } });
  await waitFor(page, () => chatState.connected === false, { timeoutMs: 15000 });
};
const comeBack = async (page) => {
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitFor(page, () => chatState.connected === true && chatState.ws?.readyState === 1, { timeoutMs: 60000 });
};
const moveByHand = async (page, relay) => {
  await page.evaluate((url) => {
    const el = document.getElementById('chatServerUrl');
    el.value = url; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('chatConnectBtn')?.click();
  }, relay.origin);
  return waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host), { timeoutMs: 45000, arg: relay.origin });
};
const switches = (page) => page.evaluate(() => {
  for (const id of ['chatNoticeShowSender', 'chatNoticeShowPreview']) { const el = document.getElementById(id); if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } }
});
/* The phone hands the relay it is on an endpoint, as UnifiedPush does. */
const subscribe = (page, endpoint) => page.evaluate(async (url) => {
  try { await registerUnifiedPushEndpoint(url); return 'ok'; } catch (error) { return String(error?.message || error); }
}, endpoint);
const pushAfter = (since, endpointPath) => waitUntil(async () => caught.find((item) => item.at >= since && item.path === endpointPath && item.json) || null, 30000)
  .then(() => caught.find((item) => item.at >= since && item.path === endpointPath && item.json) || null);
const leftInMailboxes = (fingerprint) => [n1, n2, n3].map((relay) => {
  let boxes = {};
  try { boxes = readMailboxes(path.join(relay.dir, 'offline-messages.json')) || {}; } catch (_e) { boxes = {}; }
  const box = boxes instanceof Map ? boxes.get(fingerprint) : boxes[fingerprint];
  return (Array.isArray(box) ? box : []).filter((item) => !/receipt|ack/i.test(String(item.payload?.type || ''))).length;
});
const shownFor = async (record, push) => (record && push?.json ? said(record, push.json.hint, 'en', { body: push.json.body, title: push.json.title }) : null);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

try {
  await fleet.startAll();
  for (const name of names) await fleet.post(name, '/Monitor_Server/directory', doc);
  check('three relays linked', await waitUntil(async () => (await fleet.linked('n1')).size === 2 && (await fleet.linked('n2')).size === 2, 30000));

  const ARIA = await openApp('ARIA', { relay: n1.origin });
  const BARAN = await openApp('BARAN', { relay: n2.origin });
  for (const [page, relay] of [[ARIA, n1], [BARAN, n2]]) await waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host) && Boolean(relayPinFor(chatServerOrigin())?.id), { timeoutMs: 45000, arg: relay.origin });
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN) };
  const fp = { ARIA: fields(cards.ARIA).fingerprint, BARAN: fields(cards.BARAN).fingerprint };
  await importIdentity(ARIA, cards.BARAN);
  await importIdentity(BARAN, cards.ARIA);
  await ARIA.waitForTimeout(3000);
  await noDirect(ARIA); await noDirect(BARAN);
  await say(ARIA, fp.BARAN, 'hello-across');
  check('a first message crosses from n1 to n2', await has(BARAN, 'hello-across'));
  await say(BARAN, fp.ARIA, 'hello-back');
  check('and back', await has(ARIA, 'hello-back'));

  await switches(BARAN);
  check('ARIA is handed BARAN\'s notice keys across the relays', await waitFor(ARIA, (who) => noticeDevicesOf(findPeerByAnyKey(who)).length > 0, { arg: fp.BARAN, timeoutMs: 60000 }));
  const sub = await subscribe(BARAN, `${SINK}/up/baran-n2`);
  check('BARAN registers a push endpoint at n2', sub === 'ok', sub);
  const raw = await BARAN.evaluate((who) => chatState.prefs.noticeKeys?.per?.[who] || null, fp.ARIA);
  const savedName = await BARAN.evaluate((who) => { const p = findPeerByAnyKey(who); return String(p?.nickname || p?.username || p?.name || '').trim(); }, fp.ARIA);
  const record = raw ? { list: [{ s: await aes(Buffer.from(raw.s, 'base64'), ['decrypt']), p: await aes(Buffer.from(raw.p, 'base64'), ['decrypt']), name: savedName }], show: { s: true, p: true } } : null;
  check('BARAN keeps keys for ARIA', Boolean(record && savedName), savedName);

  /* ---- 1. closed: no socket at all ---- */
  console.log('\n===== BARAN\'s app is closed =====');
  await goAway(BARAN);
  let since = Date.now();
  await say(ARIA, fp.BARAN, 'while-closed');
  let push = await pushAfter(since, '/up/baran-n2');
  check('n2, BARAN\'s relay, pushes for a message written on n1', Boolean(push), `${caught.length} caught`);
  check('and the push carries the hint', Boolean(push?.json?.hint?.n && push.json.hint.p), JSON.stringify(push?.json || null).slice(0, 200));
  let shown = await shownFor(record, push);
  check('the worker says who wrote and what', shown?.title === savedName && String(shown?.body || '').startsWith('while-closed'), JSON.stringify(shown));
  await comeBack(BARAN);
  check('opened, the message is there', await has(BARAN, 'while-closed'));
  await BARAN.waitForTimeout(4000);
  check('once', (await copies(BARAN, 'while-closed')) === 1, String(await copies(BARAN, 'while-closed')));
  check('and no relay keeps it in a mailbox', await waitUntil(async () => leftInMailboxes(fp.BARAN).every((n) => n === 0), 30000), JSON.stringify(leftInMailboxes(fp.BARAN)));

  /* ---- 2. iOS: the app says it is away and keeps a socket it does not read ---- */
  console.log('\n===== BARAN\'s app is in the background, socket open =====');
  await BARAN.evaluate(() => tellRelayPresenceState('away'));
  await BARAN.waitForTimeout(1500);
  since = Date.now();
  await say(ARIA, fp.BARAN, 'while-in-background');
  push = await pushAfter(since, '/up/baran-n2');
  check('a push goes out although the socket is open', Boolean(push), `${caught.length} caught`);
  shown = await shownFor(record, push);
  check('and says who wrote and what', shown?.title === savedName && String(shown?.body || '').startsWith('while-in-background'), JSON.stringify(shown));
  await BARAN.evaluate(() => tellRelayPresenceState('online'));
  check('the message is there when the app is back', await has(BARAN, 'while-in-background'));
  await BARAN.waitForTimeout(3000);
  check('once', (await copies(BARAN, 'while-in-background')) === 1);

  /* ---- 3. a photo while closed ---- */
  console.log('\n===== a photo while closed =====');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crn-')), 'crossrelay-photo.png');
  fs.writeFileSync(file, PNG);
  await goAway(BARAN);
  since = Date.now();
  await openChat(ARIA, fp.BARAN);
  await ARIA.setInputFiles('#chatFileInput', file);
  push = await pushAfter(since, '/up/baran-n2');
  shown = await shownFor(record, push);
  check('the notice says a photo, from ARIA', shown?.title === savedName && /photo/i.test(String(shown?.body || '')), JSON.stringify(shown));
  await comeBack(BARAN);
  check('and the photo arrives', await waitFor(BARAN, () => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && JSON.stringify(e).includes('crossrelay-photo')), { timeoutMs: 90000 }));

  /* ---- 4. an old address: n2 sends it on to n3, where BARAN is now ---- */
  console.log('\n===== written to the relay BARAN left =====');
  check('BARAN moves to n3', await moveByHand(BARAN, n3));
  await noDirect(BARAN);
  const sub3 = await subscribe(BARAN, `${SINK}/up/baran-n3`);
  check('and registers its endpoint there', sub3 === 'ok', sub3);
  await BARAN.waitForTimeout(5000);
  await ARIA.evaluate(([key, relay]) => { const p = findPeerByAnyKey(key); p.homeRelay = { origin: relay.origin, id: relay.id, key: relay.key, source: 'card', updatedAt: new Date(0).toISOString() }; saveContacts(); }, [fp.BARAN, { origin: n2.origin, id: n2.id, key: n2.key }]);
  await goAway(BARAN);
  since = Date.now();
  await say(ARIA, fp.BARAN, 'to-the-old-address');
  push = await pushAfter(since, '/up/baran-n3');
  check('n3 pushes for mail n2 sent on', Boolean(push), JSON.stringify(caught.filter((c) => c.at >= since).map((c) => c.path)));
  shown = await shownFor(record, push);
  check('with the hint intact', shown?.title === savedName && String(shown?.body || '').startsWith('to-the-old-address'), JSON.stringify(shown));
  await comeBack(BARAN);
  check('the message arrives', await has(BARAN, 'to-the-old-address', 90000));
  await BARAN.waitForTimeout(4000);
  check('once', (await copies(BARAN, 'to-the-old-address')) === 1, String(await copies(BARAN, 'to-the-old-address')));
  check('and no relay keeps it', await waitUntil(async () => leftInMailboxes(fp.BARAN).every((n) => n === 0), 45000), JSON.stringify(leftInMailboxes(fp.BARAN)));

  const failedCount = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failedCount} failed of ${results.length} =====`);
  process.exitCode = failedCount ? 1 : 0;
} catch (error) {
  console.log('FAIL the suite ran to the end —', error?.stack || error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await fleet.stopAll();
  sink.close();
}
