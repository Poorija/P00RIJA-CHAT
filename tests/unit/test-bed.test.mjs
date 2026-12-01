/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The three-relay bed of the end-to-end suites (tests/e2e/_three-stacks.mjs)
 * picks ports and listens on them a moment, or after a restart minutes, later.
 * Somebody else may have taken one in between.
 *
 *   node --test tests/unit/test-bed.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startThreeStacks, startPageServer, freePort } from '../e2e/_three-stacks.mjs';

/* Holds a port the way another process would: connections are dropped. With no
   host it holds it for IPv6 and IPv4 at once, as a server given none listens. */
function occupy(port, host) {
  return new Promise((resolve, reject) => {
    const squatter = net.createServer((socket) => socket.destroy());
    squatter.once('error', reject);
    squatter.listen({ port, ...(host ? { host } : {}) }, () => resolve(squatter));
  });
}

test('a page server whose port was taken is started on another', { timeout: 60000 }, async () => {
  const squatter = await occupy(0);
  const taken = squatter.address().port;
  const picks = [taken];
  let server;
  try {
    server = await startPageServer(async () => picks.shift() ?? freePort());
    assert.notEqual(server.port, taken);
    assert.equal((await fetch(`http://localhost:${server.port}/index.html`)).status, 200);
  } finally {
    server?.child.kill('SIGTERM');
    squatter.close();
  }
});

test('a relay whose port was taken while it was away comes back on others', { timeout: 120000 }, async () => {
  const bed = await startThreeStacks({ names: ['h'] });
  try {
    /* Each on the address the relay binds it to in the bed. */
    for (const [which, host] of [['signal', '0.0.0.0'], ['presence', '127.0.0.1']]) {
      await bed.stop('h');
      const taken = bed.relays.h[which];
      const squatter = await occupy(taken, host);
      try {
        await bed.start('h');
        assert.notEqual(bed.relays.h[which], taken, `${which} port`);
        /* The address the signed list names has not moved. */
        assert.equal((await fetch(`${bed.relays.h.url}/chat-health`)).status, 200);
        assert.match(bed.logs('h'), new RegExp(`presence socket listening on port ${bed.relays.h.presence}`));
      } finally {
        squatter.close();
      }
    }
  } finally {
    await bed.shutdown();
  }
});
