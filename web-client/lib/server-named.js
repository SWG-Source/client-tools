// addresses the picked login server itself names.
//
// The native client goes wherever the login server tells it: LoginClusterStatus carries each
// galaxy's ConnectionServer address, and the client connects there (zone changes stay on that
// connection). The browser relay refuses every address except the picked server, so without this
// the player had to approve the ConnectionServer by hand.
//
// The gateway does not take the page's word for it. It watches the picked server's own replies
// on each relay session: the page's SOE connect request (only its connect code is read), the
// server's confirm (seed, checksum size, compression), then the server's reliable stream, decoded
// with the same code the gateway's own login uses (lib/udp.js). Only LoginClusterStatus is read.
// Datagrams from any other address or port, and everything the page sends, are never parsed for
// addresses, so a page script cannot add one: it can only make the picked server answer.
//
// An address learned this way is allowed only
// - for the current server choice, while a relay session that saw it named, or that has a working
//   connection with it (the address answered on that session), is open, and for NAMED_GRACE_MS after the
//   last such session closes (the game opens one relay session per UDP socket and closes the login one
//   once it is in the galaxy; a zone change or reconnect opens a new one). Sending to the address alone
//   does not keep it: it must answer, so a page cannot hold an address open without a game connection;
// - if it is public, or private/local while the picked server is itself private/local
//   (a loopback address only behind a loopback server);
// - inside SWG_UDP_ALLOW when the operator set one;
// - up to NAMED_MAX distinct addresses per server choice.
// Anything else is refused and reported as before (no automatic approval).
import { confirmation, decode, LoginChannel } from './udp.js';
import { clusterAddresses } from './login.js';
import { validHost } from '../public/endpoint.js';
import { resolveDestination } from './destination.js';
import { classifyIpv4, createServerChoiceChecker, parseRelayAllowList, relayListMatcher } from './udp-relay.js';

export const NAMED_MAX = 8;
export const NAMED_GRACE_MS = 30000;
// The login exchange is a few dozen datagrams; stop reading a connection after this many.
export const OBSERVE_MAX_DATAGRAMS = 512;
const LOOKUPS_MAX = 4;

export function namedVerdict(ip, pickedIp, { allowList = [] } = {}) {
  const list = parseRelayAllowList(allowList);
  const kind = classifyIpv4(ip);
  const picked = classifyIpv4(pickedIp);
  if (kind === 'private' || kind === 'loopback') {
    const local = kind === 'loopback' ? picked === 'loopback' : (picked === 'private' || picked === 'loopback');
    if (!local) return { ok: false, reason: 'private-behind-public', message: `Refused ${kind} address (${ip}): named by a server that is not itself ${kind === 'loopback' ? 'on this computer' : 'private'}.` };
    if (list.length && !relayListMatcher(list)(ip)) return { ok: false, reason: 'not-in-allow-list', message: `Refused address (${ip}): not permitted by SWG_UDP_ALLOW.` };
    return { ok: true, reason: kind };
  }
  return createServerChoiceChecker(list)(ip);
}

export function createServerNamed({ allowList = [], resolveHost = null, onChange = () => {}, graceMs = NAMED_GRACE_MS } = {}) {
  let picked = null;
  let epoch = 0;
  let nextId = 0;
  let lookups = 0;
  let refused = null;
  // ip -> { holders: Set of observer ids that saw it named or have a working connection with it, timer }
  const named = new Map();
  const changed = () => { try { onChange(); } catch {} };
  const hold = (ip, id, mine) => {
    const entry = named.get(ip);
    if (!entry || entry.holders.has(id)) return;
    entry.holders.add(id);
    mine.add(ip);
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  };
  const release = (ip, id) => {
    const entry = named.get(ip);
    if (!entry?.holders.delete(id) || entry.holders.size || entry.timer) return;
    const myEpoch = epoch;
    entry.timer = setTimeout(() => {
      if (myEpoch !== epoch || named.get(ip) !== entry || entry.holders.size) return;
      named.delete(ip);
      changed();
    }, graceMs);
    entry.timer.unref?.();
  };

  const add = (ip, id, mine, myEpoch) => {
    if (myEpoch !== epoch || !picked) return;
    if (named.get(ip)?.holders.has(id)) return;
    const verdict = namedVerdict(ip, picked.ip, { allowList });
    if (!verdict.ok) { refused = { ip, reason: verdict.reason }; return; }
    if (!named.has(ip) && named.size >= NAMED_MAX) { refused = { ip, reason: 'too-many' }; return; }
    const fresh = !named.has(ip);
    if (fresh) named.set(ip, { holders: new Set(), timer: null });
    hold(ip, id, mine);
    if (fresh) changed();
  };

  return {
    // A new server choice (or none): everything learned for the earlier one is dropped.
    reset(sel) {
      epoch++;
      picked = sel && validHost(sel.ip) ? { ip: sel.ip, port: sel.port } : null;
      refused = null;
      const had = named.size;
      for (const entry of named.values()) if (entry.timer) clearTimeout(entry.timer);
      named.clear();
      if (had) changed();
    },
    has: ip => named.has(ip),
    list: () => [...named.keys()],
    refused: () => (refused ? { ...refused } : null),
    // One per relay session. Returns null when no server is picked.
    observer() {
      if (!picked) return null;
      const id = ++nextId, myEpoch = epoch, { ip: sip, port: sport } = picked;
      const mine = new Set();
      let code = null, session = null, channel = null, seen = 0, dead = false, closed = false;
      const stop = () => { dead = true; session = null; channel = null; };
      const learn = name => {
        if (dead || myEpoch !== epoch) return;
        if (validHost(name)) return add(name, id, mine, myEpoch);
        if (!resolveHost || lookups >= LOOKUPS_MAX) return;
        lookups++;
        resolveDestination({ host: name, port: sport }, resolveHost, 3000, ip => namedVerdict(ip, sip, { allowList }).ok)
          .then(r => { if (!dead) add(r.host, id, mine, myEpoch); }, () => { refused = { ip: String(name).slice(0, 64), reason: 'unresolved' }; })
          .finally(() => { lookups--; });
      };
      return {
        out(ip, port, payload) {
          if (closed || myEpoch !== epoch) return;
          if (dead || ip !== sip || port !== sport || payload.length < 10) return;
          if (payload[0] === 0 && payload[1] === 1) {   // SOE connect request: a new connection to the login server
            code = payload.readUInt32BE(6);
            session = null;
            channel = null;
            seen = 0;
          }
        },
        in(ip, port, msg) {
          // A named address that answers on this session holds it (a working game connection).
          if (!closed && myEpoch === epoch && named.has(ip)) hold(ip, id, mine);
          if (dead || ip !== sip || port !== sport || code === null) return;
          if (myEpoch !== epoch) return stop();
          if (++seen > OBSERVE_MAX_DATAGRAMS) return stop();
          try {
            if (!session) {
              const confirm = confirmation(msg, code);
              if (confirm) {
                session = confirm;
                channel = new LoginChannel(() => {}, message => { for (const name of clusterAddresses(message)) learn(name); });
              }
              return;
            }
            const plain = decode(msg, session);
            if (plain) channel.process(plain);
          } catch {
            // Unreadable or closed: stop reading this connection. Nothing learned is widened by it.
            session = null;
            channel = null;
            code = null;
          }
        },
        close() {
          if (closed) return;
          closed = true;
          stop();
          for (const ip of mine) release(ip, id);
          mine.clear();
        },
      };
    },
  };
}
