/* ---- push acknowledgements ---------------------------------------------------
 *
 * Split out of 24-pruneexpiredpolicies.js to keep each part under the ceiling.
 */
/* "Delivered" for a sleeping phone, as a messenger shows it: each push of a
   message carries a one-time token, and the device's worker (or the Android
   app) hands it back on POST /chat-push-ack the moment the push reaches it. The
   relay then tells the sender's sockets -- or the relay the message came from,
   which tells its client -- that the message reached the device. The token
   names nothing and is forgotten once used or after two days. */
const PUSH_ACK_TTL_MS = 48 * 60 * 60 * 1000;
const PUSH_ACK_MAX = Number(process.env.CHAT_PUSH_ACK_MAX || 50000);
const pushAcks = new Map();
function pushAckToken({ tag = '', fromFingerprint = '', reply = null } = {}) {
  const cleanTag = String(tag || '').slice(0, 96);
  if (!cleanTag) return '';
  const now = Date.now();
  while (pushAcks.size >= PUSH_ACK_MAX) pushAcks.delete(pushAcks.keys().next().value);
  const token = crypto.randomBytes(18).toString('base64url');
  pushAcks.set(token, { tag: cleanTag, fromFingerprint: String(fromFingerprint || ''), reply: typeof reply === 'function' ? reply : null, expiresAt: now + PUSH_ACK_TTL_MS });
  return token;
}
function takePushAck(token) {
  const key = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return false;
  const entry = pushAcks.get(key);
  if (!entry) return false;
  pushAcks.delete(key);
  if (entry.expiresAt < Date.now()) return false;
  const frame = { type: 'push-delivered', tag: entry.tag };
  let told = 0;
  if (entry.fromFingerprint) {
    for (const candidate of verifiedByFingerprint.get(entry.fromFingerprint) || []) {
      if (candidate.ws?.readyState !== WebSocket.OPEN) continue;
      safeSend(candidate.ws, frame);
      told += 1;
    }
  }
  if (!told && entry.reply) { try { entry.reply(frame); told += 1; } catch (_error) { /* gone */ } }
  return told > 0;
}
setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of pushAcks) if (entry.expiresAt < now) pushAcks.delete(token);
}, 10 * 60 * 1000).unref?.();

