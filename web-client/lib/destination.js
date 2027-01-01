import { validHost, validHostName, validPort } from '../public/endpoint.js';
import { relayPolicy } from './udp-relay.js';
import { LoginError } from './login.js';

// The browser selects one numeric SWG host. Never use a host advertised by a galaxy.
export function destination(defaults, selected, validName = validHostName) {
  if (selected === undefined) selected = defaults;
  if (!selected || typeof selected !== 'object' || Array.isArray(selected) ||
      !Object.hasOwn(selected, 'host') || !Object.hasOwn(selected, 'port')) {
    throw new LoginError('invalidServer');
  }
  const { host, port } = selected;
  if (!(validHost(host) || validName(host)) || !validPort(port) ||
      (selected !== defaults && Object.keys(selected).some(k => k !== 'host' && k !== 'port'))) {
    throw new LoginError('invalidServer');
  }
  // Retain the port check when connecting to the managed Docker instance.
  if (selected === defaults) return defaults;
  if (defaults !== null && typeof defaults === 'object' && !Array.isArray(defaults) &&
      Object.hasOwn(defaults, 'host') && Object.hasOwn(defaults, 'port') &&
      host === defaults.host && port === defaults.port) {
    return defaults;
  }
  return { host, port };
}

// Native connects to the ConnectionServer address a galaxy advertises in
// LoginClusterStatus, which may be another host than the LoginServer. The gateway follows it only
// when it is the login host itself or an address the relay already trusts (loopback, private
// ranges, the operator's SWG_UDP_ALLOW list), so a galaxy cannot point the gateway at an
// arbitrary public host. Anything else (a host name, a public address outside the list) falls
// back to the login host, as before.
export function connectionHost(loginHost, advertised, allowList = []) {
  if (typeof advertised !== 'string') return loginHost;
  const address = advertised.trim();
  if (!address || address === loginHost) return loginHost;
  if (!validHost(address) || !relayPolicy(allowList)(address)) return loginHost;
  return address;
}

const maxResolveTimeoutMs = 60_000;
function ipv4Syntax(ip) {
  if (typeof ip !== 'string' || ip.length > 15) return false;
  const parts = ip.split('.');
  return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}
function checkAccept(accept, ip) {
  try { return Boolean(accept(ip)); }
  catch { throw new LoginError('invalidServer'); }
}

// A host name from the form becomes one IPv4 address the gateway would accept if it had
// been typed (validHost). Numeric hosts pass through untouched. nameNotFound: the lookup gave no address (unknown name,
// no answer in time, no network); invalidServer: what was typed, or the address found, cannot be used.
export async function resolveDestination(target, lookup, timeoutMs = 3000, accept, validName = validHostName) {
  if (accept !== undefined && typeof accept !== 'function') throw new LoginError('invalidServer');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > maxResolveTimeoutMs) {
    throw new LoginError('invalidServer');
  }
  if (!target || typeof target !== 'object' || Array.isArray(target) || !Object.hasOwn(target, 'host')) {
    throw new LoginError('invalidServer');
  }
  const host = target.host;
  if (validHost(host)) {
    if (accept && !checkAccept(accept, host)) throw new LoginError('invalidServer');
    return target;
  }
  if (!validName(host) || typeof lookup !== 'function') throw new LoginError('invalidServer');
  let timer, found;
  try {
    const pending = Promise.resolve(lookup(host.toLowerCase().replace(/\.$/, ''), { family: 4, all: true }));
    pending.catch(() => {});
    found = await Promise.race([
      pending,
      new Promise((_, bad) => { timer = setTimeout(() => bad(new LoginError('nameNotFound')), timeoutMs); timer.unref?.(); }),
    ]);
  } catch { throw new LoginError('nameNotFound'); }
  finally { clearTimeout(timer); }
  const rows = Array.isArray(found) ? found : found == null ? [] : [found];
  if (rows.length === 0) throw new LoginError('nameNotFound');
  const candidates = rows
    .filter(a => {
      if (typeof a === 'string') return true;
      if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
      if (!Object.hasOwn(a, 'family')) return !('family' in a);
      const { family } = a;
      return family === undefined || family === 4;
    })
    .map(a => (typeof a === 'string' ? a : (Object.hasOwn(a, 'address') ? a.address : undefined)));
  let address;
  if (accept) {
    if (candidates.length === 0) throw new LoginError('invalidServer');
    for (const ip of candidates) {
      if (!ipv4Syntax(ip) || !checkAccept(accept, ip) || !validHost(ip)) throw new LoginError('invalidServer');
    }
    address = candidates[0];
  } else {
    address = candidates.find(ip => validHost(ip));
  }
  if (!address) throw new LoginError('invalidServer');
  return { ...target, host: address };
}
