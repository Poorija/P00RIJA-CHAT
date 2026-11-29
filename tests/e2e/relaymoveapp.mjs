/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Somebody changes relay by hand, in Settings, and the people who already know
 * them go on reaching them at once: their record of where that person lives
 * changes, the person shows as there, and messages go both ways — including
 * when the contact was away at the moment of the move.
 *
 *   node tests/e2e/_local-stack.mjs relaymoveapp
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFleet, waitUntil, sleep } from './_relay-fleet.mjs';
import { openApp, browser, identity, importIdentity, waitFor, PASS } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const dirlib = require(path.join(ROOT, 'scripts', 'lib', 'relay-directory.js'));
const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const operator = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const operatorKey = operator.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const names = ['d1', 'd2', 'd3'];
const fleet = await createFleet(names, {
  env: Object.fromEntries(names.map((name) => [name, () => ({ CHAT_OPERATOR_KEY: operatorKey, CHAT_DIRECTORY_PULL_MS: '600000', CHAT_FAMILY_LINKS_MS: '2000', CHAT_HOME_CLAIM_SPREAD_MS: '3000', CHAT_ALERTS: '0' })])),
});
const { d1, d2, d3 } = fleet.relays;
/* The page's policy lets it reach `localhost`, not the loopback number. */
for (const relay of [d1, d2, d3]) relay.origin = relay.origin.replace('127.0.0.1', 'localhost');
const doc = dirlib.signDirectory({
  v: 1, operator: { id: dirlib.operatorIdFor(operatorKey), key: operatorKey, name: 'Move Ops' }, serial: 1, issuedAt: new Date().toISOString(),
  relays: [d1, d2, d3].map((relay, index) => ({ id: relay.id, name: relay.name, origins: [relay.origin], region: 'outside-iran', gateway: index === 2 ? 1 : 0 })),
  revoked: [],
}, operator.privateKey);

const fields = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8'));
const openChat = (page, fp) => page.evaluate((key) => {
  const peer = findPeerByAnyKey(key);
  chatState.activeConversationId = getConversationKey(peer);
  chatState.activePeerClientId = peer.clientId || '';
  setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages();
}, fp);
const say = async (page, fp, text) => { await openChat(page, fp); await page.fill('#chatComposer', text); await page.press('#chatComposer', 'Enter'); };
const has = (page, text, ms = 45000) => waitFor(page, (t) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.text === t), { timeoutMs: ms, arg: text });
const copies = (page, text) => page.evaluate((t) => Object.values(chatState.history).flat().filter((e) => e.direction === 'in' && e.text === t).length, text);
const homeOf = (page, fp) => page.evaluate((key) => findPeerByAnyKey(key)?.homeRelay?.id || '', fp);
const moveByHand = async (page, relay) => {
  await page.evaluate((url) => {
    const el = document.getElementById('chatServerUrl');
    el.value = url; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('chatConnectBtn')?.click();
  }, relay.origin);
  return waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host), { timeoutMs: 45000, arg: relay.origin });
};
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
/* No direct channel: what is under test is the way through the relays. */
const noDirect = (page) => page.evaluate(() => { window.startSecureSession = async () => null; chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); });

