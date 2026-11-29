/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Every relay to every other relay, on a running fleet.
 *
 *   FLEET='a=https://a.example:1122,b=https://b.example:1122' node tests/live/relaymatrix.mjs
 *
 * One throwaway identity per relay. For each recipient in turn: its app is
 * CLOSED (as a phone that put the app away), every other relay's identity writes
 * to it, the app is opened and unlocked again, and every line must be there,
 * readable, once. Then the senders' ticks are read. MODE=online does the same
 * with every app open. ONLY=a,b limits the pairs; PAIRS=a>b,b>a names them.
 * MOVE=b:a makes b's person live on relay a first, give out their card there,
 * and then change relay to b by hand, the way a person does in Settings: the
 * others still hold the old card.
 *
 * It writes to the relays it is given: run it only against your own. No server
 * is named in this file. */
import fs from 'node:fs';
import { openApp, browser, identity, importIdentity, waitFor, PASS } from '../e2e/_chat-harness.mjs';

const fleet = Object.fromEntries(String(process.env.FLEET || '').split(',').filter(Boolean).map((item) => {
  const at = item.indexOf('=');
  return [item.slice(0, at).trim(), item.slice(at + 1).trim().replace(/\/+$/, '')];
}));
const names = String(process.env.ONLY || '').split(',').filter(Boolean);
const only = (names.length ? names : Object.keys(fleet)).filter((name) => fleet[name]);
if (only.length < 2) { console.error('Set FLEET=name=url,name=url (two relays at least).'); process.exit(2); }
const wanted = String(process.env.PAIRS || '').split(',').filter(Boolean);
const pairAsked = (a, b) => !wanted.length || wanted.includes(`${a}>${b}`);
const MODE = process.env.MODE || 'closed';
const moved = Object.fromEntries(String(process.env.MOVE || '').split(',').filter(Boolean).map((item) => item.split(':')));
const pageOrigin = (name) => fleet[moved[name] || name];
const WAIT_MS = Number(process.env.WAIT_MS || 150000);
const stamp = () => String(Date.now() % 1000000);
const cardField = (card) => { try { return JSON.parse(Buffer.from(String(card).split(':').slice(1).join(':'), 'base64').toString('utf8')); } catch { return {}; } };

const pages = {};
const cards = {};
const fps = {};
const frames = {};
const notes = {};
function watch(name, page) {
  frames[name] = frames[name] || [];
  notes[name] = notes[name] || [];
  page.on('websocket', (ws) => ws.on('framereceived', (f) => {
    try {
      const m = JSON.parse(f.payload);
      if (m.type === 'relay') frames[name].push({ at: Date.now(), from: String(m.fromFingerprint || m.payload?.fromFingerprint || '').slice(0, 8), type: m.payload?.type || '', cls: m.payload?.messageClass || '', relayId: Boolean(m.relayId) });
      if (m.type === 'error') notes[name].push(`relay error: ${m.reason}`);
    } catch (_error) { /* not JSON */ }
  }));
  page.on('console', (m) => { const t = m.text(); if (/warn|error/.test(m.type()) && !/TURN server|Failed to load resource|WebSocket connection to/.test(t)) notes[name].push(t.slice(0, 220)); });
}
const openChat = (name, otherFp) => pages[name].evaluate((key) => {
  const peer = findPeerByAnyKey(key);
  if (!peer) return false;
  chatState.activeConversationId = getConversationKey(peer);
  chatState.activePeerClientId = peer.clientId || '';
  setChatView('chats'); renderPeers(); renderActivePeer(); renderMessages();
  return true;
}, otherFp);
const say = async (name, toFp, text) => {
  await openChat(name, toFp);
  await pages[name].fill('#chatComposer', text);
  await pages[name].press('#chatComposer', 'Enter');
};
/* In any conversation: mail from somebody the device could not place would still count as "not where it belongs". */
const inbox = (name, fromFp, text) => pages[name].evaluate(([key, wantedText]) => {
  const peer = findPeerByAnyKey(key);
  const mine = peer ? (chatState.history[getConversationKey(peer)] || []) : [];
  const here = mine.filter((e) => e.direction === 'in' && e.text === wantedText).length;
  const anywhere = Object.values(chatState.history).flat().filter((e) => e.direction === 'in' && e.text === wantedText).length;
  const requests = Object.values(chatState.messageRequests || {}).length;
  return { here, anywhere, requests };
}, [fromFp, text]);
const ticks = (name, toFp, text) => pages[name].evaluate(([key, wantedText]) => {
  const e = Object.values(chatState.history).flat().find((x) => x.direction === 'out' && x.text === wantedText);
  return e ? `${e.status}${e.failureReason ? ` (${e.failureReason})` : ''}` : 'none';
}, [toFp, text]);
const connected = (name) => waitFor(pages[name], () => chatState.connected === true && chatState.ws?.readyState === 1 && Boolean(window.relayPinFor?.(window.chatServerOrigin?.())?.id), { timeoutMs: 90000 });
async function closeApp(name) {
  const context = pages[name].context();
  await pages[name].close({ runBeforeUnload: false });
  pages[name] = { context: () => context };
}
async function reopenApp(name) {
  const context = pages[name].context();
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  watch(name, page);
  await page.goto(`${pageOrigin(name)}/index.html`, { waitUntil: 'load', timeout: 120000 });
  await waitFor(page, () => Boolean(document.getElementById('unlockPassword')) && typeof window.unlockApp === 'function', { timeoutMs: 60000 });
  await page.waitForTimeout(1500);
  await page.evaluate((pass) => { const el = document.getElementById('unlockPassword'); el.value = pass; el.dispatchEvent(new Event('input', { bubbles: true })); window.unlockApp(); }, PASS);
  await waitFor(page, () => window.PoorijaApp?.state?.isLocked === false, { timeoutMs: 60000 });
  await page.evaluate(() => { document.getElementById('mobileInstallGate')?.classList.add('hidden'); window.switchTab?.('chat'); });
  pages[name] = page;
  const up = await waitFor(page, () => chatState.connected === true, { timeoutMs: 45000 });
  if (!up) await page.evaluate(() => document.getElementById('chatConnectBtn')?.click());
  await connected(name);
}

