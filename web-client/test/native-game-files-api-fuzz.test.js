import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import test from 'node:test';
import { gateway } from '../server.js';

const FUZZ_SEED = 0x5f305a9d;
const BODY_LIMIT = 2048;
const POISON_CANARY = 'GAMEFILES_FUZZ_CANARY_7d4e91b2';

// Build sensitive path patterns dynamically so this file contains no literal host paths.
const HOME_PREFIX_RE = new RegExp(`\\/(?:home|mnt|tmp|usr|var|opt|etc|root|proc)\\/[^\\s"'<>]*`);
const WIN_DRIVE_RE = /[A-Za-z]:\\/;
const STACK_FRAME_RE = /\n\s+at\s+\S+|^\s*at\s+\S+\s*\(/m;
const ERROR_CLASS_RE =
  /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|LoginError|Error):\s/;
const ERRNO_RE =
  /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ECONNREFUSED|EADDRINUSE|EINVAL|EPIPE|ECONNRESET)\b/;
const INTERNAL_LOC_RE = /node:(?:internal|fs|http|net|path|crypto)|server\.js:\d+|game-files\.js:\d+/;
const FILE_URL_RE = /file:\/\//i;
const EXPECTED_CSP =
  "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

const SENSITIVE_LITERALS = [
  POISON_CANARY,
  process.cwd(),
  homedir(),
  tmpdir(),
].filter(v => typeof v === 'string' && v.length > 3);

// Deterministic Mulberry32 PRNG.
function createRng(seed = FUZZ_SEED) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function snapshotObjectPrototype() {
  return {
    ownNames: Object.getOwnPropertyNames(Object.prototype).sort(),
    ownSymbols: Object.getOwnPropertySymbols(Object.prototype),
  };
}

function assertPrototypeClean(baseline, label) {
  const after = snapshotObjectPrototype();
  assert.deepEqual(after.ownNames, baseline.ownNames, `${label}: Object.prototype keys mutated`);
  assert.equal(
    after.ownSymbols.length,
    baseline.ownSymbols.length,
    `${label}: Object.prototype symbols mutated`,
  );
  const probe = {};
  for (const key of [
    'polluted',
    'isAdmin',
    'admin',
    'edition',
    'action',
    'folder',
    'ready',
    '__fuzz__',
    'toJSON',
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(Object.prototype, key),
      false,
      `${label}: Object.prototype gained property ${key}`,
    );
    assert.equal(probe[key], undefined, `${label}: fresh object inherited ${key}`);
  }
}

function assertSecurityHeaders(headers, label) {
  const get = name => headers[name.toLowerCase()];
  assert.equal(get('content-security-policy'), EXPECTED_CSP, `${label}: CSP`);
  assert.equal(get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
  assert.equal(get('referrer-policy'), 'no-referrer', `${label}: referrer-policy`);
  assert.equal(get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(get('cache-control'), 'no-store', `${label}: cache-control`);
}

function assertNoLeak(text, label, allowFolderEcho = false) {
  assert.doesNotMatch(text, STACK_FRAME_RE, `${label}: leaked stack frame`);
  assert.doesNotMatch(text, ERROR_CLASS_RE, `${label}: leaked error class`);
  assert.doesNotMatch(text, ERRNO_RE, `${label}: leaked errno`);
  assert.doesNotMatch(text, INTERNAL_LOC_RE, `${label}: leaked internal source location`);
  assert.doesNotMatch(text, FILE_URL_RE, `${label}: leaked file:// URL`);
  if (!allowFolderEcho) {
    assert.doesNotMatch(text, HOME_PREFIX_RE, `${label}: leaked Unix host path`);
    assert.doesNotMatch(text, WIN_DRIVE_RE, `${label}: leaked Windows drive path`);
  }
  for (const secret of SENSITIVE_LITERALS) {
    assert.equal(text.includes(secret), false, `${label}: leaked host/canary value`);
  }
}

function createStubGame(options = {}) {
  const state = {
    edition: 'historical',
    activeMutations: 0,
    maxConcurrentMutations: 0,
    calls: [],
    closed: false,
  };
  const runMutation = async (name, fn) => {
    state.activeMutations += 1;
    if (state.activeMutations > state.maxConcurrentMutations) {
      state.maxConcurrentMutations = state.activeMutations;
    }
    try {
      return await fn();
    } finally {
      state.activeMutations -= 1;
    }
  };
  const game = {
    state,
    assets: null,
    async status(recheck) {
      state.calls.push({ op: 'status', recheck });
      if (options.onStatus) return options.onStatus(recheck);
      return { ready: false, issue: 'missing', folder: '', edition: state.edition };
    },
    async recheck(signal) {
      state.calls.push({ op: 'recheck' });
      return runMutation('recheck', async () => {
        if (options.onRecheck) return options.onRecheck(signal);
        return { ready: false, issue: 'missing', folder: '', edition: state.edition };
      });
    },
    async choose(signal, folder) {
      state.calls.push({ op: 'choose', hasFolder: folder !== undefined });
      return runMutation('choose', async () => {
        if (options.onChoose) return options.onChoose(signal, folder);
        return { ready: true, folder: 'synthetic-install', edition: state.edition, count: 1, archives: 1 };
      });
    },
    async requireAssets() {
      const err = new Error('not configured');
      err.code = 'gameFiles';
      throw err;
    },
    close() {
      state.closed = true;
    },
  };
  return game;
}

async function startServer(t, gameOptions = {}, gatewayOptions = {}) {
  const game = createStubGame(gameOptions);
  const server = gateway({ host: '127.0.0.1', port: 49153 }, game, gatewayOptions);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (server.listening) await once(server, 'close');
  });
  const port = server.address().port;
  return {
    server,
    game,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
  };
}

