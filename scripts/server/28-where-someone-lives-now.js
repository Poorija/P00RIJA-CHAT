/* ---- where someone lives now -------------------------------------------------
 *
 * A person changes relay by typing another address, because the one they used
 * is blocked, or slower, or gone. Nothing told the old relay: it kept them as a
 * resident for ninety days, queued what was written to them there, rang their
 * phone about it, and the message was never collected — their app was on the
 * new relay. Everybody still holding the old card wrote into that mailbox.
 *
 * So an app that has proved its key says, signed with that key, "I am on this
 * relay now" ({ v: 1, type: 'home-here', fp, to, at }). The relay keeps it and
 * shows it to every other relay of the family — over its own link, or through a
 * member that has one when a path between two of them is closed. A relay that
 * holds mail for the person, and has not seen them since the statement reached
 * it, sends copies on to where they are, stops calling itself their home, and
 * says so to whoever asks. It keeps its own copy until its retention ends: a
 * second device of the account that still comes here loses nothing, and the app
 * files a message once however many times it arrives.
 *
 * The statement is the person's own: no relay can write one, and an older one
 * never displaces a newer one. */
const HOME_CLAIMS_PATH = process.env.CHAT_HOME_CLAIMS_PATH || path.join(path.dirname(KNOWN_IDENTITIES_PATH), 'home-claims.json');
const HOME_CLAIM_KEEP_MS = Number(process.env.CHAT_HOME_CLAIM_KEEP_MS || 90 * 24 * 60 * 60 * 1000);
const HOME_CLAIM_SPREAD_MS = Math.max(500, Number(process.env.CHAT_HOME_CLAIM_SPREAD_MS || 2 * 60 * 1000));
const HOME_CLAIM_MAX = 20000;
/* Claims another relay may hand this one in a minute; the rest it is asked to
   bring again, which it does until one is taken. */
const HOME_CLAIM_PER_MINUTE = Number(process.env.CHAT_HOME_CLAIM_PER_MINUTE || 600);
const homeClaimCounts = new WeakMap();
function homeClaimAllowed(link) {
  const now = Date.now();
  const seen = homeClaimCounts.get(link);
  if (!seen || now - seen.since > 60000) {
    homeClaimCounts.set(link, { since: now, count: 1 });
    return true;
  }
  seen.count += 1;
  return seen.count <= HOME_CLAIM_PER_MINUTE;
}
/* How many people's claims one network address may have standing here through
   its own apps, once the store is half full: keys are free to make, so without
   this one address could fill it. Counted in memory only, so no address is
   written down; after a restart the count starts again. */
const claimSources = guestRules.createClaimSources(
  Number(process.env.CHAT_HOME_CLAIM_PER_SOURCE ?? 200) || 0,
  Number(process.env.CHAT_HOME_CLAIM_CAP_FROM ?? HOME_CLAIM_MAX / 2) || 0);
const homeClaims = new Map();
/* Which members have said they hold a claim of this relay's people:
   fingerprint -> Map(relay id -> the claim's `at` they hold). */
const homeClaimHeld = new Map();
let homeClaimsDirty = null;
function loadHomeClaims() {
  try {
    const raw = readWholeStore('home-claims', HOME_CLAIMS_PATH) || {};
    for (const [fp, claim] of Object.entries(raw)) {
      if (claim?.statement?.fp === fp && Date.now() - Number(claim.receivedAt || 0) < HOME_CLAIM_KEEP_MS) homeClaims.set(fp, claim);
    }
  } catch (error) { console.warn('[Relay] home claims not read:', error.message); }
}
function saveHomeClaims() {
  if (homeClaimsDirty) return;
  homeClaimsDirty = setTimeout(() => {
    homeClaimsDirty = null;
    try { writeWholeStore('home-claims', HOME_CLAIMS_PATH, Object.fromEntries(homeClaims)); } catch (error) { console.warn('[Relay] home claims not saved:', error.message); }
  }, 1000);
  homeClaimsDirty.unref?.();
}
loadHomeClaims();
function homeClaimOf(fingerprint) {
  const claim = homeClaims.get(fingerprint);
  return claim && Date.now() - claim.receivedAt < HOME_CLAIM_KEEP_MS ? claim : null;
}
function dropExpiredHomeClaims() {
  for (const key of Array.from(homeClaims.keys())) {
    if (homeClaimOf(key)) continue;
    homeClaims.delete(key);
    homeClaimHeld.delete(key);
    claimSources.drop(key);
  }
}
/* Takes a signed statement: 'new', 'held' (this one, already), or why not. */
function takeHomeClaim(signed) {
  const verdict = guestRules.verifyIdentityStatement(signed, { type: 'home-here' });
  if (!verdict.ok) return verdict.reason;
  const { fp, to, at } = signed.statement;
  if (to !== relayIdentity.id && !directoryMembers().includes(to)) return 'not-family';
  const held = homeClaimOf(fp);
  if (held && at === held.statement.at && to === held.statement.to) return 'held';
  if (held && at <= held.statement.at) return 'older';
  if (!homeClaims.has(fp) && homeClaims.size >= HOME_CLAIM_MAX) {
    dropExpiredHomeClaims();
    if (homeClaims.size >= HOME_CLAIM_MAX) {
      const drop = guestRules.claimToDrop(homeClaims.keys(), (key) => provenIdentities.has(key) || offlineBoxes.has(key));
      if (drop === null) return 'full';
      homeClaims.delete(drop);
      homeClaimHeld.delete(drop);
      claimSources.drop(drop);
    }
  }
  homeClaims.delete(fp);
  homeClaims.set(fp, { statement: signed.statement, sig: signed.sig, publicKeyData: signed.publicKeyData, receivedAt: Date.now() });
  saveHomeClaims();
  return 'new';
}
/* The claim that says this person is somewhere else: newer than the last time
   this relay saw them prove their key, and nobody of theirs connected here. */
