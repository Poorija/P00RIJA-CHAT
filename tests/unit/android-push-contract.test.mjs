/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* What the Android app must say to a UnifiedPush distributor for a notice to
 * reach it while it is closed. Each line here was found missing on an Android
 * emulator with ntfy (2026-12-04), and none of it shows in a browser suite:
 *   - the message body is the extra "bytesMessage" (the spec's name, what ntfy
 *     sends); reading only "bytes" lost every body;
 *   - an exported service answering org.unifiedpush.android.connector.RAISE_TO_FOREGROUND
 *     (AND_3): the distributor binds it before sending, which starts an app the
 *     system stopped (force-stop, or a swipe on phones that stop apps) — without
 *     it Android dropped the broadcast and nothing was shown;
 *   - R8 must keep the classes the system and Rust reach by name.
 *   node --test tests/unit/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const app = path.join(root, 'src-tauri/gen/android/app');
const read = (rel) => fs.readFileSync(path.join(app, rel), 'utf8');
const kotlin = read('src/main/java/com/p00rija/chat/UnifiedPush.kt');
const manifest = read('src/main/AndroidManifest.xml');
const proguard = read('proguard-rules.pro');

test('the receiver reads the body under the name distributors send it', () => {
  assert.match(kotlin, /getByteArrayExtra\("bytesMessage"\)/);
});

test('a raise-to-foreground service is exported for the distributor to bind', () => {
  assert.match(kotlin, /class RaiseToForegroundService\s*:\s*android\.app\.Service\(\)/);
  const block = manifest.match(/<service[^>]*\.RaiseToForegroundService"[\s\S]*?<\/service>/);
  assert.ok(block, 'service declared in the manifest');
  assert.match(block[0], /android:exported="true"/);
  assert.match(block[0], /org\.unifiedpush\.android\.connector\.RAISE_TO_FOREGROUND/);
});

test('the receiver stays exported and listens for messages', () => {
  const block = manifest.match(/<receiver[^>]*\.UnifiedPushReceiver"[\s\S]*?<\/receiver>/);
  assert.ok(block);
  assert.match(block[0], /android:exported="true"/);
  assert.match(block[0], /org\.unifiedpush\.android\.connector\.MESSAGE/);
});

test('R8 keeps what is reached by name', () => {
  for (const name of ['UnifiedPush', 'UnifiedPushReceiver', 'RaiseToForegroundService', 'NoticeHint', 'PushService', 'ScreenGuard']) {
    assert.match(proguard, new RegExp(`-keep class com\\.p00rija\\.chat\\.${name} \\{ \\*; \\}`), name);
  }
});

/* An app alive in the background gets the message over its connection AND a
   push (the relay pushes whenever the app says it is away). Its own notice goes
   into the same stack as the pushed one, so one updates the other. */
test('the app\'s own notice shares the pushed notice\'s stack', () => {
  const hint = read('src/main/java/com/p00rija/chat/NoticeHint.kt');
  assert.match(hint, /@JvmStatic\s+fun showFromApp\(context: Context, json: String\)/);
  assert.match(hint, /UnifiedPush\.showLocal\(/);
  assert.match(kotlin, /fun showLocal\([^)]*\)\s*\{[\s\S]*?NoticeStack\.add\([\s\S]*?"app"/);
  const lib = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  assert.match(lib, /fn notice_show_native\(record: String\)/);
  assert.match(lib, /\n\s+notice_show_native,\n/);
  const js = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.match(js, /invoke\('notice_show_native'/);
});

/* Owner's report, 2026-12-05: on Android only the last message showed; each
   notice replaced the one before. Messages now pile up as their own notices in
   one group per account, under a summary that counts them. */
const stack = read('src/main/java/com/p00rija/chat/NoticeStack.kt');
const activity = read('src/main/java/com/p00rija/chat/MainActivity.kt');

test('each message is its own notice in a group with a summary', () => {
  assert.match(stack, /\.setGroup\(groupFor\(arrival\.owner\)\)/);
  assert.match(stack, /\.setGroupSummary\(true\)/);
  assert.match(stack, /manager\.notify\(tag, item\.getInt\("nid"\)/);
  assert.match(stack, /manager\.notify\(tag, SUMMARY_ID/);
  assert.match(kotlin, /NoticeStack\.add\(/);
  assert.doesNotMatch(kotlin, /notify\(if \(who\.isNullOrBlank\(\)\) "poorija-chat"/);
});

test('the summary says the count, with the names when only names may show', () => {
  assert.match(stack, /new messages/);
  assert.match(stack, /پیام جدید/);
  assert.match(stack, /"\$head from \$who"/);
  assert.match(stack, /InboxStyle/);
});

test('the same message reported twice is one notice', () => {
  assert.match(stack, /fun sameAs\(/);
  assert.match(stack, /mid == arrival\.mid/);
});

test('swiping a notice away and opening the app keep the count honest', () => {
  assert.match(manifest, /android:name="\.NoticeDismissReceiver"\s+android:exported="false"/);
  assert.match(activity, /NoticeStack\.clearAll\(applicationContext\)/);
});
