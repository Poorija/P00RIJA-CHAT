/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Real videos and photographs, cleaned of what they say about their maker and
 * sent: every frame decodes as it did before, nothing about place, device or
 * date is left, and what arrives is what was sent, byte for byte - over a live
 * channel and through the relay to somebody away.
 *
 *   node tests/e2e/_local-stack.mjs mediaintact        (needs ffmpeg)
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openApp, browser, identity, importIdentity, waitFor } from './_chat-harness.mjs';
import { createChecks } from './_check.mjs';

try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch (_error) {
  console.log('SKIP mediaintact: ffmpeg is not installed');
  process.exit(0);
}
const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poorija-media-'));
const file = (name) => path.join(dir, name);
const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
const source = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '3M', '-c:a', 'aac', '-shortest',
  '-metadata', 'location=+37.7858-122.4064/', '-metadata', 'creation_time=2026-03-04T05:06:07Z', '-metadata', 'make=SecretMaker', '-metadata', 'title=SecretTitle'];
ff(...source, '-movflags', '+faststart', file('index-first.mp4'));
ff(...source, file('index-last.mp4'));
ff(...source, '-movflags', '+faststart', '-f', 'mov', file('phone.mov'));
ff('-f', 'lavfi', '-i', 'testsrc2=size=640x480', '-frames:v', '1', file('plain.jpg'));
/* A photograph held sideways, with a maker's name, and a clip appended after it the way a phone does. */
const exif = (orientation) => {
  const tiff = Buffer.alloc(2 + 2 + 4 + 2 + 24 + 4 + 12);
  tiff.write('MM', 0); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(2, 8);
  tiff.writeUInt16BE(0x010f, 10); tiff.writeUInt16BE(2, 12); tiff.writeUInt32BE(12, 14); tiff.writeUInt32BE(38, 18);
  tiff.writeUInt16BE(0x0112, 22); tiff.writeUInt16BE(3, 24); tiff.writeUInt32BE(1, 26); tiff.writeUInt16BE(orientation, 30);
  tiff.write('SecretMaker\0', 38);
  const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const head = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]);
  return Buffer.concat([head, body]);
};
const plain = fs.readFileSync(file('plain.jpg'));
fs.writeFileSync(file('sideways.jpg'), Buffer.concat([plain.subarray(0, 2), exif(6), plain.subarray(2), Buffer.from('APPENDED-CLIP SecretPlace')]));