try {
  await fleet.startAll();
  for (const name of names) await fleet.post(name, '/Monitor_Server/directory', doc);
  check('three relays linked', await waitUntil(async () => (await fleet.linked('d1')).size === 2 && (await fleet.linked('d3')).size === 2, 30000));

  const ARIA = await openApp('ARIA', { relay: d1.origin });
  const BARAN = await openApp('BARAN', { relay: d3.origin });
  for (const [page, relay] of [[ARIA, d1], [BARAN, d3]]) await waitFor(page, (url) => chatState.connected === true && String(chatState.ws?.url || '').includes(new URL(url).host) && Boolean(relayPinFor(chatServerOrigin())?.id), { timeoutMs: 45000, arg: relay.origin });
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN) };
  const fp = { ARIA: fields(cards.ARIA).fingerprint, BARAN: fields(cards.BARAN).fingerprint };
  await importIdentity(ARIA, cards.BARAN);
  await importIdentity(BARAN, cards.ARIA);
  await ARIA.waitForTimeout(3000);
  await noDirect(ARIA); await noDirect(BARAN);
  await say(ARIA, fp.BARAN, 'before-the-move');
  check('before the move a message crosses', await has(BARAN, 'before-the-move'));
  check('ARIA writes to BARAN at d3', (await homeOf(ARIA, fp.BARAN)) === d3.id, await homeOf(ARIA, fp.BARAN));

  /* 1. BARAN moves while ARIA is there. */
  check('BARAN changes relay by hand to d2', await moveByHand(BARAN, d2));
  await noDirect(BARAN);
  check('within moments ARIA knows BARAN is on d2', await waitFor(ARIA, ([key, id]) => findPeerByAnyKey(key)?.homeRelay?.id === id, { timeoutMs: 30000, arg: [fp.BARAN, d2.id] }), await homeOf(ARIA, fp.BARAN));
  await openChat(ARIA, fp.BARAN);
  check('and sees BARAN as there', await waitFor(ARIA, (key) => { const p = findPeerByAnyKey(key); askIfPeerIsThere(p, { force: true }); return typeof peerLooksOnline === 'function' && peerLooksOnline(p); }, { timeoutMs: 40000, arg: fp.BARAN }));
  await say(ARIA, fp.BARAN, 'after-the-move');
  check('a message from ARIA reaches BARAN on d2', await has(BARAN, 'after-the-move'));
  await say(BARAN, fp.ARIA, 'back-from-d2');
  check('and one from BARAN reaches ARIA', await has(ARIA, 'back-from-d2'));

  /* 2. BARAN moves again while ARIA is away; ARIA writes on return, to a BARAN who is away. */
  await goAway(ARIA);
  check('BARAN moves to d3 again while ARIA is away', await moveByHand(BARAN, d3));
  await noDirect(BARAN);
  await BARAN.waitForTimeout(3000);
  await goAway(BARAN);
  await comeBack(ARIA);
  await noDirect(ARIA);
  await say(ARIA, fp.BARAN, 'written-while-both-moved');
  await ARIA.waitForTimeout(6000);
  await comeBack(BARAN);
  check('it reaches BARAN on the relay they are on now', await has(BARAN, 'written-while-both-moved', 60000));
  await BARAN.waitForTimeout(3000);
  check('once', (await copies(BARAN, 'written-while-both-moved')) === 1, String(await copies(BARAN, 'written-while-both-moved')));
  check('and ARIA now writes to d3', await waitFor(ARIA, ([key, id]) => findPeerByAnyKey(key)?.homeRelay?.id === id, { timeoutMs: 30000, arg: [fp.BARAN, d3.id] }), await homeOf(ARIA, fp.BARAN));

  /* 3. A contact still holding the old address (they never hear the announcement): the old relay sends it on. */
  check('BARAN moves to d2', await moveByHand(BARAN, d2));
  await noDirect(BARAN);
  await waitFor(ARIA, ([key, id]) => findPeerByAnyKey(key)?.homeRelay?.id === id, { timeoutMs: 30000, arg: [fp.BARAN, d2.id] });
  await BARAN.waitForTimeout(5000);
  await ARIA.evaluate(([key, relay]) => { const p = findPeerByAnyKey(key); p.homeRelay = { origin: relay.origin, id: relay.id, key: relay.key, source: 'card', updatedAt: new Date(0).toISOString() }; saveContacts(); }, [fp.BARAN, { origin: d3.origin, id: d3.id, key: d3.key }]);
  await goAway(BARAN);
  await say(ARIA, fp.BARAN, 'to-the-old-address');
  await ARIA.waitForTimeout(5000);
  await ARIA.waitForTimeout(5000);
  await comeBack(BARAN);
  check('written to the old relay, it still reaches BARAN', await has(BARAN, 'to-the-old-address', 60000));
  check('and ARIA is led to the new one', await waitFor(ARIA, ([key, id]) => findPeerByAnyKey(key)?.homeRelay?.id === id, { timeoutMs: 30000, arg: [fp.BARAN, d2.id] }), await homeOf(ARIA, fp.BARAN));
  /* 4. Only the contact's own recent word moves a route, and only to a relay
     this device already knows: the address beside the statement is not signed. */
  const signedByBaran = (to, ago) => BARAN.evaluate(([relayId, back, own]) => signGuestStatement({ v: 1, type: 'home-here', fp: own, to: relayId, at: Date.now() - back }), [to, ago, fp.BARAN]);
  const offer = (homeHere, homeRelay, sender) => ARIA.evaluate(async ([key, own, signed, home, from, old]) => {
    const record = findPeerByAnyKey(key);
    record.homeRelay = { ...old, source: 'card', updatedAt: new Date(0).toISOString() };
    const taken = await noteRouteUpdate({ fingerprint: own, homeRelay: home, homeHere: signed }, from === null ? {} : { sender: from });
    return { taken, id: findPeerByAnyKey(key).homeRelay?.id, origin: findPeerByAnyKey(key).homeRelay?.origin };
  }, [fp.BARAN, fp.BARAN, homeHere, homeRelay, sender, { origin: d3.origin, id: d3.id, key: d3.key }]);
  const claim = await signedByBaran(d2.id, 1000);
  const forged = await offer(claim, { origin: 'https://elsewhere.example', id: d2.id, key: d2.key, source: 'session' }, null);
  check('an address beside the statement is not believed: the relay’s own is used', forged.taken === true && forged.id === d2.id && forged.origin === d2.origin, JSON.stringify(forged));
  const relayed = await offer(await signedByBaran(d2.id, 500), { origin: d2.origin, id: d2.id, key: d2.key }, 'f'.repeat(64));
  check('somebody else cannot deliver it', relayed.taken === false && relayed.id === d3.id, JSON.stringify(relayed));
  const old = await offer(await signedByBaran(d2.id, 31 * 24 * 3600 * 1000), { origin: d2.origin, id: d2.id, key: d2.key }, null);
  check('a statement a month old moves nothing', old.taken === false && old.id === d3.id, JSON.stringify(old));
  const unknown = await offer(await signedByBaran('a'.repeat(64), 400), { origin: 'https://elsewhere.example', id: 'a'.repeat(64), key: d2.key }, null);
  check('nor does one naming a relay this device does not know', unknown.taken === false && unknown.id === d3.id, JSON.stringify(unknown));

  const failedCount = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failedCount} failed of ${results.length} =====`);
  process.exitCode = failedCount ? 1 : 0;
} catch (error) {
  console.log('FAIL the suite ran to the end —', error?.stack || error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await fleet.stopAll();
}
