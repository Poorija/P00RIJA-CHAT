/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* ============================================================================
   Getting a message to the relay its recipient actually uses.
   ============================================================================

   Three things went wrong between the Finland and the Iran relay, and each of
   them looked, from the sender's chair, like a message that had been sent:

   1. A contact whose home relay this device did not know was written to
      through this device's own relay. That relay had never seen them, queued
      the envelope anyway, answered "queued", and the message showed the
      reassuring "relayed" tick — while it sat in a mailbox its recipient never
      opens. Nothing ever sent it again once the right relay became known.
      The relay now says `known: false` when it queues for a stranger; this
      file treats that as "parked at the wrong place", asks the linked relays
      where the person lives (route-query, one fingerprint, sealed), re-sends
      the parked messages there and withdraws the copies it left behind.

   2. A transit envelope that failed — the link redialling, a slow border — was
      marked failed after three quick tries and waited for the person to press
      send again. The outbox below keeps it queued and re-sends it with
      backoff for up to a day, the moment the link answers again.

   3. A call or a transfer between the two relays needs a TURN server both
      ends can reach; each side only ever had its own. turnServersForContact()
      asks the contact's relay for a short-lived credential (turn-query) so a
      single connection can use both — for that connection only.

   Nothing here gives a relay anything it did not already see: the questions
   name one fingerprint the asker already holds a card for, and they travel
   sealed to the relay they are for, through a carrier that cannot open them.
   ============================================================================ */

/* ---- answers that somebody is waiting for -------------------------------- */

const transitAnswerWaiters = new Map();

/* Resolves with the relay frame that comes back with this tag, or null when
   nothing does in time. */
function awaitTransitAnswer(tag, ms = 15000) {
  if (!tag) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      transitAnswerWaiters.delete(tag);
      resolve(null);
    }, ms);
    transitAnswerWaiters.set(tag, (answer) => {
      window.clearTimeout(timer);
      transitAnswerWaiters.delete(tag);
      resolve(answer);
    });
  });
}

/* Called for every frame the relay sends; true when a waiter took it. */
function settleTransitAnswer(message) {
  const tag = String(message?.tag || '');
  const waiter = tag ? transitAnswerWaiters.get(tag) : null;
  if (!waiter) return false;
  waiter(message);
  return true;
}

