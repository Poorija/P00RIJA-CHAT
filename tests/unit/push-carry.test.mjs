/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* The rules a relay follows when it hands a push it cannot deliver to another
   relay of its family (scripts/lib/push-carry.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const carry = require('../../scripts/lib/push-carry.js');

test('only "could not reach it" is carried, never the service\'s own answer', () => {
  assert.equal(carry.unreachableError(Object.assign(new Error('x'), { name: 'TimeoutError' })), true);
  assert.equal(carry.unreachableError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })), true);
  assert.equal(carry.unreachableError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), true);
  assert.equal(carry.unreachableError(Object.assign(new Error('gone'), { statusCode: 410 })), false);
  assert.equal(carry.unreachableError(Object.assign(new Error('bad'), { statusCode: 400, code: 'ETIMEDOUT' })), false);
  assert.equal(carry.unreachableError(new Error('connect ETIMEDOUT said in words only')), false);
  assert.equal(carry.unreachableError(new Error('Socket timeout')), true);
  assert.equal(carry.unreachableError(null), false);
});

test('hosts named in CHAT_PUSH_CARRY_HOSTS are carried at once, subdomains too', () => {
  const hosts = carry.parseCarryHosts(' ntfy.sh, Example.ORG ,,');
  assert.deepEqual([...hosts], ['ntfy.sh', 'example.org']);
  assert.equal(carry.carriedFirst('https://ntfy.sh/upAbc', hosts), true);
  assert.equal(carry.carriedFirst('https://push.example.org/x', hosts), true);
  assert.equal(carry.carriedFirst('https://notntfy.sh/x', hosts), false);
  assert.equal(carry.carriedFirst('https://fcm.googleapis.com/x', hosts), false);
  assert.equal(carry.carriedFirst('not a url', hosts), false);
  assert.equal(carry.carriedFirst('https://ntfy.sh/x', new Set()), false);
});

test('a carried request keeps only push headers and a bounded body', () => {
  const request = carry.carryRequest({
    endpoint: 'https://ntfy.sh/upAbc',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: 60, Authorization: 'vapid t=a, k=b', Cookie: 'no', Host: 'evil' },
    body: Buffer.from([1, 2, 3]),
  });
  assert.equal(request.type, 'push-carry');
  assert.deepEqual(Object.keys(request.headers).sort(), ['authorization', 'content-encoding', 'content-type', 'ttl']);
  assert.equal(Buffer.from(request.body, 'base64').length, 3);
  assert.equal(carry.carryRequest({ endpoint: 'file:///etc/passwd', body: 'x' }), null);
  assert.equal(carry.carryRequest({ endpoint: 'https://ntfy.sh/x', body: Buffer.alloc(carry.CARRY_BODY_LIMIT + 1) }), null);
});

test('the carrier reads it through the same filter', () => {
  const sent = carry.carryRequest({ endpoint: 'https://ntfy.sh/upAbc', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
  const read = carry.readCarryRequest({ ...sent, headers: { ...sent.headers, 'x-forwarded-for': '1.2.3.4' } });
  assert.equal(read.endpoint, 'https://ntfy.sh/upAbc');
  assert.deepEqual(read.headers, { 'content-type': 'application/json' });
  assert.equal(read.body.toString('utf8'), '{"a":1}');
  assert.equal(carry.readCarryRequest({ type: 'other', body: '' }), null);
  assert.equal(carry.readCarryRequest({ type: 'push-carry', endpoint: 'gopher://x', body: '' }), null);
});

test('the carrier\'s answer is a status and nothing else', () => {
  assert.deepEqual(carry.carryAnswer({ type: 'push-carried', status: 201, extra: 'x' }), { type: 'push-carried', status: 201 });
  assert.deepEqual(carry.carryAnswer({ type: 'push-carried', status: 'abc' }), { type: 'push-carried', status: 0 });
  assert.equal(carry.carryAnswer({ type: 'queued' }), null);
});