function sendHttp({ port, method = 'POST', path = '/api/game-files', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers,
        timeout: 5000,
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('client request timeout'));
    });
    req.on('error', reject);
    if (body !== undefined && body !== null) {
      req.write(Buffer.isBuffer(body) ? body : Buffer.from(body));
    }
    req.end();
  });
}

function sendRawHttp(port, rawRequestBytes, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks = [];
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('raw http timeout')), timeoutMs);
    socket.on('error', err => {
      if (chunks.length) finish(null, parseRawHttp(Buffer.concat(chunks)));
      else finish(err);
    });
    socket.on('data', chunk => chunks.push(chunk));
    socket.on('end', () => finish(null, parseRawHttp(Buffer.concat(chunks))));
    socket.on('close', () => finish(null, parseRawHttp(Buffer.concat(chunks))));
    socket.on('connect', () => {
      socket.write(rawRequestBytes);
    });
  });
}

function decodeChunkedBody(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const lineEnd = buf.indexOf('\r\n', pos);
    if (lineEnd < 0) return buf;
    const sizeText = buf.subarray(pos, lineEnd).toString('latin1').split(';')[0].trim();
    const size = Number.parseInt(sizeText, 16);
    if (!Number.isFinite(size) || size < 0) return buf;
    pos = lineEnd + 2;
    if (size === 0) break;
    if (pos + size > buf.length) return buf;
    out.push(buf.subarray(pos, pos + size));
    pos += size + 2;
  }
  return Buffer.concat(out);
}

function parseRawHttp(buf) {
  const raw = buf.toString('latin1');
  if (!raw) return { parsed: false, status: 0, headers: {}, text: '' };
  const sep = raw.indexOf('\r\n\r\n');
  const head = sep >= 0 ? raw.slice(0, sep) : raw;
  const rawBody = sep >= 0 ? buf.subarray(sep + 4) : Buffer.alloc(0);
  const lines = head.split('\r\n');
  const statusMatch = /^HTTP\/1\.[01] (\d{3})\b/.exec(lines[0] ?? '');
  if (!statusMatch) return { parsed: false, status: 0, headers: {}, text: rawBody.toString('utf8') };
  const headers = {};
  for (let i = 1; i < lines.length; i += 1) {
    const idx = lines[i].indexOf(':');
    if (idx <= 0) continue;
    const key = lines[i].slice(0, idx).trim().toLowerCase();
    const val = lines[i].slice(idx + 1).trim();
    headers[key] = headers[key] === undefined ? val : `${headers[key]}, ${val}`;
  }
  const bodyBuf =
    headers['transfer-encoding'] && /\bchunked\b/i.test(headers['transfer-encoding'])
      ? decodeChunkedBody(rawBody)
      : rawBody;
  return { parsed: true, status: Number(statusMatch[1]), headers, text: bodyBuf.toString('utf8') };
}

function rawPostLines(headerLines, bodyBuf) {
  const head = ['POST /api/game-files HTTP/1.1', ...headerLines, 'Connection: close', '', ''].join(
    '\r\n',
  );
  return Buffer.concat([Buffer.from(head, 'latin1'), bodyBuf]);
}

function buildNestedObject(depth, leaf = '"status"') {
  let s = '';
  for (let i = 0; i < depth; i += 1) s += '{"a":';
  s += leaf;
  for (let i = 0; i < depth; i += 1) s += '}';
  return s;
}

function buildNestedArray(depth, leaf = '0') {
  return '['.repeat(depth) + leaf + ']'.repeat(depth);
}

