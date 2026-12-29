// Drive worklet_clock_test (built by worklet_clock_test.sh) in muted headless chromium-automation (software slot).
//   node worklet_clock_test.mjs <dir with worklet_test.mjs/.wasm> <out.json>
// Based on replacement/clientAudio/tests/worklet_device_test.mjs: the desktop autoplay policy is emulated, one key unlocks.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const [dir, out] = process.argv.slice(2);
const KEY = process.env.KEY || 'a';
const health = JSON.parse(execFileSync(process.env.HOME + '/.local/bin/system-safety-status', {encoding: 'utf8'}));
if (!health.healthy || health.fault || !health.ready_for_guarded_browser) { console.log('refused: safety'); process.exit(78); }
const page = `<!doctype html><meta charset=utf-8><body><script type=module>
import W from './worklet_test.mjs';
W({print: s => console.log(s), printErr: s => console.log('ERR ' + s)});
</script>`;
const types = {mjs: 'text/javascript', wasm: 'application/wasm', html: 'text/html'};
const srv = createServer((req, res) => {
  const name = req.url === '/' ? null : req.url.slice(1).split('?')[0];
  const body = name === null ? Buffer.from(page) : (/^worklet_test\.(mjs|wasm)$/.test(name) ? readFileSync(join(dir, name)) : null);
  if (!body) { res.writeHead(404).end(); return; }
  res.writeHead(200, {'Content-Type': types[name ? name.split('.').pop() : 'html'], 'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'"});
  res.end(body);
});
srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
const origin = 'http://127.0.0.1:' + srv.address().port;
const rec = {started: new Date().toISOString(), console: []};
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The software slot is shared: on "busy" (exit 75) wait 30 s and try again, for up to 40 minutes.
let browser;
for (let i = 0; !browser; i++) {
  try {
    browser = await chromium.launch({headless: true, executablePath: process.env.HOME + '/.local/bin/chromium-automation',
      env: {...process.env, CHROMIUM_AUTOMATION_GPU: '0'},
      args: ['--mute-audio', '--autoplay-policy=user-gesture-required', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1']});
  } catch (e) {
    if (!/browser busy|exitCode=75/.test(String(e.message)) || i >= 80) throw e;
    console.log('browser slot busy; waiting 30 s'); await sleep(30000);
  }
}
// Telemetry comes only from console messages: Playwright's evaluate() runs with a user gesture and would unlock
// the AudioContext itself. The only input is one keyboard.press.
const taps = [], logs = [];
const lastTap = () => taps.at(-1);
const waitFor = async (f, ms) => { for (let t = 0; t < ms && !f(); t += 100) await sleep(100); return f(); };
try {
  rec.version = browser.version();
  const pg = await browser.newPage();
  pg.on('console', m => { const t = m.text();
    if (t.startsWith('SWGTAP ')) taps.push({at: Date.now(), ...JSON.parse(t.slice(7))});
    else { logs.push(t.slice(0, 300)); rec.console.push(m.type() + ' ' + t.slice(0, 300)); } });
  pg.on('pageerror', e => rec.console.push('pageerror ' + e.message.slice(0, 300)));
  await pg.addInitScript(tapScript);
  await pg.goto(origin + '/');
  await waitFor(() => logs.some(l => l === 'PHASE unlock' || l.startsWith('RESULT')), 60000);
  rec.suspended = lastTap();
  await pg.keyboard.press(KEY);
  await waitFor(() => logs.some(l => l.startsWith('ok   after unlock, 30') || l.startsWith('BAD  after unlock, 30') || l.startsWith('RESULT')), 60000);
  rec.running = lastTap();
  await waitFor(() => logs.some(l => l === 'PHASE suspend' || l.startsWith('RESULT')), 90000);
  await pg.evaluate(() => window.swgTap.suspend());
  await sleep(1000);
  rec.suspendedAgain = lastTap();
  await waitFor(() => logs.some(l => l.startsWith('RESULT')), 30000);
  rec.log = logs;
} finally { await browser.close(); srv.close(); }
writeFileSync(out, JSON.stringify(rec, null, 2) + '\n');
const state = t => t?.ctx.map(c => c.state).join();
console.log('browser ' + rec.version + ', headless, software, muted');
console.log(rec.log.join('\n'));
console.log('contexts ' + JSON.stringify([state(rec.suspended), state(rec.running), state(rec.suspendedAgain)]));

// Page side: every node connected to an AudioDestinationNode is also connected to a ChannelSplitter -> one
// AnalyserNode per channel. measure() returns the context state and per-channel RMS / peak over 2048 frames.
function tapScript() {
  const taps = [], contexts = [];
  // Headless Chromium starts AudioContexts running even with --autoplay-policy=user-gesture-required (measured), so
  // the desktop policy is emulated: a new context is suspended and resume() only takes effect once the page has real
  // user activation (navigator.userActivation, set by trusted input only; nothing here calls evaluate()).
  const RealCtx = window.AudioContext, realResume = RealCtx.prototype.resume;
  window.AudioContext = function (opts) { const c = new RealCtx(opts); c.suspend(); contexts.push(c); return c; };
  window.AudioContext.prototype = RealCtx.prototype;
  RealCtx.prototype.resume = function () { return navigator.userActivation.hasBeenActive ? realResume.call(this) : new Promise(() => {}); };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode) {

      const split = this.context.createChannelSplitter(8);
      connect.call(this, split);
      const an = [];
      for (let c = 0; c < 8; c++) { const a = this.context.createAnalyser(); a.fftSize = 2048; connect.call(split, a, c); an.push(a); }
      taps.push({ctx: this.context, an, node: this});
    }
    return r;
  };
  setInterval(() => console.log('SWGTAP ' + JSON.stringify({ctx: window.swgTap.info(), taps: window.swgTap.measure()})), 250);
  window.swgTap = {
    suspend: () => Promise.all(contexts.map(c => c.suspend())),
    info: () => contexts.map(c => ({state: c.state, activated: navigator.userActivation.hasBeenActive, sampleRate: c.sampleRate, baseLatency: c.baseLatency, outputLatency: c.outputLatency,
      maxChannels: c.destination.maxChannelCount, destChannels: c.destination.channelCount})),
    measure: () => taps.map(t => {
      const ch = t.an.map(a => { const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d);
        let s = 0, p = 0; for (const v of d) { s += v * v; p = Math.max(p, Math.abs(v)); } return {rms: +Math.sqrt(s / d.length).toFixed(4), peak: +p.toFixed(4)}; });
      return {state: t.ctx.state, ctor: t.node.constructor.name, channels: ch.filter((c, i) => i < 2 || c.peak > 0)};
    }),
  };
}
