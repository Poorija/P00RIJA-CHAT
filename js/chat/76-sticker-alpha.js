/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Video stickers with a clear background, in Safari.
 *
 * A WebM keeps its transparency as a second VP9 picture beside each frame.
 * Safari plays the first and drops the second, on an iPhone and on a Mac, so a
 * sticker stood in a solid box. Here the two are read out of the file, decoded
 * on this device and put together into an animated PNG, which Safari draws with
 * its transparency. Other browsers play the video as it is.
 *
 * The file comes from whoever sent it: it is read within fixed limits, and one
 * that does not fit them is shown as the video it is. */

/* Large enough to stay sharp on a phone; every frame of it is held while it
   moves. */
const ALPHA_EDGE = 288;
/* In the picker, where a screenful moves at once in small cells: smaller, and
   every second frame, for an eighth of the work and the memory. */
const ALPHA_CELL = { edge: 160, every: 2 };
const ALPHA_MAX_BYTES = 4 * 1024 * 1024;
const ALPHA_MAX_FRAMES = 180;
const ALPHA_MAX_SIDE = 1024;
/* Pictures made in this page, kept up to this many bytes; those on the page
   are never let go. */
const ALPHA_KEPT_BYTES = 64 * 1024 * 1024;
/* source address -> { url, bytes }, url '' for "play the video" */
const alphaPictures = new Map();
const alphaJobs = new Map();
/* The conversation's and the picker's wait in lines of their own, so a screenful
   of cells does not hold up a message. */
const alphaQueues = { full: Promise.resolve(), cell: Promise.resolve() };

function videoAlphaNeeded() {
  return /^Apple/.test(navigator.vendor || '') && typeof VideoDecoder === 'function' && typeof CompressionStream === 'function';
}

/* ---- reading the file --------------------------------------------------- */

/* Elements whose children are read; the rest are values or passed over. */
const WEBM_PARENTS = new Set([0x18538067, 0x1549A966, 0x1654AE6B, 0xAE, 0xE0, 0x1F43B675, 0xA0, 0x75A1, 0xA6]);

/* The frames of a WebM and the transparency beside each, or null when there is
   none to restore or the file is not one this reads. */
function readWebmAlpha(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 64 || bytes.length > ALPHA_MAX_BYTES) return null;
  /* A length-prefixed number: how long it is is said by its first bit. */
  const number = (at, keepMarker) => {
    const first = bytes[at];
    if (!first) return null;
    const length = Math.clz32(first) - 23;
    if (at + length > bytes.length) return null;
    let value = keepMarker ? first : first & (0xff >> length);
    let unknown = !keepMarker && value === (0xff >> length);
    for (let i = 1; i < length; i += 1) {
      value = value * 256 + bytes[at + i];
      unknown = unknown && bytes[at + i] === 0xff;
    }
    return { value, length, unknown };
  };
  const uint = (from, to) => bytes.subarray(from, to).reduce((sum, byte) => sum * 256 + byte, 0);
  const found = { width: 0, height: 0, frames: [] };
  let scale = 1000000;
  let cluster = 0;
  let group = null;
  let broken = false;
  const block = (from, to, key) => {
    const track = number(from, false);
    if (!track || from + track.length + 3 > to) return null;
    const head = from + track.length;
    /* Laced frames are not used for video of this kind. */
    if (bytes[head + 2] & 0x06) { broken = true; return null; }
    const time = ((bytes[head] << 24) >> 16) | bytes[head + 1];
    return { ms: (cluster + time) * (scale / 1000000), key: key ?? Boolean(bytes[head + 2] & 0x80), color: bytes.subarray(head + 3, to), alpha: null };
  };
  const walk = (from, end, depth) => {
    let at = from;
    while (at < end && !broken) {
      const id = number(at, true);
      const size = id ? number(at + id.length, false) : null;
      if (!size) return;
      const start = at + id.length + size.length;
      const stop = size.unknown ? end : Math.min(end, start + size.value);
      if (id.value === 0xA0) {
        /* A group inside a group is not a file this reads. */
        if (group) { broken = true; return; }
        const own = { block: null, alpha: null, key: true };
        group = own;
        walk(start, stop, depth + 1);
        const frame = own.block ? block(own.block[0], own.block[1], own.key) : null;
        if (frame) { frame.alpha = own.alpha; found.frames.push(frame); }
        group = null;
      } else if (WEBM_PARENTS.has(id.value)) {
        if (depth < 8) walk(start, stop, depth + 1);
      } else if (id.value === 0x2AD7B1) scale = uint(start, stop) || scale;
      else if (id.value === 0xE7) cluster = uint(start, stop);
      else if (id.value === 0xB0) found.width = uint(start, stop);
      else if (id.value === 0xBA) found.height = uint(start, stop);
      else if (id.value === 0xA1 && group) group.block = [start, stop];
      else if (id.value === 0xFB && group) group.key = false;
      else if (id.value === 0xA5 && group) group.alpha = bytes.subarray(start, stop);
      else if (id.value === 0xA3) { const frame = block(start, stop); if (frame) found.frames.push(frame); }
      if (found.frames.length > ALPHA_MAX_FRAMES) broken = true;
      /* An unfinished size reaches the end; nothing may stand still. */
      if (stop <= at) return;
      at = stop;
    }
  };
  walk(0, bytes.length, 0);
  const { width, height, frames } = found;
  if (broken || !frames.length || width < 1 || height < 1 || width > ALPHA_MAX_SIDE || height > ALPHA_MAX_SIDE) return null;
  if (!frames[0].key || frames.some((frame) => !frame.alpha?.length || !frame.color.length)) return null;
  return found;
}

