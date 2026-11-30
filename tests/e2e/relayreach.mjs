/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Mail reaches a person wherever they are in a family of relays:
 *
 *  - between two relays whose own path is closed, through a third: what was
 *    parked or left by somebody for a stranger, not only what a client seals;
 *  - after somebody changed relay without telling anybody: their signed
 *    "I am here" moves what waits at the old relay, and what is written there
 *    later, to the new one, and the old one stops calling itself their home.
 *
 *   node tests/e2e/relayreach.mjs
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFleet, waitUntil, sleep, short } from './_relay-fleet.mjs';
import { relayTestIdentity } from './_relay-identity.mjs';
import { createChecks } from './_check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const dirlib = require(path.join(ROOT, 'scripts', 'lib', 'relay-directory.js'));
const { sealTransit } = require(path.join(ROOT, 'scripts', 'lib', 'relay-transit.js'));
const { results, check } = createChecks();
const section = (title) => console.log(`\n===== ${title} =====`);
const spki = (publicKey) => publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const operator = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const operatorKey = spki(operator.publicKey);
const signed = (identity, statement) => ({ statement, sig: crypto.sign('sha256', Buffer.from(dirlib.canonicalJson(statement)), identity.privateKey).toString('base64') });
const here = (identity, relayId, at = Date.now()) => ({ type: 'home-here', ...signed(identity, { v: 1, type: 'home-here', fp: identity.fingerprint, to: relayId, at }) });
const mail = (recipient, body, tag) => ({ type: 'relay', toFingerprint: recipient.fingerprint, persist: true, tag, payload: { type: 'offline-chat', inner: body } });
const got = (client, body, ms = 15000) => client.waitFor((m) => m.type === 'relay' && m.payload?.inner === body, ms).then(() => true, () => false);

const fleet = await createFleet(['d1', 'd2', 'd3'], {
  env: Object.fromEntries(['d1', 'd2', 'd3'].map((name) => [name, () => ({
    CHAT_OPERATOR_KEY: operatorKey, CHAT_DIRECTORY_PULL_MS: '600000', CHAT_FAMILY_LINKS_MS: '2000',
    CHAT_HOME_CLAIM_SPREAD_MS: '3000', CHAT_STRANGER_ASK_MS: '3000', CHAT_ALERTS: '0',
    CHAT_HOME_CLAIM_PER_SOURCE: '2', CHAT_HOME_CLAIM_CAP_FROM: '0',
  })])),
});
const { d1, d2, d3 } = fleet.relays;
const doc = dirlib.signDirectory({
  v: 1, operator: { id: dirlib.operatorIdFor(operatorKey), key: operatorKey, name: 'Reach Ops' }, serial: 1, issuedAt: new Date().toISOString(),
  relays: [d1, d2, d3].map((relay, index) => ({ id: relay.id, name: relay.name, origins: [relay.origin], region: 'outside-iran', gateway: index === 2 ? 1 : 0 })),
  revoked: [],
}, operator.privateKey);
const clients = [];
const join = async (name, label, identity, hello, headers) => { const c = fleet.client(name, label, identity, hello, headers); clients.push(c); await c.ready; await sleep(500); return c; };
const leave = async (client) => { client.close(); await sleep(500); };

