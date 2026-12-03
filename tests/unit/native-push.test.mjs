/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* scripts/lib/native-push.js: FCM and APNs for the installed apps while closed.
 * Off without credentials; with a service account it signs in with a token signed by that account, sends a
 * notification message carrying only the generic notice, and reads an unregistered token as gone (410); an APNs key
 * turns APNs on and its request is signed with ES256; tokens are checked before they are kept.
 *   node --test tests/unit/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createNativePush, sanitizeNativeToken } = require('../../scripts/lib/native-push.js');
const quiet = { log() {} };

test('off until the credentials are there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-'));
  const push = createNativePush({ pushDir: dir, log: quiet });
  assert.deepEqual(push.status(), { fcm: false, apns: false });
  await assert.rejects(push.sendFcm('x'.repeat(40), {}), (error) => error.statusCode === 0);
  await assert.rejects(push.sendApns('a'.repeat(64), false, {}), (error) => error.statusCode === 0);
});

test('FCM: signed sign-in, generic notice, a dead token reads as gone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-'));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const seen = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/token') { seen.assertion = new URLSearchParams(body).get('assertion'); res.end(JSON.stringify({ access_token: 'AT', expires_in: 3600 })); return; }
      seen.auth = req.headers.authorization;
      seen.body = JSON.parse(body);
      if (seen.body.message.token.startsWith('dead')) { res.statusCode = 404; res.end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } })); return; }
      res.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  fs.writeFileSync(path.join(dir, 'fcm-service-account.json'), JSON.stringify({ project_id: 'p1', client_email: 'a@b', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `http://127.0.0.1:${port}/token` }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => realFetch(String(url).replace('https://fcm.googleapis.com', `http://127.0.0.1:${port}`), options);
  try {
    const push = createNativePush({ pushDir: dir, log: quiet });
    assert.equal(push.status().fcm, true);
    await push.sendFcm('tok'.repeat(10), { title: 'P00RIJA Chat', body: 'Encrypted chat update received.', tag: 'poorija-chat', kind: 'chat', lang: 'en', ttlSeconds: 86400, urgent: true });
    const [header, claims, signature] = seen.assertion.split('.');
    const verified = crypto.createVerify('RSA-SHA256').update(`${header}.${claims}`)
      .verify(crypto.createPublicKey(privateKey), Buffer.from(signature.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
    assert.ok(verified);
    assert.match(JSON.parse(Buffer.from(claims, 'base64')).scope, /firebase\.messaging/);
    assert.equal(seen.auth, 'Bearer AT');
    const message = seen.body.message;
    assert.equal(message.android.priority, 'HIGH');
    assert.equal(message.android.notification.channel_id, 'poorija_messages');
    assert.deepEqual(Object.keys(message.notification).sort(), ['body', 'title']);
    await assert.rejects(push.sendFcm('dead'.repeat(10), { title: 'T', body: 'B' }), (error) => error.statusCode === 410);
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }
});

test('APNs: a key turns it on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-'));
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(path.join(dir, 'apns.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(path.join(dir, 'apns.json'), JSON.stringify({ keyId: 'KEY1234567', teamId: 'TEAM123456' }));
  assert.equal(createNativePush({ pushDir: dir, log: quiet }).status().apns, true);
});

test('tokens are checked before they are kept', () => {
  assert.equal(sanitizeNativeToken('fcm', 'abc'), '');
  assert.equal(sanitizeNativeToken('fcm', 'x'.repeat(40)), 'x'.repeat(40));
  assert.equal(sanitizeNativeToken('apns', 'A'.repeat(64)), 'a'.repeat(64));
  assert.equal(sanitizeNativeToken('apns', 'zz'), '');
  assert.equal(sanitizeNativeToken('webpush', 'x'.repeat(40)), '');
});
