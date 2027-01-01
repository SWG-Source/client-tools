// worker_pre.js: an in-process echo relay for worker_test, defined in every thread
// (a --pre-js runs on the browser main thread and in every pthread Worker), so the sockets work wherever the shim
// puts them. Port 7 echoes the payload plus one byte naming the thread that owns the WebSocket ('W' a Worker,
// 'M' the main thread); port 8 is a sink (port 10 answers how many reached it); a send to port 11 throws (RT-09-01); a frame "stall" to port 9 makes every socket report 8 MiB buffered for
// 400 ms (a WebSocket that cannot drain: NET-09).
var swgIsMain = (typeof require == 'function') ? require('worker_threads').isMainThread : true;
globalThis.swgStallUntil = 0;
globalThis.swgSunk = 0;
class SwgEchoSocket {
  constructor(url) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/udp$/.test(url)) throw new Error('bad relay url ' + url);
    this.readyState = 0; this.binaryType = 'blob';
    setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 5);
  }
  get bufferedAmount() { return Date.now() < globalThis.swgStallUntil ? 8 * 1024 * 1024 : 0; }
  send(frame) {
    if (this.readyState !== 1) throw new Error('send before open');
    const d = new Uint8Array(frame), port = (d[4] << 8) | d[5];
    if (port === 9 && String.fromCharCode.apply(null, d.subarray(6, 11)) === 'stall') { globalThis.swgStallUntil = Date.now() + 400; return; }
    if (port === 11) throw new Error('send failed');   // RT-09-01: a WebSocket send that throws
    if (port === 8) { globalThis.swgSunk++; return; }
    if (port === 10) {   // "count": the number of sink datagrams that reached the relay, as text, from port 10
      const t = String(globalThis.swgSunk), r = new Uint8Array(6 + t.length);
      r.set(d.subarray(0, 6)); for (let i = 0; i < t.length; i++) r[6 + i] = t.charCodeAt(i);
      setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: r.buffer }); }, 1);
      return;
    }
    if (port !== 7) return;
    const reply = new Uint8Array(d.length + 1);
    reply.set(d); reply[d.length] = swgIsMain ? 77 : 87;
    setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: reply.buffer }); }, 1);
  }
  close() { this.readyState = 3; }
}
// NET-20: SWGWS.url() without SWG_UDP_RELAY_URL, for a loopback and a public page over https and http
globalThis.swgNet20Check = function() {
  var keep = Module.SWG_UDP_RELAY_URL, loc = globalThis.location;
  delete Module.SWG_UDP_RELAY_URL;
  var at = function(p, h) { globalThis.location = { protocol: p, host: h + ':8080', hostname: h }; return SWGWS.url(); };
  var ok = at('https:', '127.0.0.1') === 'ws://127.0.0.1:8080/udp' && at('https:', 'localhost') === 'ws://localhost:8080/udp' &&
           at('https:', 'game.example') === 'wss://game.example:8080/udp' && at('http:', 'game.example') === 'ws://game.example:8080/udp';
  Module.SWG_UDP_RELAY_URL = keep; globalThis.location = loc;
  return ok ? 1 : 0;
};
Module.SWG_UDP_RELAY_URL = 'ws://127.0.0.1:8787/udp';
Module.SWG_UDP_WORKER = true;
Module.SWG_UDP_WEBSOCKET = url => new SwgEchoSocket(url);
