/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
'use strict';

/* Waking the installed apps while they are closed: FCM for Android, APNs for iOS.
 *
 * Android's own route (UnifiedPush, a distributor such as ntfy) keeps Google out
 * of the path, but several phone makers (Xiaomi, Huawei, Oppo...) stop a closed
 * app's receivers, so a closed app was never woken there; iOS has no route but
 * Apple's. These two are what reach a closed app on those phones. What they carry
 * is the same as every other push from this relay: that something arrived, in the
 * device's language, never who sent it or what it says (scripts/lib/push-wording.js).
 *
 * Off until the operator gives the relay the credentials, which only the app's
 * publisher can create (a Firebase project for com.p00rija.chat, an APNs key of
 * the Apple developer account). Put them in the relay's data directory:
 *
 *   push/fcm-service-account.json   the Firebase service account (JSON key)
 *   push/apns.p8                    the APNs authentication key
 *   push/apns.json                  {"keyId": "...", "teamId": "...", "topic": "com.p00rija.chat"}
 *
 * or name them with CHAT_FCM_SERVICE_ACCOUNT, CHAT_APNS_KEY_PATH, CHAT_APNS_KEY_ID,
 * CHAT_APNS_TEAM_ID and CHAT_APNS_TOPIC. Nothing new is installed: the tokens are
 * signed with node:crypto and APNs is spoken over node:http2. */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http2 = require('http2');

const b64url = (input) => Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_error) { return null; }
}