function livesElsewhere(fingerprint) {
  const claim = homeClaimOf(fingerprint);
  if (!claim || claim.statement.to === relayIdentity.id) return null;
  if (claim.receivedAt <= (provenIdentities.get(fingerprint) || 0)) return null;
  if (residentSocketUp(fingerprint)) return null;
  return claim;
}
/* Copies of what waits here, on to where they are. True when something was
   handed to a link. */
function forwardElsewhere(fingerprint, items = null) {
  const claim = livesElsewhere(fingerprint);
  if (!claim) return false;
  const to = claim.statement.to;
  const waiting = (items || offlineBoxes.get(fingerprint) || [])
    .filter((item) => item.via !== to && item.copiedTo !== to && (Number(item.hops) || 0) < GUEST_FORWARD_HOPS);
  if (!waiting.length) return false;
  return forwardMail(to, fingerprint, waiting, {
    onQueued: (item) => { item.copiedTo = to; saveOfflineBox(fingerprint); },
  });
}
/* To every other member, until each has said it holds this one. */
function spreadHomeClaim(fingerprint) {
  const claim = homeClaimOf(fingerprint);
  if (!claim || claim.statement.to !== relayIdentity.id) return;
  const at = claim.statement.at;
  if (!homeClaimHeld.has(fingerprint)) homeClaimHeld.set(fingerprint, new Map());
  const held = homeClaimHeld.get(fingerprint);
  for (const id of directoryMembers()) {
    if (id === relayIdentity.id || held.get(id) >= at) continue;
    sendToRelay(id, { type: 'home-claim', statement: claim.statement, sig: claim.sig, publicKeyData: claim.publicKeyData }, (answer) => {
      if (answer?.type === 'claim-ok') held.set(id, at);
    }, 'home-claim');
  }
  while (homeClaimHeld.size > HOME_CLAIM_MAX) homeClaimHeld.delete(homeClaimHeld.keys().next().value);
}
/* From the person's own app, on its socket here. */
function acceptHomeHere(record, message) {
  const statement = message.statement;
  if (record.guest || !statement || statement.fp !== record.fingerprint || statement.to !== relayIdentity.id) return;
  /* A new place only while the address has one left; somebody already held may
     always say again where they are. */
  const source = guestRules.claimSourceOf(record.securityAddress, isPublicIp);
  if (!homeClaimOf(statement.fp) && !claimSources.allows(source, homeClaims.size)) return;
  const verdict = takeHomeClaim({ statement, sig: message.sig, publicKeyData: record.publicKeyData });
  if (verdict !== 'new' && verdict !== 'held') return;
  claimSources.hold(statement.fp, source);
  /* Moved away from here once, and back: the old forwarding ends. */
  if (guestBook.movedTo(statement.fp)) guestBook.clearMoved(statement.fp);
  if (verdict === 'new') spreadHomeClaim(statement.fp);
  safeSend(record.ws, { type: 'home-here-ok', at: statement.at });
}
/* From another relay of the family, sealed to this one. */
function receiveHomeClaim(inner, answer) {
  const signed = { statement: inner?.statement, sig: inner?.sig, publicKeyData: inner?.publicKeyData };
  const verdict = takeHomeClaim(signed);
  if (verdict !== 'new' && verdict !== 'held') {
    answer({ type: 'error', reason: 'transit-rejected' });
    return;
  }
  answer({ type: 'claim-ok' });
  if (verdict === 'new') {
    const fp = signed.statement.fp;
    if (livesElsewhere(fp) && (offlineBoxes.get(fp) || []).length) {
      console.log(`[Relay] ${fp.slice(0, 12)} lives at ${signed.statement.to.slice(0, 12)} now; what waits here follows`);
      forwardElsewhere(fp);
    }
  }
}
/* A relay that was out of reach gets the claim, and mail that could not be
   handed on is tried again. */
setInterval(() => {
  try {
    dropExpiredHomeClaims();
    for (const [fp, claim] of homeClaims) {
      if (claim.statement.to === relayIdentity.id) {
        if (Date.now() - claim.receivedAt < MOVE_PENDING_MS) spreadHomeClaim(fp);
      } else if (offlineBoxes.has(fp)) forwardElsewhere(fp);
    }
  } catch (error) { console.warn('[Relay] home claim sweep failed:', error.message); }
}, HOME_CLAIM_SPREAD_MS).unref?.();
