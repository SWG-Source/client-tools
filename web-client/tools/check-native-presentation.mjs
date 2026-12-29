// Progress in a confirmed, continuously running gameplay window. The caller
// supplies the window. No access to the page, gateway or underlying frames.
import { fstatSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parseUniqueJson } from '../lib/unique-json.js';
import { screenSnapshot } from '../public/native/boot.mjs';

const limit = 2 ** 20;
const stdinTimeoutMs = 15_000;
const minWindowMs = 15_000;
const maxGapMs = 7_500;
const stallMs = 10_000;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function timestamp(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value === 0 ? 0 : value;
  if (typeof value !== 'string' || !ISO_RE.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isSafeInteger(ms) && ms >= 0 && new Date(ms).toISOString() === value ? (ms === 0 ? 0 : ms) : null;
}

// A counter reset or a change of bridge invalidates the window. A single
// advancing sample after a long pause must not erase an earlier freeze.
export function evaluatePresentation(samples) {
  const hold = reason => ({ ok: false, reason });
  if (!Array.isArray(samples) || !samples.length || samples.length > 10_000) return hold('samples');
  let first, prev, prevTime, start, lastChange;
  let longestFlatMs = 0, longestFlatUpperMs = 0, largestGapMs = 0;
  let wasFlat = false;
  const probe = { swgScreen: null };
  for (let i = 0; i < samples.length; i++) {
    if (!Object.hasOwn(samples, i)) return hold('shape');
    const row = samples[i];
    if (!Array.isArray(row) || row.length !== 2 || !Object.hasOwn(row, 0) || !Object.hasOwn(row, 1)) return hold('shape');
    const time = timestamp(row[0]);
    if (time === null || (prev && time <= prevTime)) return hold('time');
    probe.swgScreen = row[1];
    const s = screenSnapshot(probe);
    if (!s || !s.active || !s.shown || !s.width || !s.height) return hold('no-display');
    if (!prev) {
      first = s;
      start = lastChange = time;
    } else {
      if (s.id !== first.id) return hold('restarted');
      if (s.width !== first.width || s.height !== first.height) return hold('resized');
      if (s.shown < prev.shown || s.failed < prev.failed || s.displayMs < prev.displayMs) return hold('reset');
      largestGapMs = Math.max(largestGapMs, time - prevTime);
      if (s.shown !== prev.shown) {
        if (wasFlat) longestFlatUpperMs = Math.max(longestFlatUpperMs, time - lastChange);
        lastChange = time;
        wasFlat = false;
      } else {
        const flatSpan = time - lastChange;
        longestFlatMs = Math.max(longestFlatMs, flatSpan);
        longestFlatUpperMs = Math.max(longestFlatUpperMs, flatSpan);
        wasFlat = true;
      }
    }
    prevTime = time;
    prev = s;
  }
  const durationMs = prevTime - start;
  const shown = prev.shown - first.shown;
  const failed = prev.failed - first.failed;
  const reason = failed ? 'display-error'
    : (longestFlatMs >= stallMs || longestFlatUpperMs > stallMs) ? 'stalled'
    : largestGapMs > maxGapMs ? 'sparse'
    : durationMs < minWindowMs || !shown ? 'insufficient'
    : 'advancing';
  return { ok: reason === 'advancing', reason, samples: samples.length,
    durationMs, shown, failed, longestFlatMs, largestGapMs };
}

export async function readBoundedStdin(stream = process.stdin, { maxBytes = limit, timeoutMs = stdinTimeoutMs } = {}) {
  let timer;
  try {
    let count = 0;
    const chunks = [];
    timer = setTimeout(() => {
      stream.destroy?.(new Error('stdin timeout'));
    }, timeoutMs);
    timer.unref?.();
    for await (const chunk of stream) {
      if (!Buffer.isBuffer(chunk)) {
        stream.destroy?.();
        throw Error();
      }
      count += chunk.length;
      if (count > maxBytes) {
        stream.destroy?.();
        throw Error();
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, count);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main() {
  try {
    if (process.argv.length > 2) throw Error();
    let stat;
    try { stat = fstatSync(0); } catch {}
    if (stat?.isFile() && stat.size > limit) throw Error();
    const raw = await readBoundedStdin(process.stdin, { maxBytes: limit, timeoutMs: stdinTimeoutMs });
    const text = UTF8_FATAL.decode(raw);
    const input = parseUniqueJson(text);
    const result = evaluatePresentation(input);
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch {
    // A parse error can include parts of the supplied recording.
    console.error('Expected a JSON array of [timestamp, screen snapshot] pairs on stdin, up to 1 MiB.');
    return 2;
  }
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = await main();
}
