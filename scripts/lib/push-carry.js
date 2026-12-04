/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
'use strict';

/* A push one relay of the family cannot deliver, carried by another.
 *
 * Some networks cannot reach some push services at all: one of the Iranian
 * relays times out on every connection to ntfy.sh, over IPv4 and IPv6, while
 * Apple's and Google's answer. A phone whose relay is that one was never woken
 * while the app was closed, and nothing anywhere said so beyond one log line.
 *
 * The relay that cannot reach the service still builds the request itself, so
 * nothing new is handed over: a Web Push request is already encrypted to the
 * device and signed with this relay's VAPID key, and a UnifiedPush body is the
 * same sealed hint and fixed wording the distributor would have seen. The
 * carrying relay learns the endpoint and the size of a ciphertext, and posts
 * the bytes unchanged. Only relays of the operator's own signed directory may
 * ask, the carrier never carries again (no loops), and it checks the endpoint
 * the way it checks its own subscribers' (public addresses only).
 *
 * The rules live here so they can be read and tested without a server. */

/* Headers a carried request may take, all of them parts of RFC 8030/8291/8292
   or a plain JSON post. Anything else is dropped, never forwarded. */
const CARRY_HEADERS = ['content-type', 'content-encoding', 'ttl', 'urgency', 'topic', 'authorization', 'crypto-key', 'encryption'];
/* A push body is at most about 4 KB; the encrypted form adds a little. */
const CARRY_BODY_LIMIT = 8192;

/* Errors that mean "the service could not be reached from here", as opposed
   to an answer from it. Only these are worth asking another relay about: a 404
   or a 410 is the service's word that the endpoint is gone, wherever it is
   asked from. */
const NETWORK_CODES = new Set([
  'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'EPIPE', 'ECONNABORTED',
]);
function unreachableError(error) {
  if (!error) return false;
  if (Number.isInteger(error.statusCode) && error.statusCode > 0) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  const code = error.code || error.cause?.code || '';
  if (NETWORK_CODES.has(code)) return true;
  /* web-push destroys a request that ran out of time with exactly this, and
     no code. Any other message alone is not trusted. */
  return error.message === 'Socket timeout';
}

/* CHAT_PUSH_CARRY_HOSTS=ntfy.sh,example.org: hosts this relay is known not to
   reach, carried at once instead of waiting ten seconds for a timeout first. */
function parseCarryHosts(value) {
  return new Set(String(value || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));
}
function hostOf(endpoint) {
  try { return new URL(endpoint).hostname.toLowerCase(); } catch (_error) { return ''; }
}
function carriedFirst(endpoint, hosts) {
  const host = hostOf(endpoint);
  if (!host || !hosts?.size) return false;
  for (const name of hosts) if (host === name || host.endsWith(`.${name}`)) return true;
  return false;
}

/* What goes to the carrier: method fixed to POST, headers lower-cased and
   filtered, body as base64. Returns null for anything that is not a push. */
function carryRequest({ endpoint, headers = {}, body }) {
  let url;
  try { url = new URL(String(endpoint || '')); } catch (_error) { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  if (bytes.length > CARRY_BODY_LIMIT) return null;
  const kept = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = String(name).toLowerCase();
    if (CARRY_HEADERS.includes(lower) && value !== undefined && value !== null) kept[lower] = String(value).slice(0, 2048);
  }
  return { type: 'push-carry', endpoint: url.href, headers: kept, body: bytes.toString('base64') };
}

/* The carrier's reading of one: the same filter again, since it is another
   relay's word. */
function readCarryRequest(inner) {
  if (inner?.type !== 'push-carry' || typeof inner.body !== 'string') return null;
  let body;
  try { body = Buffer.from(inner.body, 'base64'); } catch (_error) { return null; }
  const request = carryRequest({ endpoint: inner.endpoint, headers: inner.headers, body });
  if (!request) return null;
  return { endpoint: request.endpoint, headers: request.headers, body };
}

/* The answer a carrier gives, rebuilt field by field on the way back. */
function carryAnswer(answer) {
  if (answer?.type !== 'push-carried') return null;
  const status = Number(answer.status);
  return { type: 'push-carried', status: Number.isInteger(status) && status >= 0 && status < 600 ? status : 0 };
}

module.exports = {
  CARRY_HEADERS, CARRY_BODY_LIMIT,
  unreachableError, parseCarryHosts, carriedFirst, carryRequest, readCarryRequest, carryAnswer,
};