function transitQueryTag(kind) {
  return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/* ---- the relays this one is linked with --------------------------------- */

const LINKED_RELAYS_TTL_MS = 5 * 60 * 1000;
let linkedRelaysCache = { at: 0, origin: '', peers: [] };

/* Only relays whose key hashes to their id are kept: the list arrives from our
   own relay over HTTPS, and a key that is not the named relay's would seal a
   question to whoever handed it over. */
async function linkedRelays({ force = false } = {}) {
  const origin = chatServerOrigin();
  if (!force && linkedRelaysCache.origin === origin && Date.now() - linkedRelaysCache.at < LINKED_RELAYS_TTL_MS) {
    return linkedRelaysCache.peers;
  }
  let peers = [];
  try {
    const response = await fetchRelayJson(new URL('/transit-peers', origin), 5000);
    if (response.ok) {
      const body = await response.json();
      for (const entry of Array.isArray(body?.peers) ? body.peers : []) {
        const id = String(entry?.id || '').toLowerCase();
        const key = String(entry?.key || '');
        if (!/^[a-f0-9]{64}$/.test(id) || !key) continue;
        if (!await relayKeyMatchesId(key, id)) continue;
        peers.push({ id, key, origin: String(entry?.origin || '') });
      }
    }
  } catch (_error) { /* an older relay has no list; discovery simply finds nothing */ }
  linkedRelaysCache = { at: Date.now(), origin, peers };
  return peers;
}

/* ---- where does this person live? ---------------------------------------- */

const ROUTE_DISCOVERY_COOLDOWN_MS = 10 * 60 * 1000;
const routeDiscoveries = new Map();

function peerRecordsForFingerprint(fingerprint) {
  if (!fingerprint) return [];
  return (chatState.peers || []).filter((peer) => peer.fingerprint === fingerprint && !peer.type);
}

/* Asks every linked relay, in parallel, whether this fingerprint lives there.
   Resolves with the route it installed, or null. One question per contact at
   a time, and a negative answer is not asked again for ten minutes. */
function discoverHomeRelay(peerRecord, { force = false } = {}) {
  const fingerprint = String(peerRecord?.fingerprint || '');
  if (!fingerprint || peerRecord.type) return Promise.resolve(null);
  if (typeof chatState !== 'undefined' && chatState?.profile?.crossRelayComm === false) return Promise.resolve(null);
  const known = typeof routableHomeRelay === 'function' ? routableHomeRelay(peerRecord) : null;
  if (known && !force) return Promise.resolve(known);
  const previous = routeDiscoveries.get(fingerprint);
  if (previous?.promise) return previous.promise;
  if (!force && previous && Date.now() - previous.at < ROUTE_DISCOVERY_COOLDOWN_MS) return Promise.resolve(previous.found || null);
  const promise = (async () => {
    const relays = await linkedRelays();
    if (!chatState.ws || chatState.ws.readyState !== WebSocket.OPEN) return null;
    const asked = relays.map((relay) => {
      const tag = transitQueryTag('route');
      const answer = awaitTransitAnswer(tag, 15000);
      sendViaTransit({ type: 'route-query', toFingerprint: fingerprint, tag }, { id: relay.id, key: relay.key }, peerRecord);
      return answer.then((reply) => ({ relay, reply }));
    });
    /* And this relay itself, over the socket: somebody who moved HERE is on no
       linked relay, and the stored route would go on naming the one they left. */
    const own = relayPinFor(chatServerOrigin());
    if (own?.id && own.publicKey) {
      const tag = transitQueryTag('route');
      const answer = awaitTransitAnswer(tag, 10000);
      chatState.ws.send(JSON.stringify({ type: 'route-query', toFingerprint: fingerprint, tag }));
      asked.push(answer.then((reply) => ({ relay: { id: own.id, key: own.publicKey }, reply: reply?.home === true ? { ...reply, origin: chatServerOrigin() } : reply })));
    }
    if (!asked.length) return null;
    const results = await Promise.all(asked);
    /* A relay that does not know its own public address yet answers without
       one; the list it came from names it. */
    for (const result of results) {
      if (result.reply?.type === 'route' && !result.reply.origin && result.relay.origin) result.reply = { ...result.reply, origin: result.relay.origin };
    }
    const hit = results.find(({ reply }) => reply?.type === 'route' && reply.home === true && reply.origin);
    if (!hit) {
      /* Not living anywhere that answered, but staying somewhere as a guest:
         a route for now, in memory only (62-guest-mode.js). */
      for (const { relay, reply } of results) {
        if (reply?.type === 'route' && reply.guest === true && await guestNoticeHolds(peerRecord, reply.notice, relay.id)) {
          noteGuestRoute(fingerprint, { id: relay.id, key: relay.key, origin: reply.origin });
          break;
        }
      }
      return null;
    }
    const home = { origin: hit.reply.origin, id: hit.relay.id, key: hit.relay.key, source: 'presence', updatedAt: new Date().toISOString() };
    applyDiscoveredRoute(fingerprint, home, { override: force });
    return home;
  })().catch((error) => {
    console.warn('[Route] discovery failed:', error?.message || error);
    return null;
  });
  routeDiscoveries.set(fingerprint, { promise, at: Date.now(), found: null });
  promise.then((found) => routeDiscoveries.set(fingerprint, { promise: null, at: Date.now(), found }));
  return promise;
}

/* ---- someone staying on a guest relay (62-guest-mode.js) ------------------ */

/* A relay that answers "a guest here" names where somebody is for now, not
   where they live: kept in memory for half an hour, renewed by asking again,
   never written to their stored address — and believed only with the
   person's own signed notice that names that very relay. Without it, any
   relay this one is linked with could pull a contact's messages to itself. */
async function guestNoticeHolds(peerRecord, notice, relayId) {
  try {
    const s = notice?.statement;
    if (!s || s.v !== 1 || s.type !== 'guest-route' || !peerRecord?.fingerprint || s.fp !== peerRecord.fingerprint || s.guest !== relayId) return false;
    if (!(Number(s.until) > Date.now()) || Number(s.until) - Date.now() > 25 * 60 * 60 * 1000) return false;
    const key = String(peerRecord.publicKeyData || '');
    if (!key || typeof notice.sig !== 'string' || !notice.sig) return false;
    if ((await PoorijaIdentity.fingerprintOfKey(key)) !== peerRecord.fingerprint) return false;
    return await verifyIdentitySignature(key, app().base64ToArrayBuffer(notice.sig), new TextEncoder().encode(directoryCanonicalJson(s)));
  } catch (_error) {
    return false;
  }
}
function noteGuestRoute(fingerprint, route) {
  if (!fingerprint || !route?.id || !route.key) return;
  if (!chatState.guestRoutes) chatState.guestRoutes = new Map();
  const ttl = typeof guestTiming === 'function' ? guestTiming('routeMs') : 30 * 60 * 1000;
  chatState.guestRoutes.set(fingerprint, { id: route.id, key: route.key, origin: String(route.origin || ''), until: Date.now() + ttl });
  while (chatState.guestRoutes.size > 500) chatState.guestRoutes.delete(chatState.guestRoutes.keys().next().value);
}
function liveGuestRoute(fingerprint) {
  const route = fingerprint ? chatState.guestRoutes?.get?.(fingerprint) : null;
  if (!route) return null;
  if (route.until <= Date.now()) {
    chatState.guestRoutes.delete(fingerprint);
    return null;
  }
  return route;
}
/* Where is this person right now? Asked of this relay (two guests of one
   relay) and of the relays it is linked with, at most every ten seconds for
   one person: an answer of "not here" may be a guest stay about to begin. */
const guestRouteAskedAt = new Map();
async function askForGuestRoute(peerRecord) {
  const fingerprint = String(peerRecord?.fingerprint || '');
  if (!fingerprint || peerRecord.type) return null;
  if (chatState?.profile?.crossRelayComm === false) return null;
  if (Date.now() - (guestRouteAskedAt.get(fingerprint) || 0) < 10000) return liveGuestRoute(fingerprint);
  guestRouteAskedAt.set(fingerprint, Date.now());
  const own = (async () => {
    if (!chatState.ws || chatState.ws.readyState !== WebSocket.OPEN) return null;
    const tag = transitQueryTag('route');
    const answer = awaitTransitAnswer(tag, 10000);
    chatState.ws.send(JSON.stringify({ type: 'route-query', toFingerprint: fingerprint, tag }));
    const reply = await answer;
    if (reply?.type !== 'route' || reply.guest !== true) return null;
    const pin = relayPinFor(chatServerOrigin());
    if (!pin?.id || !pin.publicKey || !await guestNoticeHolds(peerRecord, reply.notice, pin.id)) return null;
    noteGuestRoute(fingerprint, { id: pin.id, key: pin.publicKey, origin: chatServerOrigin() });
    return liveGuestRoute(fingerprint);
  })().catch(() => null);
  /* The relays this one is linked with, asked for a guest answer only: a
     "home" answer here never moves a stored route — that is what the card
     and the session decided, and an unreachable relay is no reason to undo
     it. */
  const far = (async () => {
    const relays = await linkedRelays();
    if (!relays.length || !chatState.ws || chatState.ws.readyState !== WebSocket.OPEN) return null;
    const answers = await Promise.all(relays.map((relay) => {
      const tag = transitQueryTag('route');
      const answer = awaitTransitAnswer(tag, 15000);
      sendViaTransit({ type: 'route-query', toFingerprint: fingerprint, tag }, { id: relay.id, key: relay.key }, peerRecord);
      return answer.then((reply) => ({ relay, reply }));
    }));
    for (const { relay, reply } of answers) {
      if (reply?.type === 'route' && reply.guest === true && await guestNoticeHolds(peerRecord, reply.notice, relay.id)) {
        noteGuestRoute(fingerprint, { id: relay.id, key: relay.key, origin: reply.origin });
        return liveGuestRoute(fingerprint);
      }
    }
    return null;
  })().catch(() => null);
  const [local, remote] = await Promise.all([own, far]);
  return local || remote;
}

/* Written through the trust ladder, so a route a card or a session already
   established is never displaced by one a relay answered. */
function applyDiscoveredRoute(fingerprint, home, { override = false } = {}) {
  const records = peerRecordsForFingerprint(fingerprint);
  let changed = false;
  for (const record of records) {
    const before = typeof routableHomeRelay === 'function' ? routableHomeRelay(record) : null;
    /* A forced rediscovery runs because the relay the stored route names said
       it does not know this person — so that route, however well it was
       established, is the stale one, and the relay that answered "home" wins. */
    const next = override && before && before.id !== home.id
      ? normalizeHomeRelay(home, 'presence')
      : betterHomeRelay(record.homeRelay, home);
    if (next && JSON.stringify(next) !== JSON.stringify(normalizeHomeRelay(record.homeRelay))) {
      record.homeRelay = next;
      changed = true;
    }
    const moved = override && before && before.id !== home.id;
    if ((!before || moved) && routableHomeRelay(record)) noteRouteBecameRoutable(record);
  }
  if (changed) saveContacts();
}

/* The moment a contact's messages can finally be sent the right way. Whatever
   was parked at a relay they never visit goes again, over the link, and the
   parked copies are taken back. Called from every place a route is learned. */
const routeResendInFlight = new Set();
function noteRouteBecameRoutable(peerRecord) {
  const fingerprint = String(peerRecord?.fingerprint || '');
  if (!fingerprint || routeResendInFlight.has(fingerprint)) return;
  routeResendInFlight.add(fingerprint);
  window.setTimeout(() => {
    resendParkedMessages(peerRecord)
      .catch((error) => console.warn('[Route] re-sending parked messages failed:', error?.message || error))
      .finally(() => routeResendInFlight.delete(fingerprint));
  }, 300);
}

/* ---- where I live, said to my relay and to my contacts ------------------- */

/* A relay is changed by typing another address, and nothing told anybody: the
   old relay went on keeping this account's mail as a resident's, and a contact
   holding the old card wrote into it. So once this relay has proved the key,
   it is told "I am here" in a statement signed with the identity key, which it
   shows the rest of its family (scripts/server/28-where-someone-lives-now.js);
   and when the relay is not the one the contacts were last told, each of them
   is told too, with the same statement. */
const HOME_SAID_AGAIN_MS = 60 * 60 * 1000;
let homeSaid = { socket: null, at: 0 };
/* A moment after the proof, on the same socket: a relay this account moved away
   from tells a device that still comes here, with the signed move, just before
   that moment, and the device follows it (62-guest-mode.js). Announcing at once
   would say "I live here" on the way out and undo the move. */
const HOME_SAY_AFTER_MS = 2500;
function announceHomeSoon() {
  const ws = chatState.ws;
  window.setTimeout(() => {
    if (chatState.ws !== ws) return;
    announceHomeHere().catch((error) => console.warn('[Route] could not say where this account is:', error?.message || error));
  }, HOME_SAY_AFTER_MS);
}
async function announceHomeHere({ attempt = 0 } = {}) {
  const fingerprint = chatState.identity?.fingerprint || '';
  const ws = chatState.ws;
  if (!fingerprint || !ws || ws.readyState !== WebSocket.OPEN) return false;
  /* A guest stay is not a move: home is still home. */
  if (chatState.profile?.activeGuest) return false;
  if (homeSaid.socket === ws && Date.now() - homeSaid.at < HOME_SAID_AGAIN_MS) return false;
  const home = myHomeRelay();
  if (!home?.id || !home.key) {
    /* The relay's identity is still being fetched: once more, shortly. */
    if (attempt < 5) window.setTimeout(() => announceHomeHere({ attempt: attempt + 1 }).catch(() => {}), 2500);
    return false;
  }
  homeSaid = { socket: ws, at: Date.now() };
  const signed = await signGuestStatement({ v: 1, type: 'home-here', fp: fingerprint, to: home.id, at: Date.now() });
  if (chatState.ws !== ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: 'home-here', statement: signed.statement, sig: signed.sig }));
  chatState.homeHere = signed;
  if (chatState.profile.homeSaidTo !== home.id) {
    chatState.profile.homeSaidTo = home.id;
    saveEncrypted(CHAT_PROFILE_STORAGE_KEY, chatState.profile);
    tellContactsMyRoute(signed, home).catch((error) => console.warn('[Route] contacts could not be told where I am:', error?.message || error));
  }
  return true;
}
async function tellContactsMyRoute(signed, home) {
  const contacts = (chatState.peers || []).filter((peer) => !peer.type && peer.fingerprint && peer.publicKeyData
    && peer.fingerprint !== chatState.identity?.fingerprint && isProfileAudience(peer));
  const seen = new Set();
  for (const peer of contacts.slice(0, 300)) {
    if (seen.has(peer.fingerprint)) continue;
    seen.add(peer.fingerprint);
    sendRelayEnvelope(peer, {
      type: 'route-update',
      fingerprint: chatState.identity.fingerprint,
      to: peer.fingerprint,
      homeRelay: home,
      homeHere: signed,
      createdAt: new Date().toISOString(),
      id: generateId('route'),
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
/* How old a statement may be and still move a route: past what a mailbox
   keeps a message for. */
const ROUTE_CLAIM_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/* The relay a statement names, as this device knows it: its own, one linked to
   it, or the one already held for the contact. The statement signs the relay's
   id only, so an address that travels beside it is never used. */
async function claimedRoute(id, records) {
  const origin = chatServerOrigin();
  const own = relayPinFor(origin);
  if (own?.id === id && own.publicKey) return normalizeHomeRelay({ origin, id, key: own.publicKey }, 'session');
  const named = (list) => list.find((relay) => relay.id === id);
  const linked = named(await linkedRelays()) || named(await linkedRelays({ force: true }));
  if (!linked) return null;
  const held = records.map((record) => normalizeHomeRelay(record.homeRelay)).find((home) => home?.id === id);
  const address = linked.origin || held?.origin || '';
  return address ? normalizeHomeRelay({ origin: address, id, key: linked.key }, 'session') : null;
}
/* A contact's own statement of where they are, checked against the key held for
   them. The newest statement wins over whatever route was held, a card's
   included: it is the same person speaking, later. `sender`: whom the relay
   says the message is from, when it says; nobody else delivers it. */
async function noteRouteUpdate(payload, { sender = '' } = {}) {
  const signed = payload?.homeHere;
  const statement = signed?.statement;
  const fingerprint = String(payload?.fingerprint || '');
  if (!statement || statement.v !== 1 || statement.type !== 'home-here' || statement.fp !== fingerprint || typeof signed.sig !== 'string') return false;
  if (sender && sender !== fingerprint) return false;
  const at = Number(statement.at);
  if (!Number.isSafeInteger(at) || at - Date.now() > 10 * 60 * 1000 || Date.now() - at > ROUTE_CLAIM_MAX_AGE_MS) return false;
  const records = peerRecordsForFingerprint(fingerprint);
  const key = String(records[0]?.trustedKey || records[0]?.publicKeyData || '');
  if (!records.length || !key) return false;
  const holds = await verifyIdentitySignature(key, app().base64ToArrayBuffer(signed.sig), new TextEncoder().encode(directoryCanonicalJson(statement))).catch(() => false);
  if (!holds) return false;
  const home = await claimedRoute(String(statement.to || ''), records);
  if (!home) return false;
  let moved = false;
  let changed = false;
  for (const record of records) {
    const current = normalizeHomeRelay(record.homeRelay);
    if (current?.claimedAt >= at) continue;
    if (current?.id !== home.id) moved = true;
    record.homeRelay = { ...home, claimedAt: at, updatedAt: new Date().toISOString() };
    changed = true;
  }
  if (!changed) return false;
  saveContacts();
  if (moved) {
    chatState.guestRoutes?.delete(fingerprint);
    routeDiscoveries.delete(fingerprint);
    noteRouteBecameRoutable(records[0]);
    askIfPeerIsThere(records[0], { force: true });
    renderPeers();
    renderActivePeer();
  }
  return true;
}
/* A relay has said the person is not where this device writes to them: look. */
function noteContactMoved(fingerprint) {
  const record = peerRecordsForFingerprint(String(fingerprint || ''))[0];
  if (!record) return;
  const last = routeDiscoveries.get(record.fingerprint)?.movedAt || 0;
  if (Date.now() - last < 60 * 1000) return;
  discoverHomeRelay(record, { force: true }).then((home) => {
    if (home) { askIfPeerIsThere(record, { force: true }); renderPeers(); renderActivePeer(); }
  });
  const entry = routeDiscoveries.get(record.fingerprint);
  if (entry) entry.movedAt = Date.now();
}

/* ---- messages parked at a relay their recipient never visits ------------- */

/* How far back a newly routable contact's unacknowledged messages are sent
   again. A receipt would have moved anything that arrived to delivered; what
   is still short of that after a week is not worth re-sending. */
const PARKED_RESEND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/* The relay queued something for a recipient it has never met. */
function noteQueuedForStranger(message, { carried = false } = {}) {
  const fingerprint = String(message?.toFingerprint || '');
  const tag = String(message?.tag || '');
  if (!fingerprint) return;
  const entryRef = tag ? chatState.pendingRelayTags?.get(tag) : null;
  if (entryRef) {
    const list = chatState.history[entryRef.conversationKey] || [];
    const entry = list.find((item) => item.id === entryRef.messageId);
    if (entry && entry.direction === 'out') {
      entry.parkedFor = Array.from(new Set([...(Array.isArray(entry.parkedFor) ? entry.parkedFor : []), fingerprint]));
      storeHistory();
    }
  }
  const record = peerRecordsForFingerprint(fingerprint)[0] || { fingerprint };
  /* Carried, and still a stranger where it landed: the route this device
     holds is out of date (they moved, or a relay was reinstalled), so it is
     asked again rather than trusted. */
  discoverHomeRelay(record, { force: carried }).then((home) => {
    if (home || !entryRef) return;
    /* Nobody linked to this relay knows them either. The copy stays where it
       is — they may yet come here — and the person is told once, in words,
       what would get the message moving. */
    noteRouteUnknownOnce(entryRef.conversationKey);
  });
}

const routeUnknownWarned = new Set();
function noteRouteUnknownOnce(conversationKey) {
  if (!conversationKey || routeUnknownWarned.has(conversationKey)) return;
  routeUnknownWarned.add(conversationKey);
  notify(t(
    'رلهٔ این مخاطب معلوم نیست؛ پیام روی رلهٔ شما نگه داشته شده تا او وصل شود. اگر روی سرور دیگری است، کارت هویتش را یک بار از او بگیرید.',
    'This contact\'s relay is unknown; the message is held on your relay until they connect. If they use another server, get their identity card once.',
  ), 'warning');
}

/* Outgoing entries for this person that may never have reached them: flagged
   as parked, or simply not yet acknowledged, within the window. */
function parkedEntriesFor(peerRecord) {
  const fingerprint = peerRecord?.fingerprint || '';
  const cutoff = Date.now() - PARKED_RESEND_WINDOW_MS;
  const pending = (entry) => entry?.direction === 'out'
    && ['queued', 'relayed', 'sent', 'failed'].includes(entry.status)
    && Date.parse(entry.createdAt || 0) > cutoff;
  const out = [];
  const directKey = getConversationKey(peerRecord);
  for (const entry of chatState.history[directKey] || []) {
    if (pending(entry) && entry.type === 'text') out.push({ conversationKey: directKey, entry, space: null });
  }
  for (const space of chatState.spaces?.groups || []) {
    const members = groupDeliveryMemberKeys(space).map((key) => findPeerByAnyKey(key)).filter(Boolean);
    if (!members.some((member) => member.fingerprint === fingerprint)) continue;
    for (const entry of chatState.history[space.conversationId] || []) {
      if (entry.direction !== 'out' || entry.type !== 'text' || Date.parse(entry.createdAt || 0) <= cutoff) continue;
      const parked = Array.isArray(entry.parkedFor) && entry.parkedFor.includes(fingerprint);
      if (parked || entry.status === 'queued') out.push({ conversationKey: space.conversationId, entry, space });
    }
  }
  return out;
}

async function resendParkedMessages(peerRecord) {
  const home = transitRouteFor(peerRecord);
  if (!home) return 0;
  const parked = parkedEntriesFor(peerRecord);
  if (!parked.length) return 0;
  let session = await ensureStoredSession(peerRecord);
  if (!session?.cryptoKey) session = await ensureDirectSession(peerRecord, { silent: true });
  if (!session?.cryptoKey) return 0;
  const withdrawTags = [];
  let resent = 0;
  for (const { conversationKey, entry, space } of parked) {
    const outbound = space
      ? await groupTextOutboundFor(space, entry, session)
      : await directTextOutboundFor(entry, session);
    if (!outbound) continue;
    const ok = await sendSealedRelay(peerRecord, session, outbound, {
      createdAt: outbound.createdAt,
      ...(space ? { scope: 'group' } : {}),
      /* Only what was parked (or never left) rings again. A copy the relay had
         already taken for where they live is very likely already theirs, and
         ringing for it woke a phone to a notice with no new message behind it:
         the copy is dropped as a duplicate when the app opens. It still goes. */
      notify: !(['relayed', 'sent'].includes(entry.status) && !(Array.isArray(entry.parkedFor) && entry.parkedFor.includes(peerRecord.fingerprint))),
    });
    if (!ok) continue;
    resent += 1;
    withdrawTags.push(entry.id);
    if (Array.isArray(entry.parkedFor)) {
      entry.parkedFor = entry.parkedFor.filter((value) => value !== peerRecord.fingerprint);
      if (!entry.parkedFor.length) delete entry.parkedFor;
    }
    if (!space && entry.status === 'failed') entry.status = 'queued';
    if (conversationKey === chatState.activeConversationId) renderMessages();
  }
  if (resent) storeHistory();
  /* The copies left at this relay will never be collected; taking them back
     frees the recipient's mailbox there and keeps the relay from holding
     anything it no longer needs to. */
  if (withdrawTags.length && chatState.ws?.readyState === WebSocket.OPEN) {
    /* A sealed envelope is not filed under its sender, so it is taken back by
       a secret only the sender can derive for that message (51-envelope-privacy.js). */
    const secrets = typeof withdrawSecretFor === 'function'
      ? await Promise.all(withdrawTags.map((tag) => withdrawSecretFor(tag)))
      : [];
    try {
      chatState.ws.send(JSON.stringify({ type: 'relay-withdraw', toFingerprint: peerRecord.fingerprint, tags: withdrawTags, secrets }));
    } catch (_error) { /* retention sweeps them in the end */ }
  }
  if (resent) console.log(`[Route] re-sent ${resent} parked message(s) to ${String(peerRecord.fingerprint).slice(0, 12)} over the relay link`);
  return resent;
}

async function directTextOutboundFor(entry, session) {
  const payload = await encryptForSession(session, new TextEncoder().encode(entry.text || ''), 'text');
  return {
    type: 'text',
    id: entry.id,
    createdAt: entry.createdAt || new Date().toISOString(),
    expiresAt: '',
    timerSeconds: Number(entry.timerSeconds || 0),
    replyToId: entry.replyToId || '',
    hidden: Boolean(entry.hidden),
    payload,
  };
}

async function groupTextOutboundFor(space, entry, session) {
  const spacePayload = {
    spaceId: space.conversationId,
    spaceType: 'group',
    spaceName: space.name,
    members: normalizeSpaceMembers(space.members),
    ownerPeerId: space.ownerPeerId || '',
    ownerClientId: space.ownerClientId || '',
    ownerFingerprint: space.ownerFingerprint || '',
    messageId: entry.id,
    text: entry.text || '',
    senderName: entry.senderName || chatState.profile.name || '',
    senderPeerId: entry.senderPeerId || chatState.peerId || '',
    senderFingerprint: entry.senderFingerprint || chatState.identity?.fingerprint || '',
    createdAt: entry.createdAt,
    expiresAt: '',
    timerSeconds: Number(entry.timerSeconds || 0),
    replyToId: entry.replyToId || '',
    hidden: Boolean(entry.hidden),
  };
  const payload = await encryptForSession(session, new TextEncoder().encode(JSON.stringify(spacePayload)), 'space-message');
  return { id: entry.id, type: 'space-message', createdAt: entry.createdAt, payload };
}

/* ---- the transit outbox -------------------------------------------------- */

/* Envelopes handed to the carrier and not yet answered for, by tag. A
   retryable refusal (the link redialling, a backlog) schedules the same frame
   again — re-sealed, because a seal is single use — with backoff, until it is
   accepted or a day has passed. Only frames that carry a tag can be matched to
   their answer, and only those are kept: a typing flag or an ICE candidate is
   worth nothing late. */
const TRANSIT_RETRY_STEPS_MS = [2000, 5000, 15000, 30000, 60000, 120000, 300000];
const TRANSIT_RETRY_CEILING_MS = 24 * 60 * 60 * 1000;
const TRANSIT_MEDIA_WINDOW = 24;
const transitOutbox = new Map();
let transitOutboxTimer = null;

function trackTransitSend(tag, frame, peerRecord, home) {
  if (!tag || !frame) return;
  const existing = transitOutbox.get(tag);
  transitOutbox.set(tag, {
    frame,
    home: { id: home.id, key: home.key },
    peerId: peerRecord?.peerId || '',
    fingerprint: peerRecord?.fingerprint || frame.toFingerprint || '',
    media: frame?.payload?.class === 'media',
    attempts: existing ? existing.attempts : 0,
    firstAt: existing ? existing.firstAt : Date.now(),
    sentAt: Date.now(),
    nextAt: 0,
  });
  ensureTransitOutboxTimer();
}

function transitTagInFlight(tag) {
  return Boolean(tag && transitOutbox.has(tag));
}

function transitSendSettled(tag) {
  if (tag) transitOutbox.delete(tag);
}

/* A refusal came back for a carried envelope. True when the outbox took it. */
function transitSendRefused(tag, reason) {
  const item = tag ? transitOutbox.get(tag) : null;
  if (!item) return false;
  item.attempts += 1;
  const peerRecord = (chatState.peers || []).find((peer) => peer.peerId === item.peerId)
    || peerRecordsForFingerprint(item.fingerprint)[0] || null;
  /* The far relay would not open it: its key is not the one this contact's
     route names, which happens when that relay was reinstalled. Asking again
     where they live is the fix; the same frame sealed to the same stale key
     never will be. */
  if (reason === 'transit-rejected') {
    if (item.attempts >= 2) {
      transitOutbox.delete(tag);
      markTransitFrameFailed(item, peerRecord, reason);
      if (peerRecord) discoverHomeRelay(peerRecord, { force: true });
      return true;
    }
  }
  if (Date.now() - item.firstAt > TRANSIT_RETRY_CEILING_MS) {
    transitOutbox.delete(tag);
    markTransitFrameFailed(item, peerRecord, reason);
    return true;
  }
  /* Their relay cannot be reached from here: they may be staying on another
     relay of their family as a guest. Asked, and if so the next attempt goes
     there (transitRouteFor prefers a live guest route). */
  /* typeof: the transit suite lifts this function out of the page and runs it
     on its own. */
  const guestRoutes = typeof liveGuestRoute === 'function' && typeof askForGuestRoute === 'function';
  if (guestRoutes && (reason === 'transit-unavailable' || reason === 'transit-no-relay' || reason === 'transit-failed') && peerRecord && !liveGuestRoute(peerRecord.fingerprint)) {
    askForGuestRoute(peerRecord).then(() => {
      if (liveGuestRoute(peerRecord.fingerprint) && transitOutbox.get(tag) === item) {
        item.nextAt = Date.now() + 250;
        ensureTransitOutboxTimer();
      }
    }).catch(() => {});
  }
  const step = TRANSIT_RETRY_STEPS_MS[Math.min(item.attempts - 1, TRANSIT_RETRY_STEPS_MS.length - 1)];
  item.nextAt = Date.now() + step;
  noteTransitLinkTroubleOnce(peerRecord);
  ensureTransitOutboxTimer();
  return true;
}

function markTransitFrameFailed(item, peerRecord, reason) {
  const conversationKey = peerRecord ? getConversationKey(peerRecord) : '';
  const messageId = String(item.frame?.payload?.tag || item.frame?.tag || '');
  if (!conversationKey || !messageId) return;
  const entry = (chatState.history[conversationKey] || []).find((candidate) => candidate.id === messageId);
  if (!entry || entry.status === 'failed') return;
  entry.status = 'failed';
  entry.failureReason = reason || 'transit-down';
  storeHistory();
  if (chatState.activeConversationId === conversationKey) renderMessages();
}

/* Said once per conversation per session, and as what it is: a delay, not a
   loss. The message is still queued and goes by itself when the link is back. */
const transitTroubleWarned = new Set();
function noteTransitLinkTroubleOnce(peerRecord) {
  const key = peerRecord ? getConversationKey(peerRecord) : '';
  if (!key || transitTroubleWarned.has(key)) return;
  transitTroubleWarned.add(key);
  if (typeof notify === 'function') {
    notify(t(
      'ارتباط بین دو رله لحظه‌ای قطع است؛ پیام در صف ماند و به‌محض برقراری دوباره خودکار فرستاده می‌شود.',
      'The link between the two relays is down for a moment; the message is queued and goes by itself as soon as it is back.',
    ), 'info');
  }
}

function ensureTransitOutboxTimer() {
  if (transitOutboxTimer) return;
  transitOutboxTimer = window.setInterval(pumpTransitOutbox, 1000);
}

/* Anything waiting is brought forward the moment a carried envelope is
   answered: an answer is the best evidence there is that the link is up. */
function transitLinkAnswered() {
  const now = Date.now();
  for (const item of transitOutbox.values()) {
    if (item.nextAt && item.nextAt > now + 1000) item.nextAt = now + 250;
  }
}

function pumpTransitOutbox() {
  if (!transitOutbox.size) {
    window.clearInterval(transitOutboxTimer);
    transitOutboxTimer = null;
    return;
  }
  if (!chatState.ws || chatState.ws.readyState !== WebSocket.OPEN) return;
  const now = Date.now();
  for (const [tag, item] of transitOutbox) {
    /* An answer that never came: the carrier's own wait is a minute, so two
       minutes of silence means the frame and its answer are both gone. */
    if (!item.nextAt && now - item.sentAt > 120000) {
      transitSendRefused(tag, 'transit-unavailable');
      continue;
    }
    if (!item.nextAt || item.nextAt > now) continue;
    item.nextAt = 0;
    item.sentAt = now;
    const peerRecord = (chatState.peers || []).find((peer) => peer.peerId === item.peerId)
      || peerRecordsForFingerprint(item.fingerprint)[0] || null;
    /* A guest on this very relay: delivered here, not carried. */
    const guestRoute = typeof liveGuestRoute === 'function' ? liveGuestRoute(item.fingerprint) : null;
    if (guestRoute && guestRoute.id === relayPinFor(chatServerOrigin())?.id && item.frame?.type === 'relay') {
      chatState.ws.send(JSON.stringify(item.frame));
      continue;
    }
    const home = (peerRecord && transitRouteFor(peerRecord)) || item.home;
    sendViaTransit(item.frame, home, peerRecord, { retry: true });
  }
}

/* How many media frames are still unanswered towards one relay. A file is a
   stream of chunks, and handing all of them to the carrier at once is how a
   slow border turned into hundreds of envelopes refused together. */
function transitMediaInFlight(relayId) {
  let count = 0;
  for (const item of transitOutbox.values()) {
    if (item.media && item.home?.id === relayId && !item.nextAt) count += 1;
  }
  return count;
}
async function awaitTransitWindow(relayId, timeoutMs = 120000) {
  const started = Date.now();
  while (transitMediaInFlight(relayId) >= TRANSIT_MEDIA_WINDOW) {
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  return true;
}

/* ---- TURN for a connection that crosses relays --------------------------- */

const farTurnCache = new Map();

/* An ICE server entry for the contact's home relay TURN, or null. Used by a
   single connection and never written into the profile: the device's own
   TURN stays its own, and this one lasts as long as the call or transfer that
   asked for it. */
async function turnServersForContact(peerRecord) {
  const home = transitRouteFor(peerRecord);
  if (!home) return null;
  const cached = farTurnCache.get(home.id);
  if (cached && cached.expiresAt - 60000 > Date.now()) return cached.server;
  if (!chatState.ws || chatState.ws.readyState !== WebSocket.OPEN) return cached?.server || null;
  const tag = transitQueryTag('turn');
  const answer = awaitTransitAnswer(tag, 8000);
  sendViaTransit({ type: 'turn-query', tag }, home, peerRecord);
  const reply = await answer;
  if (reply?.type !== 'turn' || !reply.enabled || !Array.isArray(reply.urls) || !reply.urls.length
    || !reply.username || !reply.credential) {
    return cached?.server || null;
  }
  const server = { urls: reply.urls.slice(0, 6), username: reply.username, credential: reply.credential };
  const expiresAt = Number(reply.expiresAt) > Date.now() ? Number(reply.expiresAt) : Date.now() + 30 * 60 * 1000;
  farTurnCache.set(home.id, { server, expiresAt });
  return server;
}

/* While an offline ring is waiting for somebody on another relay, ask their
   relay every few seconds whether they are back — presence is the only way
   the arrival can be noticed from here, and the ring lasts thirty seconds. */
function keepAskingWhileRinging(peerRecord) {
  if (!peerRecord?.fingerprint) return;
  const timer = window.setInterval(() => {
    if (chatState.offlineRing?.peerId !== peerRecord.peerId) {
      window.clearInterval(timer);
      return;
    }
    askIfPeerIsThere(peerRecord, { force: true });
  }, 3000);
}

window.discoverHomeRelay = discoverHomeRelay;
window.turnServersForContact = turnServersForContact;

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "transitAnswerWaiters": { get() { return transitAnswerWaiters; }, set() { throw new TypeError('Assignment to constant variable transitAnswerWaiters.'); }, configurable: true },
  "awaitTransitAnswer": { get() { return awaitTransitAnswer; }, set(value) { awaitTransitAnswer = value; }, configurable: true },
  "settleTransitAnswer": { get() { return settleTransitAnswer; }, set(value) { settleTransitAnswer = value; }, configurable: true },
  "transitQueryTag": { get() { return transitQueryTag; }, set(value) { transitQueryTag = value; }, configurable: true },
  "LINKED_RELAYS_TTL_MS": { get() { return LINKED_RELAYS_TTL_MS; }, set() { throw new TypeError('Assignment to constant variable LINKED_RELAYS_TTL_MS.'); }, configurable: true },
  "linkedRelaysCache": { get() { return linkedRelaysCache; }, set(value) { linkedRelaysCache = value; }, configurable: true },
  "linkedRelays": { get() { return linkedRelays; }, set(value) { linkedRelays = value; }, configurable: true },
  "ROUTE_DISCOVERY_COOLDOWN_MS": { get() { return ROUTE_DISCOVERY_COOLDOWN_MS; }, set() { throw new TypeError('Assignment to constant variable ROUTE_DISCOVERY_COOLDOWN_MS.'); }, configurable: true },
  "routeDiscoveries": { get() { return routeDiscoveries; }, set() { throw new TypeError('Assignment to constant variable routeDiscoveries.'); }, configurable: true },
  "peerRecordsForFingerprint": { get() { return peerRecordsForFingerprint; }, set(value) { peerRecordsForFingerprint = value; }, configurable: true },
  "discoverHomeRelay": { get() { return discoverHomeRelay; }, set(value) { discoverHomeRelay = value; }, configurable: true },
  "guestNoticeHolds": { get() { return guestNoticeHolds; }, set(value) { guestNoticeHolds = value; }, configurable: true },
  "noteGuestRoute": { get() { return noteGuestRoute; }, set(value) { noteGuestRoute = value; }, configurable: true },
  "liveGuestRoute": { get() { return liveGuestRoute; }, set(value) { liveGuestRoute = value; }, configurable: true },
  "guestRouteAskedAt": { get() { return guestRouteAskedAt; }, set() { throw new TypeError('Assignment to constant variable guestRouteAskedAt.'); }, configurable: true },
  "askForGuestRoute": { get() { return askForGuestRoute; }, set(value) { askForGuestRoute = value; }, configurable: true },
  "applyDiscoveredRoute": { get() { return applyDiscoveredRoute; }, set(value) { applyDiscoveredRoute = value; }, configurable: true },
  "routeResendInFlight": { get() { return routeResendInFlight; }, set() { throw new TypeError('Assignment to constant variable routeResendInFlight.'); }, configurable: true },
  "noteRouteBecameRoutable": { get() { return noteRouteBecameRoutable; }, set(value) { noteRouteBecameRoutable = value; }, configurable: true },
  "HOME_SAID_AGAIN_MS": { get() { return HOME_SAID_AGAIN_MS; }, set() { throw new TypeError('Assignment to constant variable HOME_SAID_AGAIN_MS.'); }, configurable: true },
  "homeSaid": { get() { return homeSaid; }, set(value) { homeSaid = value; }, configurable: true },
  "HOME_SAY_AFTER_MS": { get() { return HOME_SAY_AFTER_MS; }, set() { throw new TypeError('Assignment to constant variable HOME_SAY_AFTER_MS.'); }, configurable: true },
  "announceHomeSoon": { get() { return announceHomeSoon; }, set(value) { announceHomeSoon = value; }, configurable: true },
  "announceHomeHere": { get() { return announceHomeHere; }, set(value) { announceHomeHere = value; }, configurable: true },
  "tellContactsMyRoute": { get() { return tellContactsMyRoute; }, set(value) { tellContactsMyRoute = value; }, configurable: true },
  "ROUTE_CLAIM_MAX_AGE_MS": { get() { return ROUTE_CLAIM_MAX_AGE_MS; }, set() { throw new TypeError('Assignment to constant variable ROUTE_CLAIM_MAX_AGE_MS.'); }, configurable: true },
  "claimedRoute": { get() { return claimedRoute; }, set(value) { claimedRoute = value; }, configurable: true },
  "noteRouteUpdate": { get() { return noteRouteUpdate; }, set(value) { noteRouteUpdate = value; }, configurable: true },
  "noteContactMoved": { get() { return noteContactMoved; }, set(value) { noteContactMoved = value; }, configurable: true },
  "PARKED_RESEND_WINDOW_MS": { get() { return PARKED_RESEND_WINDOW_MS; }, set() { throw new TypeError('Assignment to constant variable PARKED_RESEND_WINDOW_MS.'); }, configurable: true },
  "noteQueuedForStranger": { get() { return noteQueuedForStranger; }, set(value) { noteQueuedForStranger = value; }, configurable: true },
  "routeUnknownWarned": { get() { return routeUnknownWarned; }, set() { throw new TypeError('Assignment to constant variable routeUnknownWarned.'); }, configurable: true },
  "noteRouteUnknownOnce": { get() { return noteRouteUnknownOnce; }, set(value) { noteRouteUnknownOnce = value; }, configurable: true },
  "parkedEntriesFor": { get() { return parkedEntriesFor; }, set(value) { parkedEntriesFor = value; }, configurable: true },
  "resendParkedMessages": { get() { return resendParkedMessages; }, set(value) { resendParkedMessages = value; }, configurable: true },
  "directTextOutboundFor": { get() { return directTextOutboundFor; }, set(value) { directTextOutboundFor = value; }, configurable: true },
  "groupTextOutboundFor": { get() { return groupTextOutboundFor; }, set(value) { groupTextOutboundFor = value; }, configurable: true },
  "TRANSIT_RETRY_STEPS_MS": { get() { return TRANSIT_RETRY_STEPS_MS; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_RETRY_STEPS_MS.'); }, configurable: true },
  "TRANSIT_RETRY_CEILING_MS": { get() { return TRANSIT_RETRY_CEILING_MS; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_RETRY_CEILING_MS.'); }, configurable: true },
  "TRANSIT_MEDIA_WINDOW": { get() { return TRANSIT_MEDIA_WINDOW; }, set() { throw new TypeError('Assignment to constant variable TRANSIT_MEDIA_WINDOW.'); }, configurable: true },
  "transitOutbox": { get() { return transitOutbox; }, set() { throw new TypeError('Assignment to constant variable transitOutbox.'); }, configurable: true },
  "transitOutboxTimer": { get() { return transitOutboxTimer; }, set(value) { transitOutboxTimer = value; }, configurable: true },
  "trackTransitSend": { get() { return trackTransitSend; }, set(value) { trackTransitSend = value; }, configurable: true },
  "transitTagInFlight": { get() { return transitTagInFlight; }, set(value) { transitTagInFlight = value; }, configurable: true },
  "transitSendSettled": { get() { return transitSendSettled; }, set(value) { transitSendSettled = value; }, configurable: true },
  "transitSendRefused": { get() { return transitSendRefused; }, set(value) { transitSendRefused = value; }, configurable: true },
  "markTransitFrameFailed": { get() { return markTransitFrameFailed; }, set(value) { markTransitFrameFailed = value; }, configurable: true },
  "transitTroubleWarned": { get() { return transitTroubleWarned; }, set() { throw new TypeError('Assignment to constant variable transitTroubleWarned.'); }, configurable: true },
  "noteTransitLinkTroubleOnce": { get() { return noteTransitLinkTroubleOnce; }, set(value) { noteTransitLinkTroubleOnce = value; }, configurable: true },
  "ensureTransitOutboxTimer": { get() { return ensureTransitOutboxTimer; }, set(value) { ensureTransitOutboxTimer = value; }, configurable: true },
  "transitLinkAnswered": { get() { return transitLinkAnswered; }, set(value) { transitLinkAnswered = value; }, configurable: true },
  "pumpTransitOutbox": { get() { return pumpTransitOutbox; }, set(value) { pumpTransitOutbox = value; }, configurable: true },
  "transitMediaInFlight": { get() { return transitMediaInFlight; }, set(value) { transitMediaInFlight = value; }, configurable: true },
  "awaitTransitWindow": { get() { return awaitTransitWindow; }, set(value) { awaitTransitWindow = value; }, configurable: true },
  "farTurnCache": { get() { return farTurnCache; }, set() { throw new TypeError('Assignment to constant variable farTurnCache.'); }, configurable: true },
  "turnServersForContact": { get() { return turnServersForContact; }, set(value) { turnServersForContact = value; }, configurable: true },
  "keepAskingWhileRinging": { get() { return keepAskingWhileRinging; }, set(value) { keepAskingWhileRinging = value; }, configurable: true },
});