function buildAdversarialPayloads(rng) {
  const cases = [];
  const add = (label, body, allowedStatuses = [400]) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    cases.push({ label, buf, allowedStatuses });
  };

  // 1. Valid baseline & whitespace-padded JSON within limit.
  add('valid-status', '{"action":"status"}', [200]);
  add('valid-status-ws', ' \t\r\n{"action"\n:\t"status"}\r\n ', [200]);
  add('gone-edition-historical', '{"action":"edition","edition":"historical"}', [400]);
  add('gone-edition-extra', '{"action":"edition","edition":"extra"}', [400]);
  add('valid-recheck', '{"action":"recheck"}', [200]);
  add('valid-choose', '{"action":"choose"}', [200]);

  // 2. Prototype-pollution keys & prototype property names.
  const protoPayloads = [
    '{"__proto__":{"polluted":true}}',
    '{"__proto__":{"polluted":true},"action":"status"}',
    '{"action":"status","__proto__":{"polluted":true}}',
    '{"action":"edition","edition":"extra","__proto__":{"isAdmin":true}}',
    '{"__proto__":{"action":"status"}}',
    '{"__proto__":null,"action":"status"}',
    '{"constructor":{"prototype":{"polluted":true}}}',
    '{"constructor":{"prototype":{"polluted":true}},"action":"status"}',
    '{"prototype":{"polluted":true},"action":"status"}',
    '{"action":"__proto__"}',
    '{"action":"constructor"}',
    '{"action":"prototype"}',
    '{"action":"toString"}',
    '{"action":"valueOf"}',
    '{"action":"hasOwnProperty"}',
    '{"action":"__defineGetter__"}',
    '{"action":"__lookupSetter__"}',
    '{"action":"edition","edition":"__proto__"}',
    '{"action":"edition","edition":"constructor"}',
    '{"action":"edition","edition":"toString"}',
    '{"action":"edition","edition":"hasOwnProperty"}',
    '{"action":"use","folder":"C:\\\\SWG","__proto__":{"polluted":true}}',
    '{"\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true},"action":"status"}',
    '{"\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true}}',
    '{"action":"status","toString":"evil"}',
    '{"action":"status","valueOf":1}',
    '{"action":"status","constructor":null}',
    '{"action":"status","hasOwnProperty":false}',
  ];
  protoPayloads.forEach((p, i) => add(`proto-${i}`, p, [400]));

  // 3. Duplicate JSON keys (last-key-wins semantics in JSON.parse).
  add('dup-choose-then-status', '{"action":"choose","action":"status"}', [200]);
  add('dup-status-then-recheck', '{"action":"status","action":"recheck"}', [200]);
  add('dup-status-then-invalid', '{"action":"status","action":"bogus"}', [400]);
  add('dup-invalid-then-status', '{"action":"bogus","action":"status"}', [200]);
  add('dup-edition-extra-then-bad', '{"action":"edition","edition":"extra","edition":"bad"}', [400]);
  add('dup-edition-bad-then-extra', '{"action":"edition","edition":"bad","edition":"extra"}', [400]);
  add('dup-action-and-edition', '{"action":"status","action":"edition","edition":"extra"}', [400]);
  add('dup-edition-and-extra', '{"action":"edition","edition":"extra","extra":1,"extra":2}', [400]);
  add('dup-proto-and-status', '{"__proto__":{},"__proto__":{"polluted":true},"action":"status"}', [400]);
  add('dup-folder-keys', '{"action":"use","folder":"C:\\\\A","folder":"C:\\\\B"}', [400]);

  // 4. Deeply nested objects & arrays inside the 2048 B budget.
  for (const depth of [16, 32, 64, 128, 250, 330]) {
    add(`nested-obj-${depth}`, buildNestedObject(depth), [400]);
  }
  for (const depth of [16, 64, 256, 512, 1000]) {
    const arr = buildNestedArray(depth);
    if (arr.length <= BODY_LIMIT) {
      add(`nested-arr-${depth}`, arr, [400]);
    }
  }
  const deepInProp = `{"action":"status","x":${buildNestedArray(900)}}`;
  assert.ok(deepInProp.length <= BODY_LIMIT);
  add('nested-arr-in-prop-900', deepInProp, [400]);
  const deepObjInProp = `{"action":"status","x":${buildNestedObject(300, '1')}}`;
  assert.ok(deepObjInProp.length <= BODY_LIMIT);
  add('nested-obj-in-prop-300', deepObjInProp, [400]);
  // Exact 2048-byte nested array wrapper.
  const exactNest = `{"a":${buildNestedArray(1020)}}`;
  assert.ok(exactNest.length <= BODY_LIMIT);
  add('nested-exact-budget', exactNest, [400]);

  // 5. Invalid actions, shapes, types, and malformed JSON syntax.
  const malformed = [
    '',
    ' ',
    '\r\n\t',
    'null',
    'true',
    'false',
    '0',
    '42',
    '-1',
    '1e309',
    '"status"',
    '[]',
    '[{"action":"status"}]',
    '{}',
    '{"action":null}',
    '{"action":true}',
    '{"action":123}',
    '{"action":[]}',
    '{"action":{}}',
    '{"action":""}',
    '{"action":"STATUS"}',
    '{"action":"status "}',
    '{"action":" status"}',
    '{"action":"status\\u0000"}',
    '{"action":"use"}',
    '{"action":"use","folder":""}',
    '{"action":"use","folder":"C:\\\\SWG"}',
    '{"action":"use","folder":null}',
    '{"action":"use","folder":123}',
    '{"action":"browse"}',
    '{"action":"browse","folder":""}',
    '{"action":"browse","folder":"C:\\\\SWG"}',
    '{"action":"browse","folder":"..\\\\.."}',
    '{"action":"edition"}',
    '{"action":"edition","edition":""}',
    '{"action":"edition","edition":"EXTRA"}',
    '{"action":"edition","edition":"nextgen"}',
    '{"action":"edition","edition":null}',
    '{"action":"edition","edition":["extra"]}',
    '{"action":"edition","edition":"extra","extra":1}',
    '{"action":"status","extra":1}',
    '{"action":"choose","folder":"C:\\\\SWG"}',
    '{"action":"choose","path":"C:\\\\SWG"}',
    '{"action":"recheck","force":true}',
    '{"action":"delete"}',
    '{"action":"reload"}',
    '{"action":"close"}',
    '{"action":"status",}',
    "{'action':'status'}",
    '{action:"status"}',
    '{"action":"status"}{"action":"status"}',
    '{"action":"status"} trailing',
    '/* comment */{"action":"status"}',
    '// comment\n{"action":"status"}',
    '{"action":"status"',
    '{"action":NaN}',
    '{"action":Infinity}',
    '{"action":undefined}',
    '\uFEFF{"action":"status"}',
    '{"\u0061ction":"status"}',
  ];
  malformed.forEach((p, i) => {
    const allowed = p === '{"\\u0061ction":"status"}' || p === '{"\u0061ction":"status"}' ? [200] : [400];
    add(`malformed-${i}`, p, allowed);
  });

  // 6. Control characters (raw 0x00..0x1f, 0x7f, escaped unicode, surrogates, separators).
  for (let code = 0x00; code <= 0x1f; code += 1) {
    const ch = String.fromCharCode(code);
    add(`raw-ctrl-val-0x${code.toString(16).padStart(2, '0')}`, `{"action":"sta${ch}tus"}`, [400]);
  }
  add('raw-del-val', '{"action":"status\x7f"}', [400]);
  add('escaped-nul-action', '{"action":"status\\u0000"}', [400]);
  add('escaped-lf-action', '{"action":"status\\n"}', [400]);
  add('escaped-nul-folder', '{"action":"use","folder":"C:\\\\SWG\\u0000"}', [400]);
  add('escaped-cr-folder', '{"action":"use","folder":"C:\\\\SWG\\r"}', [400]);
  add('line-sep-outside', '\u2028{"action":"status"}\u2029', [400]);
  add('line-sep-inside', '{"action":"status\u2028"}', [400]);
  add('lone-high-surrogate', '{"action":"\\uD800"}', [400]);
  add('lone-low-surrogate', '{"action":"\\uDC00"}', [400]);
  add('swapped-surrogate-pair', '{"action":"\\uDC00\\uD800"}', [400]);
  add('replacement-char-action', '{"action":"\uFFFD"}', [400]);
  add('unicode-escape-status-valid', '{"action":"\\u0073tatus"}', [200]);

  // 7. Invalid UTF-8 raw byte sequences.
  const invalidUtf8 = [
    Buffer.from([0xff, 0xfe, 0x00, 0x00]),
    Buffer.from([0x80, 0x81, 0xbf]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xff]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xc0, 0xaf]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xe0, 0x80, 0xaf]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xf0, 0x80, 0x80, 0xaf]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xc3]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xe2, 0x82]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"'), Buffer.from([0xf0, 0x9f, 0x92]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from([0xff]), Buffer.from('{"action":"status"}')]),
    Buffer.concat([Buffer.from('{"action":"status"}'), Buffer.from([0xfe])]),
    Buffer.concat([Buffer.from('{"action":"status","k":"'), Buffer.from([0x80, 0xff, 0xc0]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"'), Buffer.from([0xc0, 0xaf]), Buffer.from('":"x"}')]),
    Buffer.concat([Buffer.from('{"action":"use","folder":"C:\\\\SWG\\\\'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{"action":"edition","edition":"'), Buffer.from([0x80, 0xc1]), Buffer.from('"}')]),
    Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x22, 0x61, 0x63, 0x74, 0x69, 0x6f, 0x6e, 0x22, 0x3a, 0x22, 0x73, 0x74, 0x61, 0x74, 0x75, 0x73, 0x22, 0x7d]),
    Buffer.from([0xc2, 0x00]),
    Buffer.from([0xf8, 0x88, 0x80, 0x80, 0x80]),
    Buffer.from([0xfc, 0x84, 0x80, 0x80, 0x80, 0x80]),
  ];
  invalidUtf8.forEach((b, i) => add(`invalid-utf8-${i}`, b, [400]));

  // 8. Deterministic Mulberry32 structured + raw-byte fuzzing (100+ cases -> 260+ total).
  const keyPool = [
    'action',
    'edition',
    'folder',
    'path',
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'x',
    'a\\u0000b',
    '',
  ];
  const valPool = [
    '"status"',
    '"choose"',
    '"recheck"',
    '"edition"',
    '"use"',
    '"browse"',
    '"extra"',
    '"historical"',
    '"C:\\\\SWG\\\\Install"',
    '"\\\\\\\\server\\\\share"',
    '"../escape"',
    '"\\u0000\\u001f"',
    '""',
    'null',
    'true',
    'false',
    '0',
    '-999999999999999999999',
    '1e50',
    '[]',
    '{}',
    '{"__proto__":{"polluted":true}}',
    buildNestedArray(12),
    buildNestedObject(8, 'null'),
  ];
  const validActions = new Set(['status', 'choose', 'recheck']);
  for (let i = 0; i < 80; i += 1) {
    const fieldCount = randInt(rng, 1, 5);
    const pairs = [];
    const parsedKeys = new Map();
    for (let f = 0; f < fieldCount; f += 1) {
      const k = pick(rng, keyPool);
      const v = pick(rng, valPool);
      pairs.push(`${JSON.stringify(k)}:${v}`);
      parsedKeys.set(k, v);
    }
    let payload = `{${pairs.join(',')}}`;
    if (rng() < 0.15) {
      const pad = ' '.repeat(randInt(rng, 1, 40));
      payload = pad + payload + pad;
    }
    // Conservatively allow 200 or 400 if valid JSON might match an allowed action shape;
    // actually compute whether a clean match is possible.
    let maySucceed = false;
    try {
      const obj = JSON.parse(payload);
      const keys = Object.keys(obj);
      if (keys.length === 1 && validActions.has(obj.action)) maySucceed = true;
    } catch {
      maySucceed = false;
    }
    add(`rng-struct-${i}`, payload, maySucceed ? [200] : [400]);
  }

  for (let i = 0; i < 40; i += 1) {
    const len = randInt(rng, 1, 200);
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) {
      if (rng() < 0.4) {
        buf[j] = randInt(rng, 0, 255);
      } else {
        const ch = pick(rng, ['{', '}', '[', ']', ':', ',', '"', '\\', ' ', '\n', '\x00', 'a', '1', 'u', 'f']);
        buf[j] = ch.charCodeAt(0);
      }
    }
    // A purely random buffer is astronomically unlikely to be valid action JSON, but keep bounded.
    let allowed = [400];
    try {
      const obj = JSON.parse(buf.toString('utf8'));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const keys = Object.keys(obj);
        if (keys.length === 1 && validActions.has(obj.action)) allowed = [200];
      }
    } catch {
      allowed = [400];
    }
    add(`rng-raw-${i}`, buf, allowed);
  }

  return cases;
}

