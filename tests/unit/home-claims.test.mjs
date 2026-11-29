/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text.
 */

/* Which home claim a full relay lets go of (scripts/lib/relay-guests.js): the
 * claims anybody can make by minting keys must not push out those of people the
 * relay holds mail for or has seen.
 *   node --test tests/unit/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { claimToDrop } = createRequire(import.meta.url)('../../scripts/lib/relay-guests.js');

test('the oldest claim of somebody unknown here goes first', () => {
  const known = new Set(['resident']);
  assert.equal(claimToDrop(['resident', 'stranger-1', 'stranger-2'], (fp) => known.has(fp)), 'stranger-1');
});
test('nothing pushes out a claim of somebody this relay serves, not even another it serves', () => {
  /* Being served costs nothing to arrange: connect with a new key, or write to
     it. So a full relay of such claims takes no more, and removes none. */
  const known = new Set(['a', 'b', 'c']);
  assert.equal(claimToDrop(['a', 'b'], (fp) => known.has(fp)), null);
});
