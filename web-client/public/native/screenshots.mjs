// Browser screenshot export hook for P12 Module.SWGUSERFS, served at
// /native/native-screenshots.mjs. Watches onFileWritten for images written
// under /swg/screenshots/<safe>.{tga,bmp,jpg,jpeg}, keeps a bounded metadata
// ring, and triggers a detached download without adding any overlay over #canvas.

export const SCREENSHOT_MIME_TYPES = Object.freeze({
  tga: 'image/x-tga',
  bmp: 'image/bmp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
});

const SCREENSHOT_PREFIX = '/swg/screenshots/';
const SCREENSHOT_REL_PREFIX = 'screenshots/';
const SCREENSHOT_PATH_RE = /^(?:\/swg\/)?screenshots\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\.(tga|bmp|jpe?g)$/i;
const SAFE_BASENAME_RE = /^([A-Za-z0-9][A-Za-z0-9._-]{0,127})\.(tga|bmp|jpe?g)$/i;

function matchScreenshotPath(path) {
  if (typeof path !== 'string' || path.length < 17 ||
      (path.slice(0, SCREENSHOT_PREFIX.length).toLowerCase() !== SCREENSHOT_PREFIX &&
       path.slice(0, SCREENSHOT_REL_PREFIX.length).toLowerCase() !== SCREENSHOT_REL_PREFIX) ||
      path.includes('\0') || path.includes('..') || path.includes('\\')) {
    return null;
  }
  return SCREENSHOT_PATH_RE.exec(path);
}

export function isScreenshotPath(path) {
  return matchScreenshotPath(path) !== null;
}

export function screenshotMimeType(path) {
  const match = matchScreenshotPath(path);
  return match ? (SCREENSHOT_MIME_TYPES[match[2].toLowerCase()] ?? null) : null;
}

export function sanitizeDownloadName(path) {
  if (typeof path !== 'string' || path.includes('\0')) return null;
  const sep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const base = sep >= 0 ? path.slice(sep + 1) : path;
  if (SAFE_BASENAME_RE.test(base) && !base.includes('..')) {
    return base;
  }
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  if (!Object.hasOwn(SCREENSHOT_MIME_TYPES, ext)) return null;
  const stem = base
    .slice(0, dot)
    .replace(/\.{2,}/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')
    .slice(0, 128);
  if (!stem) return null;
  return `${stem}.${ext}`;
}

function snapshotBytes(data, maxBytes, copyBytes = true) {
  try {
    let buf;
    let offset = 0;
    let len;
    if (ArrayBuffer.isView(data)) {
      buf = data.buffer;
      if (buf?.detached) return null;
      offset = data.byteOffset;
      len = data.byteLength;
    } else if (data instanceof ArrayBuffer) {
      if (data.detached) return null;
      buf = data;
      len = data.byteLength;
    } else if (typeof SharedArrayBuffer === 'function' && data instanceof SharedArrayBuffer) {
      buf = data;
      len = data.byteLength;
    } else {
      return null;
    }
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(len) || len <= 0 || len > maxBytes) {
      return null;
    }
    // Validate buffer identity, detached state, and bounds without copying.
    new DataView(buf, offset, len);
    if (!copyBytes) return { byteLength: len, bytes: null };
    // Copy out of Emscripten HEAP / SharedArrayBuffer / resizable ArrayBuffer views before constructing Blob.
    const copy = new Uint8Array(len);
    copy.set(new Uint8Array(buf, offset, len));
    return { byteLength: len, bytes: copy };
  } catch {
    return null;
  }
}

function sanitizeRevokeDelayMs(value) {
  let n;
  try {
    n = Number(value);
  } catch {
    return 0;
  }
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, 0x7fffffff);
}