/* ---- decoding ------------------------------------------------------------ */

/* One VP9 stream, each picture handed to `take` as it comes and let go. */
function decodeVp9(frames, part, take) {
  return new Promise((resolve, reject) => {
    let index = 0;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try { decoder.close(); } catch (_error) { /* already */ }
      if (error) reject(error); else resolve(index);
    };
    const timer = window.setTimeout(() => finish(new Error('the decoder did not answer')), 20000);
    const decoder = new VideoDecoder({
      output: (picture) => {
        try { take(picture, index); index += 1; } catch (error) { finish(error); } finally { picture.close(); }
      },
      error: (error) => finish(error),
    });
    try {
      decoder.configure({ codec: 'vp09.00.31.08' });
      frames.forEach((frame, n) => {
        /* The transparency stream has its key frames where the picture has. */
        decoder.decode(new EncodedVideoChunk({ type: frame.key ? 'key' : 'delta', timestamp: n * 1000, data: frame[part] }));
      });
      decoder.flush().then(() => finish(), finish);
    } catch (error) { finish(error); }
  });
}

/* ---- the animated PNG ----------------------------------------------------- */

const PNG_CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i += 1) crc = PNG_CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}
function pngNumbers(...fields) {
  const out = new Uint8Array(fields.reduce((sum, [, size]) => sum + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  fields.forEach(([value, size]) => {
    if (size === 4) view.setUint32(at, value); else if (size === 2) view.setUint16(at, value); else view.setUint8(at, value);
    at += size;
  });
  return out;
}
/* One frame's rows, each byte as its difference from the pixel to its left,
   compressed as PNG wants it. */
async function pngFrameData(rgba, width, height) {
  const row = width * 4;
  const filtered = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const from = y * row;
    const to = y * (row + 1);
    filtered[to] = 1;
    for (let x = 0; x < row; x += 1) filtered[to + 1 + x] = (rgba[from + x] - (x >= 4 ? rgba[from + x - 4] : 0)) & 255;
  }
  const stream = new Blob([filtered]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function animatedPng(width, height, frames) {
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', pngNumbers([width, 4], [height, 4], [8, 1], [6, 1], [0, 1], [0, 1], [0, 1])),
    /* Plays: 0, which is for ever. */
    pngChunk('acTL', pngNumbers([frames.length, 4], [0, 4]))];
  let sequence = 0;
  frames.forEach((frame, index) => {
    parts.push(pngChunk('fcTL', pngNumbers([sequence, 4], [width, 4], [height, 4], [0, 4], [0, 4], [frame.ms, 2], [1000, 2], [0, 1], [0, 1])));
    sequence += 1;
    if (!index) { parts.push(pngChunk('IDAT', frame.data)); return; }
    const numbered = new Uint8Array(4 + frame.data.length);
    new DataView(numbered.buffer).setUint32(0, sequence);
    numbered.set(frame.data, 4);
    sequence += 1;
    parts.push(pngChunk('fdAT', numbered));
  });
  parts.push(pngChunk('IEND', new Uint8Array(0)));
  return new Blob(parts, { type: 'image/png' });
}

/* The sticker with its clear background: its frames as pictures, or only the
   first with `still`. Null when the file has no transparency to restore. */
async function alphaCanvasFrames(blob, { still = false, edge = ALPHA_EDGE, every = 1 } = {}) {
  const file = readWebmAlpha(await blob.arrayBuffer());
  if (!file) return null;
  const frames = still ? file.frames.slice(0, 1) : file.frames;
  const fit = Math.min(1, edge / Math.max(file.width, file.height));
  const width = Math.max(1, Math.round(file.width * fit));
  const height = Math.max(1, Math.round(file.height * fit));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const read = (picture) => {
    paint.clearRect(0, 0, width, height);
    paint.drawImage(picture, 0, 0, width, height);
    return paint.getImageData(0, 0, width, height).data;
  };
  const masks = [];
  await decodeVp9(frames, 'alpha', (picture, index) => {
    /* Every frame is decoded, each building on the last; only those kept are
       read. */
    if (index % every) return;
    const data = read(picture);
    const mask = new Uint8Array(width * height);
    /* The transparency is the brightness of its picture. */
    for (let i = 0; i < mask.length; i += 1) mask[i] = data[i * 4];
    masks[index] = mask;
  });
  const lasts = (index) => {
    const next = frames[index + 1];
    const gap = next ? next.ms - frames[index].ms : (index ? frames[index].ms - frames[index - 1].ms : 33);
    return Math.max(10, Math.round(gap) || 33);
  };
  const made = [];
  await decodeVp9(frames, 'color', (picture, index) => {
    const mask = masks[index];
    if (!mask) return;
    const data = read(picture);
    for (let i = 0; i < mask.length; i += 1) data[i * 4 + 3] = mask[i];
    /* A kept frame stays for as long as it and those left out after it. */
    let ms = 0;
    for (let n = index; n < Math.min(frames.length, index + every); n += 1) ms += lasts(n);
    made.push({ rgba: new Uint8ClampedArray(data), ms: Math.min(1000, ms) });
  });
  return made.length ? { width, height, frames: made } : null;
}
async function alphaPictureFrom(blob, size = {}) {
  const decoded = await alphaCanvasFrames(blob, size);
  if (!decoded) return null;
  const frames = [];
  for (const frame of decoded.frames) {
    // eslint-disable-next-line no-await-in-loop
    frames.push({ ms: frame.ms, data: await pngFrameData(frame.rgba, decoded.width, decoded.height) });
    frame.rgba = null;
  }
  return animatedPng(decoded.width, decoded.height, frames);
}
/* The first frame, clear background and all, for the still of a sticker
   (56-sticker-motion.js videoStill). */
async function alphaStill(blob) {
  const decoded = await alphaCanvasFrames(blob, { still: true, edge: STICKER_THUMB_EDGE }).catch(() => null);
  if (!decoded) return null;
  const canvas = document.createElement('canvas');
  canvas.width = decoded.width;
  canvas.height = decoded.height;
  canvas.getContext('2d').putImageData(new ImageData(decoded.frames[0].rgba, decoded.width, decoded.height), 0, 0);
  return canvasStill(canvas);
}

/* ---- on the page ---------------------------------------------------------- */

/* The picture made for a video, once there is one. */
function alphaPictureUrl(source) {
  return alphaPictures.get(source)?.url || '';
}
function trimAlphaPictures() {
  let kept = Array.from(alphaPictures.values()).reduce((sum, item) => sum + item.bytes, 0);
  for (const [source, { url, bytes }] of Array.from(alphaPictures)) {
    if (kept <= ALPHA_KEPT_BYTES) return;
    if (!url || document.querySelector(`[src="${CSS.escape(url)}"], [data-lazy-src="${CSS.escape(url)}"]`)) continue;
    alphaPictures.delete(source);
    URL.revokeObjectURL(url);
    kept -= bytes;
  }
}
/* One at a time in each line: each takes a decoder and a canvas. `wanted`
   says, when its turn comes, whether anything on the page still waits for it. */
function prepareAlphaPicture(source, { cell = false, wanted = null } = {}) {
  if (alphaPictures.has(source)) return Promise.resolve(alphaPictureUrl(source));
  if (!alphaJobs.has(source)) {
    const line = cell ? 'cell' : 'full';
    const job = alphaQueues[line].then(async () => {
      let url = '';
      let bytes = 0;
      if (wanted && !wanted()) { alphaJobs.delete(source); return ''; }
      try {
        const picture = await alphaPictureFrom(await (await fetch(source)).blob(), cell ? ALPHA_CELL : {});
        if (picture) {
          bytes = picture.size;
          url = URL.createObjectURL(picture);
          /* Read before it takes the video's place, so nothing blinks. */
          const probe = new Image();
          probe.src = url;
          await probe.decode().catch(() => {});
        }
      } catch (error) {
        console.warn('[Stickers] a clear background could not be restored:', error?.message || error);
      }
      alphaPictures.set(source, { url, bytes });
      alphaJobs.delete(source);
      /* After the one just made has been put on the page. */
      window.setTimeout(trimAlphaPictures, 2000);
      return url;
    });
    alphaJobs.set(source, job);
    alphaQueues[line] = job.catch(() => {});
  }
  return alphaJobs.get(source);
}

/* The picture that takes a video's place on the page. */
function alphaImageFor(video, source) {
  const picture = document.createElement('img');
  picture.className = video.className;
  picture.alt = '';
  picture.draggable = false;
  const shape = video.style.aspectRatio;
  if (shape) picture.style.aspectRatio = shape;
  /* Already looping; the thread need not look. */
  picture.dataset.loopChecked = '1';
  picture.dataset.alphaPicture = '1';
  picture.dataset.alphaSource = source;
  picture.addEventListener('load', () => {
    picture.classList.add('is-ready');
    if (picture.classList.contains('is-motion')) picture.closest(MOTION_HOLDERS)?.classList.add('motion-ready');
  });
  return picture;
}
function showAlphaPicture(picture, url, lazy) {
  if (lazy) picture.setAttribute('data-lazy-src', url);
  picture.src = url;
}

/* A video sticker that is on the page and has its source: in Safari a picture
   takes its place, its first frame at once and the moving one when it has been
   made; the video shows when there is nothing to restore. Until it is known
   which, neither is shown. */
function restoreStickerAlpha(video) {
  if (!videoAlphaNeeded() || !(video instanceof HTMLVideoElement) || video.dataset.alphaState) return;
  const source = video.getAttribute('src') || '';
  if (!source.startsWith('blob:')) return;
  if (alphaPictures.has(source) && !alphaPictureUrl(source)) return;
  video.dataset.alphaState = 'waiting';
  video.style.visibility = 'hidden';
  const lazy = video.hasAttribute('data-lazy-src');
  const stillThere = () => video.isConnected && video.getAttribute('src') === source;
  const showVideo = () => {
    video.style.visibility = '';
    video.dataset.alphaState = 'video';
  };
  const takePlace = (url) => {
    const picture = alphaImageFor(video, source);
    showAlphaPicture(picture, url, lazy);
    video.replaceWith(picture);
    video.pause();
    video.removeAttribute('src');
    video.load();
    return picture;
  };
  (async () => {
    if (alphaPictureUrl(source)) {
      if (stillThere()) takePlace(alphaPictureUrl(source));
      return;
    }
    const still = await alphaStill(await (await fetch(source)).blob()).catch(() => null);
    if (!stillThere()) {
      delete video.dataset.alphaState;
      video.style.visibility = '';
      return;
    }
    if (!still) { alphaPictures.set(source, { url: '', bytes: 0 }); showVideo(); return; }
    const first = URL.createObjectURL(still);
    const picture = takePlace(first);
    const url = await prepareAlphaPicture(source, {
      cell: lazy,
      wanted: () => Boolean(document.querySelector(`img[data-alpha-source="${CSS.escape(source)}"]`)),
    });
    /* The thread may have drawn the bubble again meanwhile: every picture of
       this sticker that is still the first frame moves now. */
    if (url) {
      document.querySelectorAll(`img[data-alpha-source="${CSS.escape(source)}"]`).forEach((node) => showAlphaPicture(node, url, lazy));
      if (!picture.isConnected) showAlphaPicture(picture, url, lazy);
    }
    window.setTimeout(() => {
      if (!document.querySelector(`[src="${CSS.escape(first)}"]`)) URL.revokeObjectURL(first);
    }, 5000);
  })().catch((error) => {
    console.warn('[Stickers] a clear background could not be restored:', error?.message || error);
    if (stillThere()) showVideo();
  });
}

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "ALPHA_EDGE": { get() { return ALPHA_EDGE; }, set() { throw new TypeError('Assignment to constant variable ALPHA_EDGE.'); }, configurable: true },
  "ALPHA_CELL": { get() { return ALPHA_CELL; }, set() { throw new TypeError('Assignment to constant variable ALPHA_CELL.'); }, configurable: true },
  "ALPHA_MAX_BYTES": { get() { return ALPHA_MAX_BYTES; }, set() { throw new TypeError('Assignment to constant variable ALPHA_MAX_BYTES.'); }, configurable: true },
  "ALPHA_MAX_FRAMES": { get() { return ALPHA_MAX_FRAMES; }, set() { throw new TypeError('Assignment to constant variable ALPHA_MAX_FRAMES.'); }, configurable: true },
  "ALPHA_MAX_SIDE": { get() { return ALPHA_MAX_SIDE; }, set() { throw new TypeError('Assignment to constant variable ALPHA_MAX_SIDE.'); }, configurable: true },
  "ALPHA_KEPT_BYTES": { get() { return ALPHA_KEPT_BYTES; }, set() { throw new TypeError('Assignment to constant variable ALPHA_KEPT_BYTES.'); }, configurable: true },
  "alphaPictures": { get() { return alphaPictures; }, set() { throw new TypeError('Assignment to constant variable alphaPictures.'); }, configurable: true },
  "alphaJobs": { get() { return alphaJobs; }, set() { throw new TypeError('Assignment to constant variable alphaJobs.'); }, configurable: true },
  "alphaQueues": { get() { return alphaQueues; }, set() { throw new TypeError('Assignment to constant variable alphaQueues.'); }, configurable: true },
  "videoAlphaNeeded": { get() { return videoAlphaNeeded; }, set(value) { videoAlphaNeeded = value; }, configurable: true },
  "WEBM_PARENTS": { get() { return WEBM_PARENTS; }, set() { throw new TypeError('Assignment to constant variable WEBM_PARENTS.'); }, configurable: true },
  "readWebmAlpha": { get() { return readWebmAlpha; }, set(value) { readWebmAlpha = value; }, configurable: true },
  "decodeVp9": { get() { return decodeVp9; }, set(value) { decodeVp9 = value; }, configurable: true },
  "PNG_CRC": { get() { return PNG_CRC; }, set() { throw new TypeError('Assignment to constant variable PNG_CRC.'); }, configurable: true },
  "pngChunk": { get() { return pngChunk; }, set(value) { pngChunk = value; }, configurable: true },
  "pngNumbers": { get() { return pngNumbers; }, set(value) { pngNumbers = value; }, configurable: true },
  "pngFrameData": { get() { return pngFrameData; }, set(value) { pngFrameData = value; }, configurable: true },
  "animatedPng": { get() { return animatedPng; }, set(value) { animatedPng = value; }, configurable: true },
  "alphaCanvasFrames": { get() { return alphaCanvasFrames; }, set(value) { alphaCanvasFrames = value; }, configurable: true },
  "alphaPictureFrom": { get() { return alphaPictureFrom; }, set(value) { alphaPictureFrom = value; }, configurable: true },
  "alphaStill": { get() { return alphaStill; }, set(value) { alphaStill = value; }, configurable: true },
  "alphaPictureUrl": { get() { return alphaPictureUrl; }, set(value) { alphaPictureUrl = value; }, configurable: true },
  "trimAlphaPictures": { get() { return trimAlphaPictures; }, set(value) { trimAlphaPictures = value; }, configurable: true },
  "prepareAlphaPicture": { get() { return prepareAlphaPicture; }, set(value) { prepareAlphaPicture = value; }, configurable: true },
  "alphaImageFor": { get() { return alphaImageFor; }, set(value) { alphaImageFor = value; }, configurable: true },
  "showAlphaPicture": { get() { return showAlphaPicture; }, set(value) { showAlphaPicture = value; }, configurable: true },
  "restoreStickerAlpha": { get() { return restoreStickerAlpha; }, set(value) { restoreStickerAlpha = value; }, configurable: true },
});
