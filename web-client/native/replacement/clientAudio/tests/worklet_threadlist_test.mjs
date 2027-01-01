// Drive worklet_threadlist_test (built by worklet_threadlist_test.sh); the tap helpers are shared with worklet_speaker_test in muted headless chromium-automation.
//   node worklet_threadlist_test.mjs <dir with worklet_threadlist.mjs/.wasm> <out.log>
// The page fakes AudioDestinationNode.maxChannelCount (window.__swgMaxChannels, set by the test per case) and records
// what GameAudio sets on the destination (channelCount/Mode/Interpretation); the real destination receives at most
// its own channel count. Every node connected to a destination is also split into one AnalyserNode per channel, so
// the levels are those of GameAudio's worklet output. Nothing reaches the speakers (--mute-audio). Autoplay is left
// allowed (--autoplay-policy=no-user-gesture-required); the unlock-on-key path is covered by worklet_device_test.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
const [dir, out] = process.argv.slice(2);
let health;
try { health = JSON.parse(execFileSync(join(homedir(), '.local', 'bin', 'system-safety-status'), {encoding: 'utf8'})); }
catch (e) { health = JSON.parse(e.stdout || '{}'); }
if (!health.healthy || health.fault || !health.ready_for_guarded_browser) { console.log('refused: safety'); process.exit(78); }
const page = `<!doctype html><meta charset=utf-8><body><script type=module>
import W from './worklet_threadlist.mjs';
W({print: s => console.log(s), printErr: s => console.log('ERR ' + s)});
</script>`;
const types = {mjs: 'text/javascript', wasm: 'application/wasm', html: 'text/html'};
const srv = createServer((req, res) => {
  const name = req.url === '/' ? null : req.url.slice(1).split('?')[0];
  const body = name === null ? Buffer.from(page) : (/^worklet_threadlist\.(mjs|wasm)$/.test(name) ? readFileSync(join(dir, name)) : null);
  if (!body) { res.writeHead(404).end(); return; }
  res.writeHead(200, {'Content-Type': types[name ? name.split('.').pop() : 'html'], 'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'"});
  res.end(body);
});
srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
const origin = 'http://127.0.0.1:' + srv.address().port;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let browser;
for (let i = 0; !browser; i++) {
  try {
    browser = await chromium.launch({headless: true, executablePath: join(homedir(), '.local', 'bin', 'chromium-automation'),
      env: {...process.env, CHROMIUM_AUTOMATION_GPU: '0'},
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1']});
  } catch (e) {
    if (!/browser busy|exitCode=75/.test(String(e.message)) || i >= 80) throw e;
    console.log('browser slot busy; waiting 30 s'); await sleep(30000);
  }
}
const lines = [];
let done = false;
try {
  const pg = await browser.newPage();
  pg.on('console', m => { const t = m.text(); lines.push(t); console.log(t); if (/^worklet_threadlist_test: /.test(t)) done = true; });
  pg.on('pageerror', e => lines.push('pageerror ' + e.message.slice(0, 300)));
  await pg.addInitScript(tapScript);
  await pg.goto(origin + '/');
  for (let t = 0; t < 120000 && !done; t += 200) await sleep(200);
  if (!done) lines.push('timeout: no summary line');
} finally { await browser.close(); srv.close(); }
writeFileSync(out, lines.join('\n') + '\n');
process.exit(lines.some(l => /^worklet_threadlist_test: \d+ checks, 0 failures$/.test(l)) ? 0 : 1);

function tapScript() {
  // E5-304: window.__swgFailAddModule makes AudioWorklet.addModule reject (the documented failure path).
  if (window.AudioWorklet) {
    const add = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = function (...a) {
      return window.__swgFailAddModule ? Promise.reject(new Error('test: addModule refused')) : add.apply(this, a);
    };
  }
  const taps = [];
  const D = AudioDestinationNode.prototype, N = AudioNode.prototype;
  const realMax = Object.getOwnPropertyDescriptor(D, 'maxChannelCount').get;
  const prop = name => Object.getOwnPropertyDescriptor(N, name);
  const cc = prop('channelCount'), cm = prop('channelCountMode'), ci = prop('channelInterpretation');
  Object.defineProperty(D, 'maxChannelCount', {configurable: true, get() { return window.__swgMaxChannels || realMax.call(this); }});
  const rec = d => d.__swg || (d.__swg = {channelCount: cc.get.call(d), channelCountMode: cm.get.call(d), channelInterpretation: ci.get.call(d)});
  Object.defineProperty(D, 'channelCount', {configurable: true, get() { return rec(this).channelCount; },
    set(v) { rec(this).channelCount = v; cc.set.call(this, Math.min(v, realMax.call(this))); }});
  Object.defineProperty(D, 'channelCountMode', {configurable: true, get() { return rec(this).channelCountMode; },
    set(v) { rec(this).channelCountMode = v; cm.set.call(this, v); }});
  Object.defineProperty(D, 'channelInterpretation', {configurable: true, get() { return rec(this).channelInterpretation; },
    set(v) { rec(this).channelInterpretation = v; ci.set.call(this, v); }});
  const connect = N.connect;
  N.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode) {
      const split = this.context.createChannelSplitter(16);
      connect.call(this, split);
      const an = [];
      for (let c = 0; c < 16; c++) { const a = this.context.createAnalyser(); a.fftSize = 2048; connect.call(split, a, c); an.push(a); }
      taps.push({node: this, dest, an});
    }
    return r;
  };
  window.swgTap = {
    count: () => taps.length,
    nodeChannels: () => { const t = taps.at(-1); return t && t.node.__outChannels || 0; },
    level: c => { const t = taps.at(-1); if (!t) return -9; const d = new Float32Array(2048); if (!t.an[c]) return -9; t.an[c].getFloatTimeDomainData(d);
      let s = 0; for (const v of d) s += v; return s / d.length; },
    destination: () => { const t = taps.at(-1); return t ? rec(t.dest) : {channelCount: 0, channelInterpretation: ''}; },
  };
  // The worklet node's output channel count is fixed at construction (outputChannelCount); record it.
  const RealNode = window.AudioWorkletNode;
  if (RealNode) {
    window.AudioWorkletNode = function (ctx, name, opts) {
      const n = new RealNode(ctx, name, opts);
      n.__outChannels = opts && opts.outputChannelCount ? opts.outputChannelCount[0] : 2;
      return n;
    };
    window.AudioWorkletNode.prototype = RealNode.prototype;
  }
}
