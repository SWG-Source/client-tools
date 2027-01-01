// test_pre.js (shared-libs worker): in-process fake of the gateway UDP relay for winsock_test.
// Same framing as lib/udp-relay.js: one WebSocket = one UDP socket; frames carry IPv4 + port (BE)
// + payload; the relay gives each WebSocket its own UDP port (here 50001, 50002, ... in creation
// order) and only relays loopback/RFC 1918 destinations. Delivery modes: normal, drop (every n-th
// datagram lost), reorder (adjacent datagrams swapped), dropreorder.
var relay = {
  next: 50001, frames: 0, sockets: new Map(), mode: 'normal', n: 0, counter: 0, held: null,
  setMode(mode, n) { this.mode = mode; this.n = n; this.counter = 0; if (this.held) { const h = this.held; this.held = null; h(); } },
  route(fromPort, data) {
    const d = new Uint8Array(data);
    if (d.length < 6) return;
    this.frames++;
    const port = (d[4] << 8) | d[5];
    if (d[0] !== 127 || port === 0) return;
    const dst = this.sockets.get(port);
    if (!dst) return;
    const out = new Uint8Array(d.length);
    out.set([127, 0, 0, 1, fromPort >> 8, fromPort & 255]);
    out.set(d.subarray(6), 6);
    const deliver = () => setTimeout(() => { if (dst.readyState === 1 && dst.onmessage) dst.onmessage({ data: out.buffer }); }, 1);
    this.counter++;
    const drop = (this.mode === 'drop' || this.mode === 'dropreorder') && this.n > 0 && this.counter % this.n === 0;
    if (drop) return;
    if (this.mode === 'reorder' || this.mode === 'dropreorder') {
      if (this.held) { const h = this.held; this.held = null; deliver(); h(); }
      else { this.held = deliver; setTimeout(() => { if (this.held === deliver) { this.held = null; deliver(); } }, 30); }
      return;
    }
    deliver();
  }
};
class FakeRelaySocket {
  constructor(url) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/udp$/.test(url)) throw new Error('bad relay url ' + url);
    this.port = relay.next++; this.readyState = 0; this.bufferedAmount = 0; this.binaryType = 'blob';
    relay.sockets.set(this.port, this);
    setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 5);
  }
  send(frame) { if (this.readyState !== 1) throw new Error('send before open'); if (frame.buffer instanceof SharedArrayBuffer) throw new Error('shared buffer sent'); relay.route(this.port, frame); }
  close() { relay.sockets.delete(this.port); this.readyState = 3; }
}
Module.swgRelay = relay;
Module.SWG_UDP_RELAY_URL = 'ws://127.0.0.1:8787/udp';
Module.SWG_UDP_WEBSOCKET = url => new FakeRelaySocket(url);