function triggerDownload(bytes, filename, mimeType, { doc, urlApi, BlobCtor, revokeDelayMs, pendingRevokes }) {
  const createElement = doc?.createElement;
  const createObjectURL = urlApi?.createObjectURL;
  if (typeof createElement !== 'function' ||
      typeof createObjectURL !== 'function' ||
      typeof BlobCtor !== 'function') {
    return false;
  }
  const blob = new BlobCtor([bytes], { type: mimeType });
  let url;
  let succeeded = false;
  try {
    url = createObjectURL.call(urlApi, blob);
    const anchor = createElement.call(doc, 'a');
    const clickFn = anchor?.click;
    if (!anchor || typeof clickFn !== 'function') return false;
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener noreferrer';
    anchor.hidden = true;
    const style = anchor.style;
    if (style) style.display = 'none';
    // Detached anchor click avoids inserting any DOM overlay over #canvas.
    clickFn.call(anchor);
    succeeded = true;
    return true;
  } finally {
    let revokeObjectURL;
    if (url) {
      try { revokeObjectURL = urlApi.revokeObjectURL; } catch {}
    }
    if (url && typeof revokeObjectURL === 'function') {
      if (!succeeded) {
        try { revokeObjectURL.call(urlApi, url); } catch {}
      } else {
        try {
          const safeDelay = sanitizeRevokeDelayMs(revokeDelayMs);
          let fired = false;
          const pending = { url, timer: undefined };
          const timer = setTimeout(() => {
            fired = true;
            pendingRevokes?.delete(pending);
            try { revokeObjectURL.call(urlApi, url); } catch {}
          }, safeDelay);
          if (!fired) {
            pending.timer = timer;
            pendingRevokes?.add(pending);
          }
          try { timer?.unref?.(); } catch {}
        } catch {
          try { revokeObjectURL.call(urlApi, url); } catch {}
        }
      }
    }
  }
}

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

