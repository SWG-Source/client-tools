// reconnect_pre.js: fake gateway relay whose WebSockets can be dropped from the server
// side (gateway restart, proxy hiccup). One WebSocket = one relay UDP port; an echo peer at 127.0.0.1:9000
// answers every datagram with "re:" + payload. Control frames (destination 0.0.0.0:0) are recorded, not routed.
var relay = {
  next: 51001, connections: 0, live: new Set(), control: [], refuse: 0, liveHello: 0,
  kill() { for (const s of Array.from(this.live)) s.serverClose(); },
  // NET-05: the relay reports an ICMP port unreachable for ip:port to every live WebSocket (control frame)
  unreach(text) {
    const b = new TextEncoder().encode(text), out = new Uint8Array(6 + b.length);
    out.set(b, 6);
    for (const s of this.live) setTimeout(() => { if (s.readyState === 1 && s.onmessage) s.onmessage({ data: out.buffer.slice(0) }); }, 1);
  },
  route(sock, data) {
    const d = new Uint8Array(data);
    if (d.length < 6) return;
    const port = (d[4] << 8) | d[5];
    if (d[0] === 0 && d[1] === 0 && d[2] === 0 && d[3] === 0 && port === 0) {
      const text = new TextDecoder().decode(d.subarray(6));
      if (text === 'SWG-LIVE/1') { this.liveHello++; return; }   // R2-NET-LIVE: sent on every open, counted apart
      this.control.push(text);
      return;
    }
    if (port !== 9000) return;
    const out = new Uint8Array(d.length + 3);
    out.set([127, 0, 0, 1, 9000 >> 8, 9000 & 255]);
    out.set([114, 101, 58], 6);   // "re:"
    out.set(d.subarray(6), 9);
    setTimeout(() => { if (sock.readyState === 1 && sock.onmessage) sock.onmessage({ data: out.buffer }); }, 1);
  }
};
class FakeRelaySocket {
  constructor(url) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/udp$/.test(url)) throw new Error('bad relay url ' + url);
    relay.connections++;
    this.port = relay.next++; this.readyState = 0; this.bufferedAmount = 0; this.binaryType = 'blob';
    if (relay.refuse > 0) {   // the gateway is still down: the attempt fails
      relay.refuse--;
      setTimeout(() => { this.readyState = 3; if (this.onerror) this.onerror({}); if (this.onclose) this.onclose({}); }, 5);
      return;
    }
    relay.live.add(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; if (this.onopen) this.onopen(); } }, 5);
  }
  send(frame) { if (this.readyState !== 1) throw new Error('send before open'); relay.route(this, frame); }
  serverClose() { relay.live.delete(this); this.readyState = 3; if (this.onerror) this.onerror({}); if (this.onclose) this.onclose({ code: 1006 }); }
  close() { relay.live.delete(this); this.readyState = 3; }
}
Module.swgRelay = relay;
Module.SWG_UDP_RELAY_URL = 'ws://127.0.0.1:8787/udp';
Module.SWG_UDP_WEBSOCKET = url => new FakeRelaySocket(url);