test('GET and non-POST methods on /api/game-files return 404', async t => {
  const baseline = snapshotObjectPrototype();
  {
    const { port, host, origin } = await startServer(t);
    const methods = ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'TRACE'];
    const paths = [
      '/api/game-files',
      '/api/game-files/',
      '/api/game-files?action=status',
      '/api/game-files?foo=bar',
      '/api/game-files/status',
    ];
    for (const method of methods) {
      // Node 24 can send DELETE without implicit chunking. Frame each body explicitly.
      const body = method === 'GET' || method === 'HEAD' ? undefined : '{"action":"status"}';
      for (const path of paths) {
        const res = await sendHttp({
          port,
          method,
          path,
          headers: {
            host,
            origin,
            'content-type': 'application/json',
            ...(body !== undefined && { 'content-length': Buffer.byteLength(body) }),
          },
          body,
        });
        const label = `${method} ${path}`;
        assert.equal(res.status, 404, `${label}: status`);
        assertSecurityHeaders(res.headers, label);
        if (method !== 'HEAD') {
          assert.deepEqual(JSON.parse(res.text), { error: 'missing' }, `${label}: body`);
          assertNoLeak(res.text, label);
        }
      }
    }
    // POST with query string or trailing slash must also 404.
    for (const path of ['/api/game-files/', '/api/game-files?action=status', '/api/game-files#x']) {
      const res = await sendHttp({
        port,
        method: 'POST',
        path,
        headers: { host, origin, 'content-type': 'application/json' },
        body: '{"action":"status"}',
      });
      assert.equal(res.status, 404, `POST ${path}`);
      assert.deepEqual(JSON.parse(res.text), { error: 'missing' });
    }
  }
  assertPrototypeClean(baseline, 'non-POST matrix');
});