function createNativePush({ pushDir = path.join('.', 'push'), env = process.env, log = console } = {}) {
  const fcmFile = env.CHAT_FCM_SERVICE_ACCOUNT || path.join(pushDir, 'fcm-service-account.json');
  const apnsKeyFile = env.CHAT_APNS_KEY_PATH || path.join(pushDir, 'apns.p8');

  let fcmAccount = null;
  let apnsKey = null;
  let apnsKeyId = '';
  let apnsTeamId = '';
  let apnsTopic = 'com.p00rija.chat';

  function load() {
    const account = readJson(fcmFile);
    fcmAccount = account && account.client_email && account.private_key && account.project_id ? account : null;
    const apnsJson = readJson(path.join(pushDir, 'apns.json')) || {};
    apnsKeyId = String(env.CHAT_APNS_KEY_ID || apnsJson.keyId || '').trim();
    apnsTeamId = String(env.CHAT_APNS_TEAM_ID || apnsJson.teamId || '').trim();
    apnsTopic = String(env.CHAT_APNS_TOPIC || apnsJson.topic || 'com.p00rija.chat').trim();
    try { apnsKey = apnsKeyId && apnsTeamId ? crypto.createPrivateKey(fs.readFileSync(apnsKeyFile, 'utf8')) : null; } catch (_error) { apnsKey = null; }
  }
  load();
  if (fcmAccount) log.log(`[Push] FCM is on for project ${fcmAccount.project_id}.`);
  if (apnsKey) log.log(`[Push] APNs is on for ${apnsTopic}.`);

  /* ---- FCM (HTTP v1) ---- */
  let fcmToken = { value: '', until: 0 };
  async function fcmAccessToken() {
    if (fcmToken.value && Date.now() < fcmToken.until) return fcmToken.value;
    const now = Math.floor(Date.now() / 1000);
    const tokenUri = fcmAccount.token_uri || 'https://oauth2.googleapis.com/token';
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
      iss: fcmAccount.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    }));
    const signature = crypto.createSign('RSA-SHA256').update(`${header}.${claims}`).sign(fcmAccount.private_key);
    const response = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(signature)}` }),
      signal: AbortSignal.timeout(10000),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok || !answer.access_token) throw new Error(`FCM sign-in refused (${response.status} ${answer.error || ''})`);
    fcmToken = { value: answer.access_token, until: Date.now() + Math.max(60, Number(answer.expires_in || 3600) - 300) * 1000 };
    return fcmToken.value;
  }
  /* A notification message: Android shows it from the system even when the app
     is not running at all, and the app (PushService.kt) shows the same when it
     is in front. One tag per kind, so a burst stays one notice. */
  async function sendFcm(token, { title, body, tag, kind, lang, ttlSeconds, urgent, hint, ack, au }) {
    if (!fcmAccount) throw Object.assign(new Error('FCM is not configured on this relay'), { statusCode: 0 });
    const access = await fcmAccessToken();
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmAccount.project_id)}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        /* A data message: the app's own service (PushService.kt) is started for
           it, closed or not, and builds the notice itself, so a sealed hint can
           be opened into the sender's name and the line the person asked for. */
        message: {
          token,
          data: {
            title: String(title || ''),
            body: String(body || ''),
            kind: String(kind || 'chat'),
            lang: String(lang || 'en'),
            tag: String(tag || 'poorija-chat'),
            ...(hint ? { hint: JSON.stringify(hint) } : {}),
            ...(ack ? { ack: String(ack) } : {}),
            ...(ack && au ? { au: String(au) } : {}),
          },
          android: {
            priority: urgent ? 'HIGH' : 'NORMAL',
            ttl: `${Math.max(0, Math.round(ttlSeconds || 86400))}s`,
            collapse_key: String(tag || 'poorija-chat'),
          },
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) return;
    const answer = await response.json().catch(() => ({}));
    const status = String(answer?.error?.status || '');
    const detail = JSON.stringify(answer?.error || '');
    const error = new Error(`FCM answered ${response.status} ${status}`);
    /* The token is gone (app removed, data cleared): 410 to the caller, which
       drops the row as it does for every other dead endpoint. */
    error.statusCode = (response.status === 404 || status === 'NOT_FOUND' || /UNREGISTERED/.test(detail)
      || (response.status === 400 && /registration token/i.test(detail))) ? 410 : response.status;
    if (response.status === 401) fcmToken = { value: '', until: 0 };
    throw error;
  }

  /* ---- APNs (HTTP/2, token authentication) ---- */
  let apnsJwt = { value: '', until: 0 };
  function apnsBearer() {
    if (apnsJwt.value && Date.now() < apnsJwt.until) return apnsJwt.value;
    const header = b64url(JSON.stringify({ alg: 'ES256', kid: apnsKeyId }));
    const claims = b64url(JSON.stringify({ iss: apnsTeamId, iat: Math.floor(Date.now() / 1000) }));
    const signature = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: apnsKey, dsaEncoding: 'ieee-p1363' });
    /* Apple refuses a token older than an hour and one renewed more than every
       twenty minutes; fifty minutes sits between. */
    apnsJwt = { value: `${header}.${claims}.${b64url(signature)}`, until: Date.now() + 50 * 60 * 1000 };
    return apnsJwt.value;
  }
  const apnsSessions = new Map();
  function apnsSession(host) {
    const existing = apnsSessions.get(host);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = http2.connect(`https://${host}`);
    session.on('error', () => apnsSessions.delete(host));
    session.on('close', () => apnsSessions.delete(host));
    session.setTimeout(10 * 60 * 1000, () => session.close());
    session.unref?.();
    apnsSessions.set(host, session);
    return session;
  }
  function sendApns(token, sandbox, { title, body, tag, kind, ttlSeconds, urgent }) {
    if (!apnsKey) return Promise.reject(Object.assign(new Error('APNs is not configured on this relay'), { statusCode: 0 }));
    const host = sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    const payload = JSON.stringify({ aps: { alert: { title, body }, sound: 'default', 'thread-id': String(tag || 'poorija-chat') }, kind: String(kind || 'chat') });
    return new Promise((resolve, reject) => {
      let request;
      try {
        request = apnsSession(host).request({
          ':method': 'POST',
          ':path': `/3/device/${token}`,
          authorization: `bearer ${apnsBearer()}`,
          'apns-topic': apnsTopic,
          'apns-push-type': 'alert',
          'apns-priority': urgent ? '10' : '5',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + Math.max(0, Math.round(ttlSeconds || 86400))),
          'apns-collapse-id': String(tag || 'poorija-chat').slice(0, 64),
          'content-type': 'application/json',
        });
      } catch (error) { reject(error); return; }
      let status = 0;
      let text = '';
      request.setTimeout(10000, () => { request.close(http2.constants.NGHTTP2_CANCEL); reject(new Error('APNs did not answer')); });
      request.on('response', (headers) => { status = Number(headers[':status']) || 0; });
      request.on('data', (chunk) => { text += chunk; });
      request.on('end', () => {
        if (status === 200) { resolve(); return; }
        let reason = '';
        try { reason = JSON.parse(text).reason || ''; } catch (_error) { reason = text.slice(0, 80); }
        const error = new Error(`APNs answered ${status} ${reason}`);
        error.statusCode = (status === 410 || ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(reason)) ? 410 : status;
        if (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken') apnsJwt = { value: '', until: 0 };
        reject(error);
      });
      request.on('error', reject);
      request.end(payload);
    });
  }

  return {
    status: () => ({ fcm: Boolean(fcmAccount), apns: Boolean(apnsKey) }),
    reload: load,
    sendFcm,
    sendApns,
  };
}

/* What a stored row for each looks like: the token, nothing about the person. */
const FCM_TOKEN = /^[A-Za-z0-9_:\-.]{20,4096}$/;
const APNS_TOKEN = /^[0-9a-f]{64,200}$/;
function sanitizeNativeToken(type, value) {
  const token = String(value || '').trim();
  if (type === 'fcm') return FCM_TOKEN.test(token) ? token : '';
  if (type === 'apns') return APNS_TOKEN.test(token.toLowerCase()) ? token.toLowerCase() : '';
  return '';
}

module.exports = { createNativePush, sanitizeNativeToken };
