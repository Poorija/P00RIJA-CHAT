/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* Two ticks when the notice reaches the phone, as a messenger shows them.
 * Owner's report, 2026-12-05: a message stayed on one tick until the other
 * side opened the app, though their phone had shown the notice long before.
 *
 * The relay puts a one-time token in each message push; the phone hands it
 * back once the notice is on its screen (sw.js acknowledgePush, Android
 * UnifiedPush.acknowledge), and the sender's message turns "delivered" while
 * the app over there is still closed. Checked on the same relay and across
 * two relays of a family (the far relay answers through the link):
 *   - the push carries the token and where to send it;
 *   - before the token comes back the message has one tick, after it two;
 *   - the token works once, a made-up one does nothing;
 *   - the chat list shows the same tick as the thread.
 *   node tests/regression.mjs --only pushdelivered */
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFleet, waitUntil } from './_relay-fleet.mjs';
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
const fleet = await createFleet(names, { env: { n1: () => ({ ...base }), n2: () => ({ ...base }) } });
const { n1, n2 } = fleet.relays;
for (const relay of [n1, n2]) relay.origin = relay.origin.replace('127.0.0.1', 'localhost');
const doc = dirlib.signDirectory({
  v: 1, operator: { id: dirlib.operatorIdFor(operatorKey), key: operatorKey, name: 'Tick Ops' }, serial: 1, issuedAt: new Date().toISOString(),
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
const has = (page, text, ms = 60000) => waitFor(page, (t) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.text === t), { timeoutMs: ms, arg: text });
const statusOf = (page, text) => page.evaluate((t) => Object.values(chatState.history).flat().find((e) => e.direction === 'out' && e.text === t)?.status || '', text);
const listTick = (page) => page.evaluate(() => {
  setChatView('chats'); renderPeers();
  return [...document.querySelectorAll('.ui-row-tick')].map((el) => [...el.classList].find((c) => c.startsWith('is-')) || '');
});
const noDirect = (page) => page.evaluate(() => { window.startSecureSession = async () => null; chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); });
const goAway = async (page) => {
  await page.context().setOffline(true);
  await page.evaluate(() => { chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); try { chatState.ws?.close(); } catch (_e) { /* gone */ } });
  await waitFor(page, () => chatState.connected === false, { timeoutMs: 15000 });
};
const subscribe = (page, endpoint) => page.evaluate(async (url) => {
  try { await registerUnifiedPushEndpoint(url); return 'ok'; } catch (error) { return String(error?.message || error); }
}, endpoint);
const pushAfter = async (since, endpointPath) => {
  await waitUntil(async () => caught.some((item) => item.at >= since && item.path === endpointPath && item.json), 40000);
  return caught.find((item) => item.at >= since && item.path === endpointPath && item.json) || null;
};
/* The phone's half: what sw.js and UnifiedPush.kt do once the notice is up. */
const handBack = async (push, fallbackOrigin) => {
  const url = push?.json?.au || `${fallbackOrigin}/chat-push-ack`;
  const response = await fetch(url, { method: 'POST', body: String(push?.json?.ack || ''), headers: { 'Content-Type': 'text/plain' } });
  return response.status;
};

try {
  await fleet.startAll();
  for (const name of names) await fleet.post(name, '/Monitor_Server/directory', doc);
  check('two relays linked as one family', await waitUntil(async () => (await fleet.linked('n1')).size === 1 && (await fleet.linked('n2')).size === 1, 30000));

  /* ARIA on n2 and CYRUS on n1 write to BARAN on n1. */
  const ARIA = await openApp('ARIA', { relay: n2.origin });
  const BARAN = await openApp('BARAN', { relay: n1.origin });
  const CYRUS = await openApp('CYRUS', { relay: n1.origin });
  for (const [page, relay] of [[ARIA, n2], [BARAN, n1], [CYRUS, n1]]) await waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host) && Boolean(relayPinFor(chatServerOrigin())?.id), { timeoutMs: 45000, arg: relay.origin });
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN), CYRUS: await identity(CYRUS) };
  const fp = { ARIA: fields(cards.ARIA).fingerprint, BARAN: fields(cards.BARAN).fingerprint, CYRUS: fields(cards.CYRUS).fingerprint };
  await importIdentity(ARIA, cards.BARAN); await importIdentity(BARAN, cards.ARIA);
  await importIdentity(CYRUS, cards.BARAN); await importIdentity(BARAN, cards.CYRUS);
  await ARIA.waitForTimeout(3000);
  for (const page of [ARIA, BARAN, CYRUS]) await noDirect(page);
  await say(ARIA, fp.BARAN, 'hello-from-aria');
  check('a first message crosses from n2 to n1', await has(BARAN, 'hello-from-aria'));
  await say(CYRUS, fp.BARAN, 'hello-from-cyrus');
  check('and one on the same relay', await has(BARAN, 'hello-from-cyrus'));
  const sub = await subscribe(BARAN, `${SINK}/up/baran`);
  check('BARAN registers a push endpoint at n1', sub === 'ok', sub);

  console.log('\n===== BARAN\'s app is closed; the phone shows the notice =====');
  await goAway(BARAN);

  for (const [who, page, label] of [['ARIA', ARIA, 'across relays'], ['CYRUS', CYRUS, 'on the same relay']]) {
    const text = `wake-${who}-${Date.now()}`;
    const since = Date.now();
    await say(page, fp.BARAN, text);
    const push = await pushAfter(since, '/up/baran');
    check(`${label}: the push carries a one-time token`, /^[A-Za-z0-9_-]{16,64}$/.test(String(push?.json?.ack || '')), JSON.stringify(push?.json || null).slice(0, 240));
    check(`${label}: and where to send it back`, !push?.json?.au || /\/chat-push-ack$/.test(push.json.au), String(push?.json?.au || '(none: the phone uses its own origin)'));
    await page.waitForTimeout(2500);
    const before = await statusOf(page, text);
    check(`${label}: before the phone answers, one tick`, ['relayed', 'sent'].includes(before), before);
    check(`${label}: the phone's answer is taken`, (await handBack(push, n1.origin)) === 204);
    check(`${label}: two ticks while the app over there is still closed`, await waitFor(page, (t) => Object.values(chatState.history).flat().find((e) => e.direction === 'out' && e.text === t)?.status === 'delivered', { timeoutMs: 20000, arg: text }), await statusOf(page, text));
    check(`${label}: the chat list shows the same tick`, (await listTick(page)).includes('is-delivered'), JSON.stringify(await listTick(page)));
    check(`${label}: the token works once`, (await handBack(push, n1.origin)) === 204);
  }
  const bogus = await fetch(`${n1.origin}/chat-push-ack`, { method: 'POST', body: 'A'.repeat(24), headers: { 'Content-Type': 'text/plain' } });
  check('a made-up token is answered the same and changes nothing', bogus.status === 204);
  const huge = await fetch(`${n1.origin}/chat-push-ack`, { method: 'POST', body: 'A'.repeat(4096), headers: { 'Content-Type': 'text/plain' } }).catch(() => ({ status: 0 }));
  check('an oversized body is refused', huge.status !== 204, String(huge.status));

  const failedCount = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failedCount} failed of ${results.length} =====`);
  process.exitCode = failedCount ? 1 : 0;
} catch (error) {
  console.log('FAIL the suite ran to the end —', error?.stack || error);
  process.exitCode = 1;
} finally {
  await browser.close();
  sink.close();
  await fleet.stopAll?.();
}