test('readBody enforces exact 2048-byte limit for Content-Length and chunked transfers', async t => {
  const baseline = snapshotObjectPrototype();
  const { port, host, origin } = await startServer(t);
  const headers = { host, origin, 'content-type': 'application/json' };
  const base = '{"action":"status"}';

  for (const size of [base.length, 1024, BODY_LIMIT - 1, BODY_LIMIT]) {
    const body = base + ' '.repeat(size - base.length);
    assert.equal(Buffer.byteLength(body), size);
    const res = await sendHttp({ port, headers, body });
    assert.equal(res.status, 200, `exact size ${size} should succeed`);
    assertSecurityHeaders(res.headers, `size-${size}`);
    assert.equal(JSON.parse(res.text).ready, false);
  }

  for (const size of [BODY_LIMIT + 1, BODY_LIMIT + 2, 4096, 16384, 65536]) {
    const body = base + ' '.repeat(size - base.length);
    assert.equal(Buffer.byteLength(body), size);
    const res = await sendHttp({ port, headers, body });
    assert.equal(res.status, 400, `oversized body ${size} must return 400`);
    assertSecurityHeaders(res.headers, `oversize-${size}`);
    assert.deepEqual(JSON.parse(res.text), { error: 'invalid' });
    assertNoLeak(res.text, `oversize-${size}`);
  }

  // Oversized chunked body (no Content-Length).
  for (const chunkSizes of [
    [1024, 1024],
    [1024, 1025],
    [500, 500, 500, 500, 50],
    [1, 1, 2047],
  ]) {
    const total = chunkSizes.reduce((a, b) => a + b, 0);
    const full = Buffer.from(base + ' '.repeat(total - base.length));
    let offset = 0;
    const rawChunks = [];
    for (const sz of chunkSizes) {
      const slice = full.subarray(offset, offset + sz);
      offset += sz;
      rawChunks.push(`${slice.length.toString(16)}\r\n${slice.toString('latin1')}\r\n`);
    }
    rawChunks.push('0\r\n\r\n');
    const rawReq = rawPostLines(
      [
        `Host: ${host}`,
        `Origin: ${origin}`,
        'Content-Type: application/json',
        'Transfer-Encoding: chunked',
      ],
      Buffer.from(rawChunks.join(''), 'latin1'),
    );
    const res = await sendRawHttp(port, rawReq);
    assert.equal(res.parsed, true, `chunked total=${total} must parse HTTP response`);
    assert.equal(
      res.status,
      total <= BODY_LIMIT ? 200 : 400,
      `chunked total=${total} expected ${total <= BODY_LIMIT ? 200 : 400}`,
    );
    assertNoLeak(res.text, `chunked-${total}`);
  }

  // Server must remain responsive after oversized rejections.
  const ok = await sendHttp({ port, headers, body: base });
  assert.equal(ok.status, 200);
  assertPrototypeClean(baseline, 'readBody limits');
});

test('260+ deterministic Mulberry32 adversarial JSON payloads fail safely without pollution or leaks', async t => {
  const baseline = snapshotObjectPrototype();
  const rng = createRng(FUZZ_SEED);
  const cases = buildAdversarialPayloads(rng);
  assert.ok(cases.length >= 260, `expected >= 260 fuzz cases, got ${cases.length}`);

  {
    const { port, host, origin } = await startServer(t);
    const headers = { host, origin, 'content-type': 'application/json' };
    for (const c of cases) {
      const res = await sendHttp({
        port,
        headers: { ...headers, 'content-length': String(c.buf.length) },
        body: c.buf,
      });
      const label = `case=${c.label}`;
      assert.ok(
        c.allowedStatuses.includes(res.status),
        `${label}: got status ${res.status}, allowed ${JSON.stringify(c.allowedStatuses)}, body=${res.text}`,
      );
      assertSecurityHeaders(res.headers, label);
      assertNoLeak(res.text, label);
      const parsed = JSON.parse(res.text);
      if (res.status >= 400) {
        assert.deepEqual(parsed, { error: 'invalid' }, `${label}: expected bounded invalid error`);
      } else {
        assert.equal(typeof parsed, 'object', `${label}: expected JSON object`);
      }
    }
    assertPrototypeClean(baseline, 'fuzz corpus');
  }
});