try {
  await fleet.startAll();
  for (const name of ['d1', 'd2', 'd3']) await fleet.post(name, '/Monitor_Server/directory', doc);
  check('the three link with each other', await waitUntil(async () => (await fleet.linked('d1')).size === 2 && (await fleet.linked('d3')).size === 2, 30000));
  await fleet.post('d1', '/Monitor_Server/transit-remove', { id: d3.id });
  await fleet.post('d3', '/Monitor_Server/transit-remove', { id: d1.id });
  check('the path between d1 and d3 is closed', await waitUntil(async () => !(await fleet.linked('d1')).has(short(d3.id)) && !(await fleet.linked('d3')).has(short(d1.id)), 15000));
  await sleep(5000);

  section('a relay with no link of its own is still listed to the app');
  const peers = await fleet.get('d1', '/transit-peers');
  const viaFamily = (peers.peers || []).find((peer) => peer.id === d3.id);
  check('d1 lists d3 among the relays an app can ask, reached through the family', viaFamily?.via === 'family' && viaFamily.key === d3.key, JSON.stringify(viaFamily || null).slice(0, 160));

  section('mail left at one relay for somebody who lives across the closed path');
  const resident = relayTestIdentity();
  let there = await join('d3', 'resident', resident);
  there.send(here(resident, d3.id));
  await there.waitFor((m) => m.type === 'home-here-ok', 5000).catch(() => null);
  await leave(there);
  const writer = await join('d1', 'writer', relayTestIdentity());
  writer.send(mail(resident, 'left-at-d1', 'm1'));
  const queued = await writer.waitFor((m) => m.type === 'queued' && m.tag === 'm1', 8000).catch(() => null);
  check('d1 takes it, and says the person has moved', queued?.moved === true, JSON.stringify(queued));
  there = await join('d3', 'resident', resident);
  check('it reaches them on d3, carried round by d2', await got(there, 'left-at-d1'));

  section('somebody who changed relay without telling anybody');
  const mover = relayTestIdentity();
  let old = await join('d1', 'mover', mover);
  await leave(old);
  writer.send(mail(mover, 'parked-before-they-said', 'm2'));
  const parked = await writer.waitFor((m) => m.type === 'queued' && m.tag === 'm2', 8000).catch(() => null);
  check('d1 still takes them for its own and keeps it', parked?.known === true && parked.moved !== true, JSON.stringify(parked));
  let now = await join('d3', 'mover', mover);
  now.send(here(mover, d3.id));
  const ok = await now.waitFor((m) => m.type === 'home-here-ok', 8000).catch(() => null);
  check('d3 takes their signed statement', Boolean(ok));
  check('what waited at d1 follows them to d3', await got(now, 'parked-before-they-said'));
  writer.send({ type: 'route-query', toFingerprint: mover.fingerprint, tag: 'q1' });
  const route = await writer.waitFor((m) => m.tag === 'q1', 8000).catch(() => null);
  check('and d1 no longer calls itself their home', route?.type === 'route' && route.home === false, JSON.stringify(route));
  writer.send({ ...sealTransit(d3.id, d3.key, { type: 'route-query', toFingerprint: mover.fingerprint }), tag: 'q2' });
  const far = await writer.waitFor((m) => m.tag === 'q2', 10000).catch(() => null);
  check('d3, asked through d2, says it is', far?.type === 'route' && far.home === true, JSON.stringify(far));
  await leave(now);
  writer.send(mail(mover, 'written-at-the-old-address', 'm3'));
  now = await join('d3', 'mover', mover);
  check('what is written to the old address later reaches them too', await got(now, 'written-at-the-old-address'));

  section('a statement is the person\'s own, and only the newest counts');
  const stranger = relayTestIdentity();
  writer.send({ ...sealTransit(d2.id, d2.key, { type: 'home-claim', ...signed(stranger, { v: 1, type: 'home-here', fp: mover.fingerprint, to: d2.id, at: Date.now() }), publicKeyData: stranger.publicKeyData }), tag: 'f1' });
  const forged = await writer.waitFor((m) => m.tag === 'f1', 10000).catch(() => null);
  check('one signed with another key is refused', forged?.type === 'error', JSON.stringify(forged));
  writer.send({ ...sealTransit(d3.id, d3.key, { type: 'home-claim', ...signed(mover, { v: 1, type: 'home-here', fp: mover.fingerprint, to: d1.id, at: Date.now() - 3600 * 1000 }), publicKeyData: mover.publicKeyData }), tag: 'f2' });
  const stale = await writer.waitFor((m) => m.tag === 'f2', 10000).catch(() => null);
  check('an older one does not displace the newer', stale?.type === 'error', JSON.stringify(stale));

  section('moving back');
  await leave(now);
  old = await join('d1', 'mover', mover);
  old.send(here(mover, d1.id));
  await old.waitFor((m) => m.type === 'home-here-ok', 8000).catch(() => null);
  await leave(old);
  await sleep(2000);
  const writerAtThree = await join('d3', 'writer-three', relayTestIdentity());
  writerAtThree.send(mail(mover, 'for-them-back-home', 'm4'));
  await sleep(4000);
  old = await join('d1', 'mover', mover);
  check('d3 now sends on to d1, where they are again', await got(old, 'for-them-back-home'));

  section('a relay that was down hears it when it returns');
  await leave(old);
  await fleet.stop('d1');
  now = await join('d3', 'mover', mover);
  now.send(here(mover, d3.id));
  await now.waitFor((m) => m.type === 'home-here-ok', 8000).catch(() => null);
  await leave(now);
  await fleet.start('d1');
  await fleet.post('d1', '/Monitor_Server/transit-remove', { id: d3.id });
  check('after the restart d1 learns where they went', await waitUntil(async () => {
    const probe = await join('d1', `probe-${Date.now()}`, relayTestIdentity());
    probe.send({ type: 'route-query', toFingerprint: mover.fingerprint, tag: 'q3' });
    const answer = await probe.waitFor((m) => m.tag === 'q3', 4000).catch(() => null);
    probe.close();
    return answer?.home === false;
  }, 45000, 3000));
  section('one address cannot take every place');
  /* The proxy in front of a relay names the address; these are two of them.
     Clients above connect straight from this machine, which is not counted. */
  const says = async (identity, address) => {
    const c = await join('d2', `source-${short(identity.fingerprint)}`, identity, {}, { 'X-Forwarded-For': address });
    c.send(here(identity, d2.id));
    const taken = await c.waitFor((m) => m.type === 'home-here-ok', 4000).then(() => true, () => false);
    await leave(c);
    return taken;
  };
  const first = relayTestIdentity();
  const crowd = [await says(first, '203.0.113.7'), await says(relayTestIdentity(), '203.0.113.7'), await says(relayTestIdentity(), '203.0.113.7')];
  check('an address has its two, and no third', crowd.join() === 'true,true,false', crowd.join());
  check('somebody it already holds may still say they are here', await says(first, '203.0.113.7'));
  check('and another address is not touched', await says(relayTestIdentity(), '198.51.100.9'));
  check('somebody it holds may say it again from another address', await says(first, '198.51.100.9'));
  check('and that does not give the first address its place back', !(await says(relayTestIdentity(), '203.0.113.7')));
  const elsewhere = await join('d3', 'writer-claim', relayTestIdentity());
  elsewhere.send({ ...sealTransit(d2.id, d2.key, { type: 'home-claim', ...signed(first, { v: 1, type: 'home-here', fp: first.fingerprint, to: d3.id, at: Date.now() }), publicKeyData: first.publicKeyData }), tag: 'f3' });
  const gone = await elsewhere.waitFor((m) => m.tag === 'f3', 10000).catch(() => null);
  check('one of the two moves to another relay', gone?.type !== 'error' && Boolean(gone), JSON.stringify(gone));
  check('while it is still held, its place stays taken', !(await says(relayTestIdentity(), '203.0.113.7')));
} catch (error) {
  check('the suite ran to the end', false, error?.stack || String(error));
} finally {
  for (const client of clients) client.close();
  await fleet.stopAll();
  const failed = results.filter((result) => !result.ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exit(failed ? 1 : 0);
}
