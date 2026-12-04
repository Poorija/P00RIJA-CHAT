/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* sw.js run in a sandbox, with only the browser facilities under it replaced,
 * so a test can push a payload at it and read the notification it would show.
 * Used by noticehints.mjs and crossrelaynotice.mjs. */
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SW = fileURLToPath(new URL('../../sw.js', import.meta.url));

/* The worker, with a notification list and an IndexedDB the test fills. */
export function loadWorker(record) {
  const handlers = new Map();
  const shown = [];
  const self = {
    location: new URL('https://example.test/index.html'),
    addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
    skipWaiting() {},
    crypto: webcrypto,
    clients: { matchAll: async () => [{ visibilityState: 'hidden', focused: false, url: 'https://example.test/index.html', postMessage() {} }] },
    registration: {
      async showNotification(title, options) { shown.push({ title, ...options }); },
      async getNotifications() { return []; },
    },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/124.0 Safari/537.36' },
    indexedDB: record === undefined ? undefined : {
      open() {
        const request = {};
        queueMicrotask(() => {
          request.result = {
            createObjectStore() {},
            close() {},
            /* The worker reads every record (one per chat account, sw.js
               readNoticeKeys); this one is stored under the name earlier
               versions used, which the worker still reads. */
            transaction: () => ({ objectStore: () => {
              const answer = (value) => { const req = {}; queueMicrotask(() => { req.result = value; req.onsuccess?.(); }); return req; };
              return {
                get: () => answer(record),
                getAllKeys: () => answer(record ? ['keys'] : []),
                getAll: () => answer(record ? [record] : []),
              };
            } }),
          };
          request.onsuccess?.();
        });
        return request;
      },
    },
    caches: { open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => undefined }), keys: async () => [], delete: async () => true },
  };
  const sandbox = { self, caches: self.caches, fetch: async () => { throw new Error('offline'); }, URL, console, setTimeout, clearTimeout, Promise, Response: class {}, Request: class {}, TextDecoder, TextEncoder, atob: (text) => Buffer.from(text, 'base64').toString('binary') };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(SW, 'utf8'), sandbox, { filename: 'sw.js' });
  return {
    shown,
    push: async (payload) => {
      const waits = [];
      for (const fn of handlers.get('push') || []) fn({ data: { json: () => payload, text: () => JSON.stringify(payload) }, waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    },
  };
}
export const aes = (raw, usages) => webcrypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
/* The notification the worker shows for one push. */
export async function said(record, hint, lang = 'en', extra = {}) {
  const worker = loadWorker(record);
  await worker.push({ title: 'P00RIJA Chat', body: 'Encrypted chat update received.', tag: 'poorija-chat', url: './index.html#chat', ...extra, lang, hint });
  return worker.shown[0];
}