test('slow chunked bodies, mid-body disconnects, and requestTimeout do not hang or crash the server', async t => {
  const { server, port, host, origin } = await startServer(t);
  assert.equal(server.requestTimeout, 15000, 'default gateway requestTimeout must be 15000 ms');

  // 1. Slow 1-byte-at-a-time valid chunked JSON succeeds.
  const slowOk = await new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/game-files',
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'transfer-encoding': 'chunked',
        },
        timeout: 5000,
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    const bytes = Buffer.from('{"action":"status"}');
    let i = 0;
    const sendNext = () => {
      if (i >= bytes.length) {
        req.end();
        return;
      }
      req.write(bytes.subarray(i, i + 1));
      i += 1;
      setTimeout(sendNext, 5);
    };
    sendNext();
  });
  assert.equal(slowOk.status, 200);
  assertNoLeak(slowOk.text, 'slow-valid-chunked');

  // 2. Slow oversized chunked body is rejected immediately once limit is crossed.
  const slowOver = await new Promise((resolve, reject) => {
    let timer;
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/game-files',
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'transfer-encoding': 'chunked',
        },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => done(null, { status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', err => {
      if (!settled) done(null, { status: 0, text: '', aborted: err.code });
    });
    req.write(Buffer.alloc(1024, 0x20));
    timer = setTimeout(() => {
      req.write(Buffer.alloc(1025, 0x20));
    }, 20);
  });
  assert.equal(slowOver.status, 400, 'slow oversized body must be rejected with 400');
  assert.deepEqual(JSON.parse(slowOver.text), { error: 'invalid' });

  // 3. Repeated abrupt mid-body disconnects never crash or stall the gateway.
  const rng = createRng(FUZZ_SEED ^ 0x1111);
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => resolve());
      socket.on('close', () => resolve());
      socket.on('connect', () => {
        const partial = Buffer.from(
          [
            'POST /api/game-files HTTP/1.1',
            `Host: ${host}`,
            `Origin: ${origin}`,
            'Content-Type: application/json',
            'Content-Length: 512',
            '',
            '{"action":"sta',
          ].join('\r\n'),
        );
        socket.write(partial);
        setTimeout(() => socket.destroy(), randInt(rng, 2, 20));
      });
    });
  }
  const afterDisconnects = await sendHttp({
    port,
    headers: { host, origin, 'content-type': 'application/json' },
    body: '{"action":"status"}',
  });
  assert.equal(afterDisconnects.status, 200);

  // 4. Pin server timeout configuration and verify half-close truncated JSON & gzip body fail cleanly.
  // Passing requestTimeout and connectionsCheckingInterval via createServer options caps
  // headersTimeout to requestTimeout (15000 ms) and sweeps stalled bodies every 5000 ms.
  assert.equal(server.headersTimeout, 15000, 'headersTimeout capped to requestTimeout');
  assert.equal(server.connectionsCheckingInterval, 5000, 'tightened connectionsCheckingInterval');

  const halfCloseRes = await sendRawHttp(
    port,
    rawPostLines(
      [
        `Host: ${host}`,
        `Origin: ${origin}`,
        'Content-Type: application/json',
        'Content-Length: 14',
      ],
      Buffer.from('{"action":"sta'),
    ),
  );
  assert.equal(halfCloseRes.parsed, true, 'half-close truncated JSON must return HTTP response');
  assert.equal(halfCloseRes.status, 400);
  assert.deepEqual(JSON.parse(halfCloseRes.text), { error: 'invalid' });
  assertNoLeak(halfCloseRes.text, 'half-close-truncated');

  // Content-Encoding: gzip is not decoded by readBody(), so compressed JSON fails cleanly with 400.
  const gzipHeader = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]);
  const gzipRes = await sendHttp({
    port,
    headers: {
      host,
      origin,
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      'content-length': String(gzipHeader.length),
    },
    body: gzipHeader,
  });
  assert.equal(gzipRes.status, 400);
  assert.deepEqual(JSON.parse(gzipRes.text), { error: 'invalid' });
  assertNoLeak(gzipRes.text, 'gzip-body');

  // Stalled client socket destroyed after a short pause does not destabilize the server.
  await new Promise(resolve => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => resolve());
    socket.on('close', () => resolve());
    socket.on('connect', () => {
      socket.write(
        [
          'POST /api/game-files HTTP/1.1',
          `Host: ${host}`,
          `Origin: ${origin}`,
          'Content-Type: application/json',
          'Content-Length: 100',
          '',
          '{"action":',
        ].join('\r\n'),
      );
      setTimeout(() => socket.destroy(), 150);
    });
  });
  const afterStall = await sendHttp({
    port,
    headers: { host, origin, 'content-type': 'application/json' },
    body: '{"action":"status"}',
  });
  assert.equal(afterStall.status, 200);
});

