// Receives the page's frame records (POST /native/perf, ?perf=1 only) and appends them
// to a private local folder (runtime/perf by default; runtime/ is never committed). Nothing is
// sent anywhere else. Every record is rebuilt from an allow-list of fields with checked types,
// so free text (names, chat, paths) cannot be stored even if a page tried.
import { appendFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const PERF_MAX_BODY = 256 * 1024;
export const PERF_MAX_LINES = 600;
export const PERF_MAX_FILE = 64 * 1024 * 1024;
export const PERF_MAX_FILES = 512;

const TOKEN = /^[A-Za-z0-9_.x-]{0,24}$/;
const num = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : undefined);
const int = v => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const oneOf = list => v => (list.includes(v) ? v : undefined);
const match = re => v => (typeof v === 'string' && re.test(v) ? v : undefined);
const pair = v => (Array.isArray(v) && v.length === 2 && v.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 65536) ? v.slice() : undefined);
const options = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 16)) {
    if (!/^[a-z]{1,16}$/.test(k)) continue;
    if (typeof x === 'string' && TOKEN.test(x)) out[k] = x;
    else if (num(x) !== undefined) out[k] = num(x);
  }
  return out;
};
const gameStats = v => {
  if (!v || typeof v !== 'object') return undefined;
  const out = { med: num(v.med), p99: num(v.p99), max: num(v.max) };
  return Object.values(out).every(x => x !== undefined) ? out : undefined;
};

// Part and count names come from the page's fixed lists; here any short letters-only key with a number is allowed.
const named = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 32)) if (/^[A-Za-z]{1,16}$/.test(k) && num(x) !== undefined) out[k] = num(x);
  return out;
};
const rows = v => (Array.isArray(v) ? v.slice(0, 64).filter(r => Array.isArray(r) && r.length <= 64 && r.every(n => num(n) !== undefined)).map(r => r.map(num)) : undefined);

const SCHEMA = {
  session: {
    v: int, browser: match(/^[A-Za-z][A-Za-z .]{0,30} \d{1,4}$|^unknown$/),
    renderer: match(/^[\x20-\x7e]{1,160}$/), canvas: v => pair(v) ?? oneOf(['installed'])(v),
    screen: pair, dpr: num, jspi: v => (typeof v === 'boolean' ? v : undefined), options,
  },
  s: {
    t: num, src: oneOf(['engine', 'page']), frames: int, med: num, p99: num, max: num, over33: int, over100: int,
    game: gameStats, presentMs: gameStats, clock: num, vis: oneOf(['visible', 'hidden', 'mixed']), act: oneOf(['loading', 'running', 'standing', 'walking', 'unknown']), speed: num,
    area: oneOf(['town', 'open']), planet: match(/^[a-z][a-z0-9_]{0,22}$/), present: oneOf(['direct', 'readback']),
    wasmMB: int, jsMB: int, selfUs: num, parts: named, counts: named,
  },
  // Frames over 33 ms: [frame number, ms, one number per PERF_PARTS.names, one per PERF_PARTS.counts].
  slow: { t: num, missed: int, rows },
  end: { t: num },
};

export function cleanRecord(line) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) return null;
  const schema = Object.hasOwn(SCHEMA, line.type) ? SCHEMA[line.type] : null;
  if (!schema) return null;
  const out = { type: line.type };
  for (const [key, check] of Object.entries(schema)) {
    if (!Object.hasOwn(line, key)) continue;
    const value = check(line[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const stamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');

export function createPerfLog({ dir, build = () => null, now = () => new Date() } = {}) {
  const files = new Map(); // session id -> { name, bytes }
  let ready;
  const prepare = () => (ready ??= mkdir(dir, { recursive: true, mode: 0o700 }).then(() => undefined, error => { ready = undefined; throw error; }));
  return {
    dir,
    // Returns [status, body]. body: parsed JSON object from the page.
    async write(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return [400, { error: 'invalid' }];
      const { id, lines } = body;
      if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) || !Array.isArray(lines) || lines.length > PERF_MAX_LINES) return [400, { error: 'invalid' }];
      await prepare();
      let file = files.get(id);
      if (!file) {
        const existing = (await readdir(dir)).filter(n => n.startsWith('perf-')).length;
        if (existing >= PERF_MAX_FILES || files.size >= PERF_MAX_FILES) return [507, { error: 'full' }];
        file = { name: join(dir, 'perf-' + stamp(now()) + '-' + id + '.jsonl'), bytes: 0 };
        files.set(id, file);
      }
      const out = [];
      for (const line of lines) {
        const clean = cleanRecord(line);
        if (!clean) continue;
        if (clean.type === 'session') {
          clean.at = now().toISOString();
          const b = build();
          if (typeof b === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(b)) clean.build = b;
        }
        out.push(JSON.stringify(clean));
      }
      if (!out.length) return [204, ''];
      const text = out.join('\n') + '\n';
      if (file.bytes + text.length > PERF_MAX_FILE) return [507, { error: 'full' }];
      await appendFile(file.name, text, { mode: 0o600 });
      file.bytes += text.length;
      return [204, ''];
    },
  };
}

// Reads at most limit bytes of a JSON request body. Resolves undefined when it is too large or
// not JSON.
export async function readJsonBody(req, limit = PERF_MAX_BODY) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return undefined;
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) return undefined;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return undefined; }
}