const rows = [];
try {
  for (const name of only) {
    pages[name] = await openApp(name, { origin: pageOrigin(name), relay: pageOrigin(name) });
    watch(name, pages[name]);
  }
  for (const name of only) if (!await connected(name)) console.log('NOT CONNECTED', name);
  for (const name of only) { cards[name] = await identity(pages[name]); fps[name] = cardField(cards[name]).fingerprint || ''; }
  for (const a of only) for (const b of only) if (a !== b && (pairAsked(a, b) || pairAsked(b, a))) { await importIdentity(pages[a], cards[b]); await pages[a].waitForTimeout(300); }
  await pages[only[0]].waitForTimeout(Number(process.env.SETTLE_MS || 8000));
  for (const name of Object.keys(moved)) {
    if (!pages[name]) continue;
    await pages[name].evaluate((relay) => {
      const el = document.getElementById('chatServerUrl');
      el.value = relay; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('chatConnectBtn')?.click();
    }, fleet[name]);
    const there = await waitFor(pages[name], (origin) => chatState.connected === true && String(window.chatServerOrigin?.() || '').startsWith(origin), { timeoutMs: 90000, arg: fleet[name] });
    console.log(`${name} moved from relay ${moved[name]} to ${name}: ${there ? 'connected' : 'NOT CONNECTED'}`);
    await pages[name].waitForTimeout(Number(process.env.MOVE_SETTLE_MS || 10000));
  }

  if (process.env.WARM) {
    /* A conversation that already has history, as real contacts do. */
    for (const a of only) for (const b of only) if (a !== b && pairAsked(a, b)) { const text = `warm-${a}-${b}-${stamp()}`; await say(a, fps[b], text); await waitFor(pages[b], (t) => Object.values(chatState.history).flat().some((e) => e.text === t), { timeoutMs: 60000, arg: text }); }
    console.log('warmed');
  }

  for (const to of only) {
    const senders = only.filter((from) => from !== to && pairAsked(from, to));
    if (!senders.length) continue;
    if (MODE === 'closed') { await closeApp(to); await pages[senders[0]].waitForTimeout(4000); }
    const sent = {};
    for (const from of senders) { sent[from] = `msg-${from}-to-${to}-${stamp()}`; await say(from, fps[to], sent[from]); await pages[from].waitForTimeout(900); }
    if (MODE === 'closed') {
      await pages[senders[0]].waitForTimeout(Number(process.env.AWAY_MS || 20000));
      for (const from of senders) console.log(`  while away ${from}→${to}: sender shows ${await ticks(from, fps[to], sent[from])}`);
      await reopenApp(to);
    }
    const started = Date.now();
    const got = {};
    while (Date.now() - started < WAIT_MS && Object.keys(got).length < senders.length) {
      for (const from of senders) { if (got[from]) continue; const seen = await inbox(to, fps[from], sent[from]); if (seen.anywhere) got[from] = { ...seen, ms: Date.now() - started }; }
      await pages[to].waitForTimeout(1500);
    }
    for (const from of senders) await openChat(to, fps[from]).then(() => pages[to].waitForTimeout(900));
    await pages[to].waitForTimeout(6000);
    for (const from of senders) {
      const final = await inbox(to, fps[from], sent[from]);
      const status = await ticks(from, fps[to], sent[from]);
      const ok = final.here === 1 && final.anywhere === 1;
      rows.push({ from, to, mode: MODE, ok, here: final.here, anywhere: final.anywhere, ms: got[from]?.ms ?? -1, sender: status });
      console.log(`${ok ? 'PASS' : 'FAIL'} ${from}→${to} [${MODE}] arrived ${final.here} (anywhere ${final.anywhere}) after ${got[from]?.ms ?? '-'}ms; sender ${status}`);
      if (!ok) {
        console.log('     sender notes:', JSON.stringify((notes[from] || []).slice(-6)));
        console.log('     recipient notes:', JSON.stringify((notes[to] || []).slice(-8)));
        console.log('     recipient frames from this sender:', JSON.stringify((frames[to] || []).filter((f) => f.from === fps[from].slice(0, 8)).slice(-8)));
        console.log('     route at sender:', JSON.stringify(await pages[from].evaluate((key) => { const p = findPeerByAnyKey(key); return { status: p?.status, transit: typeof transitRouteFor === 'function' ? (transitRouteFor(p)?.id || '').slice(0, 12) : null, home: (p?.relayId || p?.homeRelay?.id || '').slice(0, 12) }; }, fps[to])));
      }
    }
  }
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 1));
  const bad = rows.filter((r) => !r.ok);
  console.log(`\n===== ${bad.length} failed of ${rows.length} =====`);
  process.exitCode = bad.length ? 1 : 0;
} finally {
  await browser.close();
}
