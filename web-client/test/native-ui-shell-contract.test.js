import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeApp } from '../lib/native-app.js';

const INDEX_HTML = readFileSync(new URL('../public/native/index.html', import.meta.url), 'utf8');
const NATIVE_CSS = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');

const FORBIDDEN_URL_RE = /(?:https?:)?\/\/|^(?:data|blob|javascript|vbscript):/i;
const FORBIDDEN_TAGS = new Set(['style', 'base', 'form', 'iframe', 'object', 'embed']);

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseAttributes(attrText) {
  const attrs = [];
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of attrText.matchAll(re)) {
    attrs.push({ name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? '' });
  }
  return attrs;
}

function isLocalNativePath(value) {
  return /^\/native\/[a-z0-9._/-]+$/i.test(value) && !value.includes('..') && !value.startsWith('//');
}

function parseHtmlShell(rawHtml) {
  const html = stripHtmlComments(rawHtml);
  const refs = [];
  const scripts = [];
  const elements = new Map();

  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = parseAttributes(m[1]);
    const body = m[2];
    const src = attrs.find(a => a.name === 'src')?.value ?? '';
    assert.ok(src, 'every <script> tag must have a src attribute (no inline scripts)');
    assert.equal(body.trim(), '', 'every <script> tag must have an empty inline body');
    assert.doesNotMatch(src, FORBIDDEN_URL_RE, `forbidden script src URL: ${src}`);
    assert.ok(isLocalNativePath(src), `script src must be a local /native/ path: ${src}`);
    scripts.push(src);
    refs.push({ tag: 'script', attr: 'src', value: src });
  }
  const withoutScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  assert.doesNotMatch(withoutScripts, /<script\b/i, 'unclosed or stray <script> tag');

  for (const m of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttributes(m[2]);
    assert.ok(!FORBIDDEN_TAGS.has(tag), `forbidden HTML element <${tag}> under strict CSP`);
    if (tag === 'meta') {
      assert.ok(
        !attrs.some(a => a.name === 'http-equiv'),
        'HTML must not override headers via <meta http-equiv>',
      );
    }
    for (const { name, value } of attrs) {
      assert.ok(!/^on[a-z]+$/.test(name), `inline event handler attribute forbidden: ${name}`);
      assert.notEqual(name, 'style', 'inline style attribute forbidden under strict style-src');
      if (['href', 'src', 'action', 'formaction', 'poster', 'background'].includes(name)) {
        assert.doesNotMatch(value.trim(), FORBIDDEN_URL_RE, `forbidden URL in ${tag}[${name}]: ${value}`);
        if (tag === 'link') {
          assert.ok(isLocalNativePath(value), `link href must be a local /native/ path: ${value}`);
          refs.push({ tag: 'link', attr: 'href', value });
        }
      }
    }
    const id = attrs.find(a => a.name === 'id')?.value;
    if (id) elements.set(id, { tag, attrs: Object.fromEntries(attrs.map(a => [a.name, a.value])) });
  }

  return { html, refs, scripts, elements };
}

function validateOfflineCss(rawCss) {
  const css = stripCssComments(rawCss);
  assert.doesNotMatch(css, /https?:\/\//i, 'CSS must not contain http(s):// URLs');
  assert.doesNotMatch(css, /@import\b/i, 'CSS must not use @import');
  assert.doesNotMatch(css, /\burl\s*\(/i, 'CSS must not reference external or embedded url(...) assets');
  assert.doesNotMatch(css, /\bexpression\s*\(|-moz-binding\b/i, 'CSS must not use legacy script bindings');
  return css;
}

function cssRuleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `missing CSS rule for selector: ${selector}`);
  return match[1];
}

function parseCsp(header) {
  assert.equal(typeof header, 'string', 'Content-Security-Policy header must be present');
  const map = new Map();
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [directive, ...values] = trimmed.split(/\s+/);
    const key = directive.toLowerCase();
    assert.equal(map.has(key), false, `duplicate CSP directive: ${key}`);
    map.set(key, values);
  }
  return map;
}