test('Host, Origin, Content-Type, and Sec-Fetch-Site enforcement matrix', async t => {
  const { port, host, origin } = await startServer(t);
  const validBody = Buffer.from('{"action":"status"}');

  // 1. Spoofed Host headers -> 403 origin.
  const badHosts = [
    `localhost:${port}`,
    '127.0.0.1:80',
    '127.0.0.1',
    `[::1]:${port}`,
    `${host}.evil.invalid`,
    `${host}@evil.invalid`,
    `user@${host}`,
    `127.0.0.1:${port + 1}`,
    `0.0.0.0:${port}`,
    `evil.invalid`,
  ];
  for (const badHost of badHosts) {
    const raw = rawPostLines(
      [
        `Host: ${badHost}`,
        `Origin: ${origin}`,
        'Content-Type: application/json',
        `Content-Length: ${validBody.length}`,
      ],
      validBody,
    );
    const res = await sendRawHttp(port, raw);
    assert.equal(res.status, 403, `bad Host ${badHost}`);
    assert.deepEqual(JSON.parse(res.text), { error: 'origin' });
    assertNoLeak(res.text, `host-${badHost}`);
  }

  // 1b. Missing Host header (HTTP/1.1 -> 400 from Node, HTTP/1.0 -> 403 origin from server.js).
  const missingHost11 = await sendRawHttp(
    port,
    rawPostLines(
      [`Origin: ${origin}`, 'Content-Type: application/json', `Content-Length: ${validBody.length}`],
      validBody,
    ),
  );
  assert.equal(missingHost11.status, 400, 'HTTP/1.1 missing Host');
  const missingHost10 = await sendRawHttp(
    port,
    Buffer.concat([
      Buffer.from(
        [
          'POST /api/game-files HTTP/1.0',
          `Origin: ${origin}`,
          'Content-Type: application/json',
          `Content-Length: ${validBody.length}`,
          'Connection: close',
          '',
          '',
        ].join('\r\n'),
        'latin1',
      ),
      validBody,
    ]),
  );
  assert.equal(missingHost10.status, 403, 'HTTP/1.0 missing Host');
  assert.deepEqual(JSON.parse(missingHost10.text), { error: 'origin' });

  // 2. Duplicate Host headers -> 400 invalid.
  const dupHostPairs = [
    [`Host: ${host}`, `Host: ${host}`],
    [`Host: ${host}`, 'Host: evil.invalid'],
    ['Host: evil.invalid', `Host: ${host}`],
    [`host: ${host}`, `hOsT: ${host}`],
  ];
  for (let i = 0; i < dupHostPairs.length; i += 1) {
    const raw = rawPostLines(
      [
        ...dupHostPairs[i],
        `Origin: ${origin}`,
        'Content-Type: application/json',
        `Content-Length: ${validBody.length}`,
      ],
      validBody,
    );
    const res = await sendRawHttp(port, raw);
    assert.equal(res.status, 400, `dup Host pair ${i}`);
    assert.deepEqual(JSON.parse(res.text), { error: 'invalid' });
    assertNoLeak(res.text, `dup-host-${i}`);
  }

  // 3. Spoofed / missing / duplicate Origin headers -> 403 origin.
  const badOrigins = [
    null,
    '',
    'null',
    `https://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `${origin}/`,
    `${origin}.evil.invalid`,
    `${origin}:80`,
    `HTTP://127.0.0.1:${port}`,
    'https://example.invalid',
    `http://[::1]:${port}`,
  ];
  for (const badOrigin of badOrigins) {
    const lines = [`Host: ${host}`];
    if (badOrigin !== null) lines.push(`Origin: ${badOrigin}`);
    lines.push('Content-Type: application/json', `Content-Length: ${validBody.length}`);
    const res = await sendRawHttp(port, rawPostLines(lines, validBody));
    assert.equal(res.status, 403, `bad Origin ${JSON.stringify(badOrigin)}`);
    assert.deepEqual(JSON.parse(res.text), { error: 'origin' });
    assertNoLeak(res.text, `origin-${badOrigin}`);
  }

  const dupOriginRaw = rawPostLines(
    [
      `Host: ${host}`,
      `Origin: ${origin}`,
      'Origin: https://evil.invalid',
      'Content-Type: application/json',
      `Content-Length: ${validBody.length}`,
    ],
    validBody,
  );
  const dupOriginRes = await sendRawHttp(port, dupOriginRaw);
  assert.equal(dupOriginRes.status, 403, 'duplicate Origin must return 403');
  assert.deepEqual(JSON.parse(dupOriginRes.text), { error: 'origin' });

  // 4. Content-Type enforcement variants (documents exact server.js strict split(';')[0] matching).
  const ctCases = [
    { ct: null, expected: 403 },
    { ct: '', expected: 403 },
    { ct: 'text/plain', expected: 403 },
    { ct: 'text/json', expected: 403 },
    { ct: 'application/x-www-form-urlencoded', expected: 403 },
    { ct: 'multipart/form-data; boundary=x', expected: 403 },
    { ct: 'application/merge-patch+json', expected: 403 },
    { ct: 'application/json-patch+json', expected: 403 },
    // server.js checks exact equality of split(';')[0] without trim/toLowerCase.
    { ct: 'APPLICATION/JSON', expected: 403 },
    { ct: 'application/json ; charset=utf-8', expected: 403 },
    { ct: 'application/json', expected: 200 },
    { ct: 'application/json; charset=utf-8', expected: 200 },
    { ct: 'application/json;charset=utf-8', expected: 200 },
    { ct: 'application/json; unknown=1', expected: 200 },
  ];
  for (const { ct, expected } of ctCases) {
    const lines = [`Host: ${host}`, `Origin: ${origin}`];
    if (ct !== null) lines.push(`Content-Type: ${ct}`);
    lines.push(`Content-Length: ${validBody.length}`);
    const res = await sendRawHttp(port, rawPostLines(lines, validBody));
    assert.equal(res.status, expected, `Content-Type ${JSON.stringify(ct)}`);
    assertNoLeak(res.text, `ct-${ct}`);
    if (expected === 403) {
      assert.deepEqual(JSON.parse(res.text), { error: 'origin' });
    }
  }

  // Duplicate Content-Type headers in both orders are rejected with 400 invalid.
  const dupCtGoodFirst = await sendRawHttp(
    port,
    rawPostLines(
      [
        `Host: ${host}`,
        `Origin: ${origin}`,
        'Content-Type: application/json',
        'Content-Type: text/plain',
        `Content-Length: ${validBody.length}`,
      ],
      validBody,
    ),
  );
  assert.equal(dupCtGoodFirst.status, 400, 'dup CT good-first must return 400');
  assert.deepEqual(JSON.parse(dupCtGoodFirst.text), { error: 'invalid' });
  const dupCtBadFirst = await sendRawHttp(
    port,
    rawPostLines(
      [
        `Host: ${host}`,
        `Origin: ${origin}`,
        'Content-Type: text/plain',
        'Content-Type: application/json',
        `Content-Length: ${validBody.length}`,
      ],
      validBody,
    ),
  );
  assert.equal(dupCtBadFirst.status, 400, 'dup CT bad-first must return 400');
  assert.deepEqual(JSON.parse(dupCtBadFirst.text), { error: 'invalid' });

  // 5. Sec-Fetch-Site variants: server.js rejects any present value other than 'same-origin'
  // (matching lib/native-app.js), and bad Origin is always rejected.
  const fetchSiteOutcomes = {};
  for (const site of ['cross-site', 'same-site', 'same-origin', 'none', 'invalid-site']) {
    const withGoodOrigin = await sendHttp({
      port,
      headers: {
        host,
        origin,
        'content-type': 'application/json',
        'sec-fetch-site': site,
      },
      body: validBody,
    });
    assert.ok(
      [200, 403].includes(withGoodOrigin.status),
      `Sec-Fetch-Site=${site} good origin returned unexpected ${withGoodOrigin.status}`,
    );
    assertNoLeak(withGoodOrigin.text, `sfs-good-${site}`);
    if (withGoodOrigin.status === 403) {
      assert.deepEqual(JSON.parse(withGoodOrigin.text), { error: 'origin' });
    }
    fetchSiteOutcomes[site] = withGoodOrigin.status;

    const withBadOrigin = await sendHttp({
      port,
      headers: {
        host,
        origin: 'https://evil.invalid',
        'content-type': 'application/json',
        'sec-fetch-site': site,
      },
      body: validBody,
    });
    assert.equal(withBadOrigin.status, 403, `Sec-Fetch-Site=${site} bad origin must be 403`);
    assert.deepEqual(JSON.parse(withBadOrigin.text), { error: 'origin' });
  }
  assert.deepEqual(fetchSiteOutcomes, {
    'cross-site': 403,
    'same-site': 403,
    'same-origin': 200,
    none: 403,
    'invalid-site': 403,
  });
});

