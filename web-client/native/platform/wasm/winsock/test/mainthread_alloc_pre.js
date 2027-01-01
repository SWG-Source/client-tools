// mainthread_alloc_pre.js (P6/worker, TEST ONLY): capturing fake of the gateway relay WebSocket for
// mainthread_alloc_test.cpp. Records every frame each socket sends and checks bytes and order against the
// test's generator (frameLen/fillFrame, mirrored here).
var swgTest = {
  sockets: [], errors: 0, counter: 0, senders: 0, next: {},
  frameLen(tid, seq) { return seq % 97 === 96 ? 30000 : 8 + (seq * 37 + tid * 11) % 1393; },
  fail(msg) { if (this.errors++ < 20) err('JS FAIL ' + msg); },
  checkFrame(f, port, tid, seq, len) {
    if (f.length !== 6 + len) return this.fail(`tid ${tid} seq ${seq}: length ${f.length - 6}, want ${len}`);
    if (f[0] !== 127 || f[1] !== 0 || f[2] !== 0 || f[3] !== 1 || ((f[4] << 8) | f[5]) !== port)
      return this.fail(`tid ${tid} seq ${seq}: header ${Array.from(f.subarray(0, 6))}`);
    var p = f.subarray(6);
    var dv = new DataView(p.buffer, p.byteOffset, p.length);
    if (dv.getInt32(0, true) !== tid || dv.getInt32(4, true) !== seq)
      return this.fail(`tid ${tid}: frame (${dv.getInt32(0, true)},${dv.getInt32(4, true)}), want seq ${seq} (order)`);
    for (var i = 8; i < len; i++)
      if (p[i] !== ((tid * 131 + seq * 7 + i) & 255)) return this.fail(`tid ${tid} seq ${seq}: byte ${i}`);
  },
  armHammer(addr, senders) {
    this.counter = Number(addr) / 4; this.senders = senders;
    for (var t = 0; t < senders; t++) this.next[t] = 0;
  },
  // Hammer frames are checked as they arrive, so the C side can wait on the counter without proxying.
  onFrame(sock, f) {
    if (f.buffer instanceof SharedArrayBuffer) this.fail('frame is a view of shared memory');
    var port = (f[4] << 8) | f[5];
    if (port >= 9000 && port < 9000 + this.senders && this.counter) {
      var tid = port - 9000, seq = this.next[tid]++;
      this.checkFrame(f, port, tid, seq, this.frameLen(tid, seq));
      Atomics.add(HEAP32, this.counter, 1);
      return;
    }
    sock.log.push(f);
  },
  verify(sentAddr) {
    // the send-before-open / send-then-close socket
    var s0 = this.sockets[0];
    if (!s0) { this.fail('no first socket'); return this.errors; }
    var frames = s0.log.filter(e => e !== 'close');
    if (frames.length !== 60) this.fail(`first socket sent ${frames.length} frames, want 60`);
    for (var i = 0; i < frames.length; i++) this.checkFrame(frames[i], 8001, 100, i, 40);
    if (s0.log[s0.log.length - 1] !== 'close' || s0.log.indexOf('close') !== s0.log.length - 1)
      this.fail('first socket: close did not come after every frame');
    if (!s0.heldBeforeOpen) this.fail('no frame was sent before the WebSocket opened (hold path not exercised)');
    for (var t = 0; t < this.senders; t++)
      if (this.next[t] !== HEAP32[Number(sentAddr) / 4 + t]) this.fail(`tid ${t}: ${this.next[t]} frames, want ${HEAP32[Number(sentAddr) / 4 + t]}`);
    out('JS verify: ' + this.errors + ' errors');
    return this.errors;
  }
};
class SwgCaptureSocket {
  constructor(url) {
    this.readyState = 0; this.bufferedAmount = 0; this.binaryType = 'blob'; this.log = [];
    this.inOpen = false; this.heldBeforeOpen = false;
    swgTest.sockets.push(this);
    setTimeout(() => { this.readyState = 1; this.inOpen = true; try { if (this.onopen) this.onopen(); } finally { this.inOpen = false; } }, 20);
  }
  send(frame) {
    if (this.readyState !== 1) throw new Error('send before open');
    if (this.inOpen) this.heldBeforeOpen = true; // flushed by onopen: it was held while connecting
    swgTest.onFrame(this, frame);
  }
  close() { this.log.push('close'); this.readyState = 3; }
}
Module.swgTest = swgTest;
Module.SWG_UDP_RELAY_URL = 'ws://127.0.0.1:8787/udp';
Module.SWG_UDP_WEBSOCKET = url => new SwgCaptureSocket(url);