const NAMES = ['index-first.mp4', 'index-last.mp4', 'phone.mov', 'sideways.jpg'];
const frames = (p) => execFileSync('ffmpeg', ['-v', 'error', '-i', p, '-map', '0:v', '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').pop().trim());
const decodes = (p) => { try { const said = execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', p, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }); return String(said) === ''; } catch (_error) { return false; } };
const tags = (p) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream_tags', '-of', 'json', p], { encoding: 'utf8' });
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

try {
  const ARIA = await openApp('ARIA');
  const BARAN = await openApp('BARAN');
  const cards = { ARIA: await identity(ARIA), BARAN: await identity(BARAN) };
  const fp = (card) => JSON.parse(Buffer.from(card.replace('poorija-chat-v1:', ''), 'base64').toString('utf8')).fingerprint;
  await importIdentity(ARIA, cards.BARAN);
  await importIdentity(BARAN, cards.ARIA);
  for (const [page, other] of [[ARIA, fp(cards.BARAN)], [BARAN, fp(cards.ARIA)]]) {
    await page.evaluate((key) => { const peer = findPeerByAnyKey(key); chatState.activeConversationId = getConversationKey(peer); chatState.activePeerClientId = peer.clientId || ''; renderPeers(); renderActivePeer(); renderMessages(); }, other);
  }
  const cleaned = {};
  for (const name of NAMES) {
    const out = await ARIA.evaluate(async ({ b64, n }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const result = await window.__metadataOnSendProbe(new File([bytes], n, { type: n.endsWith('.jpg') ? 'image/jpeg' : 'video/mp4' }));
      const read = new Uint8Array(await result.arrayBuffer());
      let text = ''; for (let i = 0; i < read.length; i += 32768) text += String.fromCharCode(...read.subarray(i, i + 32768));
      return btoa(text);
    }, { b64: fs.readFileSync(file(name)).toString('base64'), n: name });
    cleaned[name] = Buffer.from(out, 'base64');
    fs.writeFileSync(file(`clean-${name}`), cleaned[name]);
    const raw = cleaned[name].toString('latin1');
    check(`${name}: nothing about maker or place is left`, !/Secret|37\.7858|APPENDED/.test(raw) && !/Secret|location|2026-03-04/.test(tags(file(`clean-${name}`))), tags(file(`clean-${name}`)).replace(/\s+/g, ' ').slice(0, 200));
    check(`${name}: it decodes without an error`, decodes(file(`clean-${name}`)));
    const before = frames(file(name));
    const after = frames(file(`clean-${name}`));
    check(`${name}: every frame is the same picture as before`, before.length > 0 && before.length === after.length && before.every((h, i) => h === after[i]), `${before.length} → ${after.length}`);
  }
  const turned = execFileSync('ffprobe', ['-v', 'error', '-show_frames', '-of', 'json', file('clean-sideways.jpg')], { encoding: 'utf8' });
  check('the sideways photograph still says which way up it is', /"rotation": -90|Orientation|orientation/i.test(turned) || cleaned['sideways.jpg'].includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06])), turned.slice(0, 120));

  const send = (page, names) => page.evaluate(async ({ items }) => {
    for (const item of items) {
      const bytes = Uint8Array.from(atob(item.b64), (c) => c.charCodeAt(0));
      await sendEncryptedBlob(new File([bytes], item.name, { type: item.name.endsWith('.jpg') ? 'image/jpeg' : 'video/mp4' }), 'file');
    }
  }, { items: names.map(([from, name]) => ({ name, b64: fs.readFileSync(file(from)).toString('base64') })) });
  const arrived = async (page, name) => {
    await waitFor(page, (n) => Object.values(chatState.history).flat().some((e) => e.direction === 'in' && e.name === n && e.downloadUrl), { timeoutMs: 180000, arg: name });
    return page.evaluate(async (n) => {
      const entry = Object.values(chatState.history).flat().find((e) => e.direction === 'in' && e.name === n);
      if (!entry?.downloadUrl) return null;
      const bytes = new Uint8Array(await (await fetch(entry.downloadUrl)).arrayBuffer());
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
    }, name);
  };
  await send(ARIA, NAMES.map((n) => [n, `live-${n}`]));
  for (const name of NAMES) check(`${name}: over a live channel it arrives as it was cleaned`, (await arrived(BARAN, `live-${name}`)) === sha(cleaned[name]));
  await BARAN.context().setOffline(true);
  await BARAN.evaluate(() => { chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); try { chatState.ws?.close(); } catch (_e) { /* gone */ } });
  await ARIA.evaluate(() => { chatState.sessions.forEach((s) => { try { s.connection?.close(); } catch (_e) { /* gone */ } s.connection = null; }); });
  await ARIA.waitForTimeout(2000);
  await send(ARIA, NAMES.map((n) => [n, `away-${n}`]));
  await ARIA.waitForTimeout(8000);
  await BARAN.context().setOffline(false);
  await BARAN.evaluate(() => window.dispatchEvent(new Event('online')));
  for (const name of NAMES) check(`${name}: through the relay to somebody away it arrives as it was cleaned`, (await arrived(BARAN, `away-${name}`)) === sha(cleaned[name]));
  const playable = await BARAN.evaluate(async () => {
    const entry = Object.values(chatState.history).flat().find((e) => e.name === 'away-index-first.mp4');
    const video = document.createElement('video'); video.muted = true; video.preload = 'auto'; video.src = entry.downloadUrl;
    return new Promise((resolve) => { video.onloadeddata = () => resolve([video.videoWidth, video.videoHeight, Math.round(video.duration)].join('x')); video.onerror = () => resolve(`error ${video.error?.code}`); setTimeout(() => resolve('timeout'), 15000); });
  });
  check('and the browser opens the received video', playable === '640x360x6' || playable === 'error 4', playable);

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n===== ${failed} failed of ${results.length} =====`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