export function createScreenshotExporter(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const readOpt = (key, fallback) => {
    if (!Object.hasOwn(opts, key)) return fallback;
    const val = opts[key];
    return val === undefined ? fallback : val;
  };
  const maxHistory = readOpt('maxHistory', 32);
  const maxBytes = readOpt('maxBytes', DEFAULT_MAX_BYTES);
  const onCapture = readOpt('onCapture', undefined);
  const autoDownload = readOpt('autoDownload', true);
  const doc = readOpt('document', globalThis.document);
  const urlApi = readOpt('url', globalThis.URL);
  const BlobCtor = readOpt('Blob', globalThis.Blob);
  const now = readOpt('now', Date.now);
  const revokeDelayMs = readOpt('revokeDelayMs', 0);
  if (!Number.isInteger(maxHistory) || maxHistory < 0) {
    throw new RangeError('maxHistory must be a non-negative integer');
  }
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('maxBytes must be a positive integer');
  }
  if (onCapture !== undefined && typeof onCapture !== 'function') {
    throw new TypeError('onCapture must be a function');
  }
  if (typeof now !== 'function') {
    throw new TypeError('now must be a function');
  }

  const history = [];
  const attached = new WeakMap();
  const pendingRevokes = new Set();
  let historyGen = 0;
  let activeAttachments = 0;

  function revokePendingUrls() {
    if (pendingRevokes.size === 0) return;
    const entries = [...pendingRevokes];
    pendingRevokes.clear();
    for (const entry of entries) {
      try { clearTimeout(entry.timer); } catch {}
      if (typeof urlApi?.revokeObjectURL === 'function') {
        try { urlApi.revokeObjectURL(entry.url); } catch {}
      }
    }
  }

  function capture(path, data) {
    const match = matchScreenshotPath(path);
    if (!match) return null;
    const snap = snapshotBytes(data, maxBytes, Boolean(autoDownload));
    if (!snap) return null;
    const byteLength = snap.byteLength;
    const filename = `${match[1]}.${match[2]}`;
    const mimeType = SCREENSHOT_MIME_TYPES[match[2].toLowerCase()] ?? null;
    if (!mimeType) return null;

    let downloaded = false;
    if (autoDownload) {
      downloaded = triggerDownload(snap.bytes, filename, mimeType, {
        doc,
        urlApi,
        BlobCtor,
        revokeDelayMs,
        pendingRevokes,
      });
    }

    const entry = Object.freeze({
      path,
      filename,
      mimeType,
      bytes: byteLength,
      timestamp: now(),
      downloaded,
    });

    if (maxHistory > 0) {
      if (history.length >= maxHistory) history.shift();
      history.push(entry);
    }

    onCapture?.(entry);
    return entry;
  }

  function attachToUserFs(userFs) {
    if (!userFs || typeof userFs !== 'object') return () => {};
    if (attached.has(userFs)) return attached.get(userFs);
    const desc = Object.getOwnPropertyDescriptor(userFs, 'onFileWritten');
    if (desc && !desc.set && (desc.writable === false || Boolean(desc.get))) return () => {};
    let inheritedAccessor = false;
    if (!desc) {
      try {
        if (!Object.isExtensible(userFs)) return () => {};
        const seen = new Set([userFs]);
        let proto = Object.getPrototypeOf(userFs);
        while (proto) {
          if (seen.has(proto) || seen.size >= 256) return () => {};
          seen.add(proto);
          const pDesc = Object.getOwnPropertyDescriptor(proto, 'onFileWritten');
          if (pDesc) {
            if (!pDesc.set && (pDesc.writable === false || Boolean(pDesc.get))) return () => {};
            if (pDesc.set) inheritedAccessor = true;
            break;
          }
          proto = Object.getPrototypeOf(proto);
        }
      } catch {
        return () => {};
      }
    }

    const hadOwn = Object.hasOwn(userFs, 'onFileWritten');
    let prevRaw;
    try {
      prevRaw = userFs.onFileWritten;
    } catch {
      return () => {};
    }
    const previous = typeof prevRaw === 'function' ? prevRaw : null;

    let detached = false;
    const wrapped = function onFileWritten(path, data) {
      try {
        if (previous) return previous.apply(this, arguments);
      } finally {
        if (!detached) {
          try {
            if (data === undefined && typeof path === 'string' &&
                typeof userFs.readFile === 'function') {
              if (matchScreenshotPath(path)) {
                const relPath = path[0] === '/' ? path.slice(5) : path;
                const gen = historyGen;
                const readResult = userFs.readFile(relPath);
                if (readResult && typeof readResult.then === 'function') {
                  readResult.then(
                    resolved => {
                      if (!detached && gen === historyGen) {
                        try { capture(path, resolved); } catch {}
                      }
                    },
                    () => {},
                  );
                } else {
                  capture(path, readResult);
                }
              }
            } else {
              capture(path, data);
            }
          } catch {
            // Never interrupt userfs persistence if screenshot export fails.
          }
        }
      }
      return undefined;
    };

    const detach = () => {
      if (detached) return;
      detached = true;
      activeAttachments = Math.max(0, activeAttachments - 1);
      try {
        if (userFs.onFileWritten === wrapped) {
          if (hadOwn) userFs.onFileWritten = prevRaw;
          else delete userFs.onFileWritten;
        }
      } catch {
        // Best-effort detach if descriptor became locked or accessor threw.
      }
      attached.delete(userFs);
      if (activeAttachments === 0) revokePendingUrls();
    };

    try {
      if (inheritedAccessor) {
        Object.defineProperty(userFs, 'onFileWritten', {
          value: wrapped,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      } else {
        userFs.onFileWritten = wrapped;
      }
    } catch {
      return () => {};
    }
    activeAttachments += 1;
    attached.set(userFs, detach);
    return detach;
  }

  function getHistory() {
    return history.slice();
  }

  function clearHistory() {
    historyGen += 1;
    history.length = 0;
  }

  return { capture, attachToUserFs, getHistory, clearHistory };
}