function assertIsolationHeaders(headers, port, label) {
  assert.equal(headers.get('cross-origin-opener-policy'), 'same-origin', `${label}: COOP`);
  assert.equal(headers.get('cross-origin-embedder-policy'), 'require-corp', `${label}: COEP`);
  assert.equal(headers.get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(headers.get('x-content-type-options'), 'nosniff', `${label}: X-Content-Type-Options`);
  assert.equal(headers.get('referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(headers.get('cache-control'), 'private, no-store', `${label}: Cache-Control`);

  const rawCsp = headers.get('content-security-policy');
  const csp = parseCsp(rawCsp);
  assert.deepEqual(csp.get('default-src'), ["'none'"], `${label}: default-src`);
  assert.deepEqual(csp.get('script-src'), ["'self'", "'wasm-unsafe-eval'"], `${label}: script-src`);
  assert.deepEqual(csp.get('worker-src'), ["'self'"], `${label}: worker-src`);
  assert.deepEqual(
    csp.get('connect-src'),
    ["'self'", `ws://127.0.0.1:${port}`, `wss://127.0.0.1:${port}`],
    `${label}: connect-src`,
  );
  assert.deepEqual(csp.get('style-src'), ["'self'"], `${label}: style-src`);
  assert.deepEqual(csp.get('base-uri'), ["'none'"], `${label}: base-uri`);
  assert.deepEqual(csp.get('form-action'), ["'none'"], `${label}: form-action`);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"], `${label}: frame-ancestors`);
  assert.deepEqual(csp.get('object-src'), ["'none'"], `${label}: object-src`);
  assert.doesNotMatch(
    rawCsp,
    /'unsafe-eval'|'unsafe-inline'|unsafe-hashes|\s\*(?:;|$|\s)|\bdata:|\bblob:/i,
    `${label}: forbidden CSP token`,
  );
}

test('public/native/index.html obeys offline and strict CSP contract', () => {
  assert.match(INDEX_HTML, /^\s*<!doctype html>/i);
  const { refs, scripts } = parseHtmlShell(INDEX_HTML);
  assert.deepEqual(
    refs,
    [
      { tag: 'script', attr: 'src', value: '/native/native-boot.mjs' },
      { tag: 'link', attr: 'href', value: '/native/native.css' },
    ],
  );
  assert.deepEqual(scripts, ['/native/native-boot.mjs']);
});

test('public/native/native.css obeys offline and strict CSP contract', () => {
  const css = validateOfflineCss(NATIVE_CSS);
  assert.doesNotMatch(css, /(?:^|[\s:(])\/\/[a-z0-9.-]/i, 'CSS must not contain protocol-relative URLs');
});

test('HWND canvas sizing locks #canvas to viewport and keeps #draw hidden', () => {
  const { elements } = parseHtmlShell(INDEX_HTML);
  assert.equal(elements.get('stage')?.tag, 'div');
  assert.equal(elements.get('draw')?.tag, 'canvas');
  assert.ok('hidden' in elements.get('draw').attrs, '#draw must start hidden');
  assert.equal(elements.get('draw').attrs.width, '1024');
  assert.equal(elements.get('draw').attrs.height, '768');
  assert.equal(elements.get('canvas')?.tag, 'canvas');
  assert.equal(elements.get('canvas').attrs.tabindex, '0', '#canvas must be focusable');
  assert.equal(elements.get('canvas').attrs.width, '1024');
  assert.equal(elements.get('canvas').attrs.height, '768');
  assert.equal(elements.get('status')?.attrs.role, 'status');
  assert.match(INDEX_HTML, /<div id="stage">[\s\S]*<canvas id="draw"[\s\S]*<canvas id="canvas"[\s\S]*<\/div>/);

  const css = validateOfflineCss(NATIVE_CSS);
  const root = cssRuleBody(css, 'html, body');
  assert.match(root, /\bmargin:\s*0\s*;/);
  assert.match(root, /\bheight:\s*100%\s*;/);
  assert.match(root, /\boverflow:\s*clip\s*;/);

  const body = cssRuleBody(css, 'body');
  assert.match(body, /\bdisplay:\s*flex\s*;/);
  assert.match(body, /\bflex-direction:\s*column\s*;/);

  // #stage sizes the HWND box to the full viewport (100% width / 100vh height).
  const stage = cssRuleBody(css, '#stage');
  assert.match(stage, /\bposition:\s*relative\s*;/);
  assert.match(stage, /\bwidth:\s*(?:100%|100vw)\s*;/);
  assert.match(stage, /\bheight:\s*100vh\s*;/);
  assert.match(stage, /\bmin-height:\s*0\s*;/);

  const canvas = cssRuleBody(css, '#canvas');
  assert.match(canvas, /\bposition:\s*absolute\s*;/);
  assert.match(canvas, /\binset:\s*0\s*;/);
  assert.match(canvas, /\bwidth:\s*(?:100%|100vw)\s*;/);
  assert.match(canvas, /\bheight:\s*(?:100%|100vh)\s*;/);
  assert.match(canvas, /\bdisplay:\s*block\s*;/);
  assert.match(canvas, /\boutline:\s*none\s*;/);

  const draw = cssRuleBody(css, '#draw, #draw[hidden]');
  assert.match(draw, /\bdisplay:\s*none\s*;/);

  const status = cssRuleBody(css, '#status');
  assert.match(status, /\boverflow:\s*auto\s*;/);
});

test('native route serves index.html, native.css, and linked boot module with COOP/COEP/CORP/CSP headers', async t => {
  const appDir = mkdtempSync(join(tmpdir(), 'swg-ui-shell-contract-'));
  t.after(() => rmSync(appDir, { recursive: true, force: true }));
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');

  const route = createNativeApp({ appDir, game: { async status() { return { ready: false }; } } });
  const server = createServer(async (req, res) => {
    if (!await route(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const redir = await fetch(`${base}/native`, { redirect: 'manual' });
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.get('location'), '/native/');
  assertIsolationHeaders(redir.headers, port, 'GET /native');

  const htmlRes = await fetch(`${base}/native/`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assertIsolationHeaders(htmlRes.headers, port, 'GET /native/');
  const htmlBody = await htmlRes.text();
  assert.equal(htmlBody, INDEX_HTML);

  const cssRes = await fetch(`${base}/native/native.css`);
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get('content-type'), 'text/css');
  assertIsolationHeaders(cssRes.headers, port, 'GET /native/native.css');
  assert.equal(await cssRes.text(), NATIVE_CSS);

  const { refs } = parseHtmlShell(htmlBody);
  for (const ref of refs) {
    const res = await fetch(`${base}${ref.value}`);
    assert.equal(res.status, 200, `linked asset ${ref.value} must return 200`);
    const expectedType = ref.tag === 'link' ? 'text/css' : 'text/javascript';
    assert.equal(res.headers.get('content-type'), expectedType, `${ref.value} Content-Type`);
    assertIsolationHeaders(res.headers, port, `GET ${ref.value}`);
    const body = await res.text();
    assert.ok(body.length > 0, `${ref.value} must be non-empty`);
  }
});

test('static offline/CSP validators reject synthetic violations', () => {
  const badHtml = [
    '<link rel="stylesheet" href="https://cdn.example.com/a.css">',
    '<link rel="stylesheet" href="//cdn.example.com/a.css">',
    '<script src="http://cdn.example.com/a.js"></script>',
    '<script>console.log(1)</script>',
    '<div onclick="alert(1)"></div>',
    '<img onload=run() src="x">',
    '<div style="color:red"></div>',
    '<style>body{color:red}</style>',
    '<a href="javascript:void(0)"></a>',
    '<meta http-equiv="Content-Security-Policy" content="default-src *">',
  ];
  for (const sample of badHtml) {
    assert.throws(() => parseHtmlShell(sample), `expected HTML rejection for: ${sample}`);
  }

  const badCss = [
    'body { background: url(https://cdn.example.com/bg.png); }',
    'body { background: url("http://cdn.example.com/bg.png"); }',
    'body { background: url(data:image/png;base64,AA==); }',
    '@import "https://cdn.example.com/a.css";',
    '@import url("extra.css");',
    'div { width: expression(1+1); }',
  ];
  for (const sample of badCss) {
    assert.throws(() => validateOfflineCss(sample), `expected CSS rejection for: ${sample}`);
  }
});
