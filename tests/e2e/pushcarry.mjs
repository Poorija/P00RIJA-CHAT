/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* A relay that cannot reach a phone's push service, and the relay of the family
 * that posts the push for it (scripts/lib/push-carry.js).
 *
 * Found 2026-12-04: one of the Iranian relays times out on every connection to
 * ntfy.sh, so an Android phone whose relay it is was never woken with the app
 * closed. Here n1 is told it cannot reach the sink (CHAT_PUSH_CARRY_HOSTS), and:
 *   - the push still reaches the sink, with the hint, unchanged;
 *   - n1 says it was carried, and n2 says it carried one;
 *   - the message arrives once when the app comes back, no mailbox keeps it.
 *   node tests/regression.mjs --only pushcarry */
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFleet, waitUntil } from './_relay-fleet.mjs';
import { readMailboxes } from './_relay-store.mjs';
import { openApp, browser, identity, importIdentity, waitFor } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const dirlib = require(path.join(ROOT, 'scripts', 'lib', 'relay-directory.js'));
const { results, check } = createChecks({ maxDetail: 400, entry: (_name, ok) => Boolean(ok) });
const fields = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8'));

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
const names = ['n1', 'n2'];
const base = { CHAT_OPERATOR_KEY: operatorKey, CHAT_DIRECTORY_PULL_MS: '600000', CHAT_FAMILY_LINKS_MS: '2000', CHAT_HOME_CLAIM_SPREAD_MS: '3000', CHAT_ALERTS: '0', CHAT_ALLOW_PRIVATE_PUSH_ENDPOINTS: '1' };
const fleet = await createFleet(names, {
  env: { n1: () => ({ ...base, CHAT_PUSH_CARRY_HOSTS: '127.0.0.1' }), n2: () => ({ ...base }) },
});
const { n1, n2 } = fleet.relays;
for (const relay of [n1, n2]) relay.origin = relay.origin.replace('127.0.0.1', 'localhost');
const doc = dirlib.signDirectory({
  v: 1, operator: { id: dirlib.operatorIdFor(operatorKey), key: operatorKey, name: 'Carry Ops' }, serial: 1, issuedAt: new Date().toISOString(),
  relays: [n1, n2].map((relay) => ({ id: relay.id, name: relay.name, origins: [relay.origin], region: 'outside-iran', gateway: 0 })),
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
const switches = (page) => page.evaluate(() => {
  for (const id of ['chatNoticeShowSender', 'chatNoticeShowPreview']) { const el = document.getElementById(id); if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } }
});
const subscribe = (page, endpoint) => page.evaluate(async (url) => {
  try { await registerUnifiedPushEndpoint(url); return 'ok'; } catch (error) { return String(error?.message || error); }
}, endpoint);
const pushAfter = (since, endpointPath) => waitUntil(async () => caught.find((item) => item.at >= since && item.path === endpointPath && item.json) || null, 40000)
  .then(() => caught.find((item) => item.at >= since && item.path === endpointPath && item.json) || null);
const leftInMailboxes = (fingerprint) => [n1, n2].map((relay) => {
  let boxes = {};
  try { boxes = readMailboxes(path.join(relay.dir, 'offline-messages.json')) || {}; } catch (_e) { boxes = {}; }
  const box = boxes instanceof Map ? boxes.get(fingerprint) : boxes[fingerprint];
  return (Array.isArray(box) ? box : []).filter((item) => !/receipt|ack/i.test(String(item.payload?.type || ''))).length;
});

try {
  await fleet.startAll();
  for (const name of names) await fleet.post(name, '/Monitor_Server/directory', doc);
  check('two relays linked as one family', await waitUntil(async () => (await fleet.linked('n1')).size === 1 && (await fleet.linked('n2')).size === 1, 30000));

  const ARIA = await openApp('ARIA', { relay: n2.origin });
  const BARAN = await openApp('BARAN', { relay: n1.origin });
  for (const [page, relay] of [[ARIA, n2], [BARAN, n1]]) await waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host) && Boolean(relayPinFor(chatServerOrigin())?.id), { timeoutMs: 45000, arg: relay.origin });
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN) };
  const fp = { ARIA: fields(cards.ARIA).fingerprint, BARAN: fields(cards.BARAN).fingerprint };
  await importIdentity(ARIA, cards.BARAN);
  await importIdentity(BARAN, cards.ARIA);
  await ARIA.waitForTimeout(3000);
  await noDirect(ARIA); await noDirect(BARAN);
  await say(ARIA, fp.BARAN, 'hello-carry');
  check('a first message crosses from n2 to n1', await has(BARAN, 'hello-carry'));
  await say(BARAN, fp.ARIA, 'hello-back');
  check('and back', await has(ARIA, 'hello-back'));
  await switches(BARAN);
  check('ARIA holds BARAN\'s notice keys', await waitFor(ARIA, (who) => noticeDevicesOf(findPeerByAnyKey(who)).length > 0, { arg: fp.BARAN, timeoutMs: 60000 }));
  const sub = await subscribe(BARAN, `${SINK}/up/baran-n1`);
  check('BARAN registers a push endpoint at n1', sub === 'ok', sub);

  console.log('\n===== n1 cannot reach the push service; BARAN\'s app is closed =====');
  await goAway(BARAN);
  const since = Date.now();
  await say(ARIA, fp.BARAN, 'carried-wake');
  const push = await pushAfter(since, '/up/baran-n1');
  check('the push reaches the phone all the same', Boolean(push), `${caught.length} caught`);
  check('with the sealed hint unchanged', Boolean(push?.json?.hint?.n && push.json.hint.p), JSON.stringify(push?.json || null).slice(0, 200));
  check('n1 says another relay carried it', await waitUntil(async () => /\[Push\] carried by/.test(n1.output || ''), 10000), (n1.output || '').split('\n').filter((l) => /Push/.test(l)).slice(-4).join(' | '));
  check('n2 says it carried one', await waitUntil(async () => /\[Push\] carried one for/.test(n2.output || ''), 10000), (n2.output || '').split('\n').filter((l) => /Push/.test(l)).slice(-4).join(' | '));
  check('n1 posted nothing to the sink itself', !/Failed to send web push/.test(n1.output || ''));
  await comeBack(BARAN);
  check('opened, the message is there', await has(BARAN, 'carried-wake'));
  await BARAN.waitForTimeout(4000);
  check('once', (await copies(BARAN, 'carried-wake')) === 1, String(await copies(BARAN, 'carried-wake')));
  check('and no relay keeps it in a mailbox', await waitUntil(async () => leftInMailboxes(fp.BARAN).every((n) => n === 0), 30000), JSON.stringify(leftInMailboxes(fp.BARAN)));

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
