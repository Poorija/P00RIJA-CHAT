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

const { claimToDrop, claimSourceOf, createClaimSources } = createRequire(import.meta.url)('../../scripts/lib/relay-guests.js');
const open = () => true;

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

/* How many claims one network address may have standing at once: keys are free
   to make, so without it one address fills the store and nobody else's claim is
   taken for ninety days. */
test('a source is its address; for IPv6 the /64 it was given', () => {
  assert.equal(claimSourceOf('203.0.113.7', open), '203.0.113.7');
  const home = claimSourceOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd', open);
  assert.equal(claimSourceOf('2001:DB8:1:2::1', open), home);
  assert.notEqual(claimSourceOf('2001:db8:1:3::1', open), home);
  assert.equal(claimSourceOf('2001:db8::5', open), claimSourceOf('2001:db8:0:0:9::', open));
});
test('an address that names nobody in particular is not counted', () => {
  assert.equal(claimSourceOf('10.0.0.4', () => false), '');
  assert.equal(claimSourceOf('', open), '');
  assert.equal(claimSourceOf('unknown', open), '');
});
test('one source holds no more than its share, and another is not touched by that', () => {
  const sources = createClaimSources(2);
  for (const fp of ['a', 'b', 'c']) if (sources.allows('one')) sources.hold(fp, 'one');
  assert.equal(sources.held('one'), 2);
  assert.equal(sources.allows('one'), false);
  assert.equal(sources.allows('two'), true);
});
test('a claim counts for the source that brought it until it is let go, whoever says it again', () => {
  /* Were it counted to whoever said it last, two addresses could take turns:
     one brings claims, the other says them again, and the first has its places
     back while every claim stays in the store. */
  const sources = createClaimSources(1);
  sources.hold('a', 'one');
  sources.hold('a', 'two');
  assert.deepEqual([sources.held('one'), sources.held('two')], [1, 0]);
  assert.equal(sources.allows('one'), false);
  sources.drop('a');
  assert.equal(sources.allows('one'), true);
});
test('the share is held to only once the store is filling, and everything is counted before', () => {
  /* Many honest people can share one carrier address: until the store is under
     pressure none of them is turned away. */
  const sources = createClaimSources(1, 100);
  sources.hold('a', 'one');
  assert.equal(sources.allows('one', 99), true);
  sources.hold('b', 'one');
  assert.equal(sources.held('one'), 2);
  assert.equal(sources.allows('one', 100), false);
  assert.equal(sources.allows('two', 100), true);
});
test('an uncounted source and a share of none are never refused', () => {
  const sources = createClaimSources(1);
  sources.hold('a', '');
  assert.equal(sources.allows(''), true);
  const off = createClaimSources(0);
  off.hold('a', 'one');
  assert.equal(off.allows('one'), true);
});