test('concurrent POST /api/game-files action flips serialize mutations, handle throws safely, and release locks', async t => {
  const baseline = snapshotObjectPrototype();
  const rng = createRng(FUZZ_SEED ^ 0x4321);
  let throwNext = false;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

  const { port, host, origin, game } = await startServer(t, {
    onStatus: async () => {
      await delay(randInt(rng, 2, 12));
      return { ready: true, folder: 'synthetic-install', edition: 'historical' };
    },
    onRecheck: async () => {
      await delay(randInt(rng, 10, 30));
      if (throwNext) {
        throwNext = false;
        const err = new Error(`boom ${POISON_CANARY} ${process.cwd()}`);
        err.code = 'EACCES';
        throw err;
      }
      return { ready: true, folder: 'synthetic-install', edition: 'historical' };
    },
    onChoose: async () => {
      await delay(randInt(rng, 10, 30));
      return { ready: true, folder: 'synthetic-install', edition: 'historical' };
    },
  });

  const headers = { host, origin, 'content-type': 'application/json' };
  const actions = [
    { body: '{"action":"status"}', allowed: [200] },
    { body: '{"action":"choose"}', allowed: [200, 409] },
    { body: '{"action":"recheck"}', allowed: [200, 409] },
    { body: '{"action":"edition","edition":"extra"}', allowed: [400] },
    { body: '{"action":"edition","edition":"historical"}', allowed: [400] },
    { body: '{"action":"use","folder":"C:\\\\SWG"}', allowed: [400] },
    { body: '{"action":"browse","folder":""}', allowed: [400] },
    { body: '{"action":"invalid"}', allowed: [400] },
    { body: '{"action":"status"' + ' '.repeat(2050) + '}', allowed: [400] },
  ];

  // Run 4 waves of concurrent action flips.
  for (let wave = 0; wave < 4; wave += 1) {
    const reqs = [];
    for (let i = 0; i < 20; i += 1) {
      const spec = pick(rng, actions);
      reqs.push(
        sendHttp({ port, headers, body: spec.body }).then(res => {
          assert.ok(
            spec.allowed.includes(res.status),
            `wave ${wave} req ${i} (${spec.body.slice(0, 40)}): got ${res.status}`,
          );
          assertSecurityHeaders(res.headers, `wave-${wave}-${i}`);
          assertNoLeak(res.text, `wave-${wave}-${i}`);
          const parsed = JSON.parse(res.text);
          if (res.status === 409) {
            assert.deepEqual(parsed, { error: 'busy' });
          } else if (res.status === 400) {
            assert.deepEqual(parsed, { error: 'invalid' });
          }
          return res.status;
        }),
      );
    }
    const statuses = await Promise.all(reqs);
    assert.ok(statuses.some(s => s === 200), `wave ${wave} should have at least one 200`);
  }

  assert.equal(
    game.state.maxConcurrentMutations,
    1,
    `mutating game-files actions must be serialized (maxConcurrentMutations=${game.state.maxConcurrentMutations})`,
  );

  // Verify a poisoned exception in game.recheck returns sanitized 500 and releases choosing lock.
  throwNext = true;
  const errRes = await sendHttp({
    port,
    headers,
    body: '{"action":"recheck"}',
  });
  assert.equal(errRes.status, 500);
  assert.deepEqual(JSON.parse(errRes.text), { error: 'internal' });
  assertNoLeak(errRes.text, 'poisoned-throw');
  assertSecurityHeaders(errRes.headers, 'poisoned-throw');

  // Lock must be released after the throw.
  const recovered = await sendHttp({
    port,
    headers,
    body: '{"action":"recheck"}',
  });
  assert.equal(recovered.status, 200);
  assert.equal(game.state.activeMutations, 0);
  assertPrototypeClean(baseline, 'concurrency action flips');
});
